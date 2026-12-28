package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

// A public HTTP request for a host's shared Agent. The relay only frames the
// request over the host's socket; the host authenticates the caller itself.
type exchange struct {
	host string
	ch   chan envelope
}

const (
	ingressBody      = 1 << 20
	ingressPerHost   = 8
	ingressFirstByte = 60 * time.Second
	ingressIdle      = 150 * time.Second
	ingressWrite     = 15 * time.Second
)

var forwardedHeaders = []string{"Authorization", "Content-Type", "Accept", "Mcp-Protocol-Version", "Last-Event-Id", "X-Conversation-Id", "X-Session-Id"}
var returnedHeaders = map[string]bool{"content-type": true, "cache-control": true, "www-authenticate": true, "mcp-protocol-version": true, "x-conversation-id": true}

func (r *relay) ingressRequest(w http.ResponseWriter, req *http.Request) {
	host, rest := req.PathValue("host"), req.PathValue("rest")
	if len(host) != 43 || len(rest) > 512 || strings.ContainsAny(rest, "\\\x00") {
		fail(w, 404, "未找到这个 Agent")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, ingressBody))
	if err != nil {
		fail(w, 413, "请求内容过大")
		return
	}
	headers := map[string]string{}
	for _, k := range forwardedHeaders {
		if v := req.Header.Get(k); v != "" && len(v) <= 4096 {
			headers[strings.ToLower(k)] = v
		}
	}
	params, _ := json.Marshal(map[string]any{"path": "/" + rest, "query": req.URL.RawQuery, "headers": headers, "body": string(body)})
	id := secret()
	x := &exchange{host: host, ch: make(chan envelope, 512)}
	r.mu.Lock()
	hp := r.hosts[host]
	if hp == nil || !r.published[host] {
		r.mu.Unlock()
		fail(w, 404, "这个 Agent 未开放或主机已离线")
		return
	}
	busy := 0
	for _, other := range r.ingress {
		if other.host == host {
			busy++
		}
	}
	if busy >= ingressPerHost {
		r.mu.Unlock()
		fail(w, 429, "这个 Agent 正忙，请稍后重试")
		return
	}
	r.ingress[id] = x
	hp.send(envelope{Type: "http", ID: id, Method: req.Method, Params: params})
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.ingress[id] == x {
			delete(r.ingress, id)
			if p := r.hosts[host]; p != nil {
				p.send(envelope{Type: "http.cancel", ID: id})
			}
		}
	}()
	// Server.WriteTimeout is an absolute deadline set at the start of the
	// request. Agent runs can last much longer. Bound each actual write, but
	// let the first-byte and idle timers govern how long we wait for frames.
	response := http.NewResponseController(w)
	wait := ingressFirstByte
	started := false
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		_ = response.SetWriteDeadline(time.Now().Add(wait + ingressWrite))
		select {
		case <-req.Context().Done():
			return
		case <-timer.C:
			if started {
				// A clean EOF could pass a truncated stream off as successful.
				panic(http.ErrAbortHandler)
			}
			fail(w, 504, "Agent 没有及时响应")
			return
		case e, ok := <-x.ch:
			_ = response.SetWriteDeadline(time.Now().Add(ingressWrite))
			if !ok || e.Error != "" {
				if started {
					panic(http.ErrAbortHandler)
				}
				fail(w, 502, "Agent 连接已断开")
				return
			}
			switch e.Type {
			case "http.head":
				if started || e.Status < 200 || e.Status > 599 {
					continue
				}
				for k, v := range e.Headers {
					if returnedHeaders[strings.ToLower(k)] && len(v) <= 4096 {
						w.Header().Set(k, v)
					}
				}
				w.Header().Set("X-Accel-Buffering", "no")
				w.WriteHeader(e.Status)
				started = true
			case "http.data":
				if !started {
					continue
				}
				if _, err := io.WriteString(w, e.Chunk); err != nil {
					return
				}
			case "http.end":
				if !started {
					fail(w, 502, "Agent 返回无效响应")
				}
				return
			}
			if response.Flush() != nil {
				return
			}
			wait = ingressIdle
			timer.Reset(wait)
		}
	}
}

// Called while holding mu.
func (r *relay) ingressFrame(p *peer, e envelope) {
	x := r.ingress[e.ID]
	if x == nil || x.host != p.host {
		return
	}
	if len(e.Chunk) <= 1<<20 {
		select {
		case x.ch <- e:
			if e.Type == "http.end" {
				delete(r.ingress, e.ID)
				close(x.ch)
			}
			return
		default:
		}
	}
	// A slow client or oversized frame must not silently lose response data.
	delete(r.ingress, e.ID)
	close(x.ch)
	p.send(envelope{Type: "http.cancel", ID: e.ID})
}

// Called while holding mu.
func (r *relay) closeIngress(host string) {
	delete(r.published, host)
	for id, x := range r.ingress {
		if x.host == host {
			delete(r.ingress, id)
			close(x.ch)
		}
	}
}
