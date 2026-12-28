package main

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type deviceRecord struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	TokenHash string `json:"tokenHash"`
	CreatedAt string `json:"createdAt"`
}
type hostRecord struct {
	Automatic    bool                    `json:"automatic,omitempty"`
	PendingUntil int64                   `json:"pendingUntil,omitempty"`
	ID           string                  `json:"id"`
	Name         string                  `json:"name"`
	TokenHash    string                  `json:"tokenHash"`
	Devices      map[string]deviceRecord `json:"devices"`
}
type ticket struct {
	Host    string
	Expires time.Time
}
type rate struct {
	Count int
	Until time.Time
}
type relay struct {
	mu                     sync.Mutex
	file, registrationHash string
	records                map[string]*hostRecord
	hosts                  map[string]*peer
	mobiles                map[string]map[string]*peer
	tickets                map[string]ticket
	rates                  map[string]rate
	connections            map[*peer]bool
	ingress                map[string]*exchange
	published              map[string]bool
	closed                 bool
	trustProxy             bool
	autoRegistration       bool
}
type envelope struct {
	Type     string            `json:"type"`
	ID       string            `json:"id,omitempty"`
	Peer     string            `json:"peer,omitempty"`
	DeviceID string            `json:"deviceId,omitempty"`
	Method   string            `json:"method,omitempty"`
	Params   json.RawMessage   `json:"params,omitempty"`
	Result   json.RawMessage   `json:"result,omitempty"`
	Error    string            `json:"error,omitempty"`
	Event    string            `json:"event,omitempty"`
	Data     json.RawMessage   `json:"data,omitempty"`
	Status   int               `json:"status,omitempty"`
	Headers  map[string]string `json:"headers,omitempty"`
	Chunk    string            `json:"chunk,omitempty"`
	Enabled  bool              `json:"enabled,omitempty"`
}
type peer struct {
	conn             *websocket.Conn
	out              chan any
	done             chan struct{}
	once             sync.Once
	host, device, id string
	owner            bool
}

func (p *peer) close() { p.once.Do(func() { close(p.done); _ = p.conn.Close() }) }

// Only the writer goroutine touches data-frame writes. A slow consumer is
// disconnected instead of retaining an unbounded transcript in server memory.
func (p *peer) send(v any) {
	select {
	case <-p.done:
		return
	default:
	}
	select {
	case p.out <- v:
	default:
		p.close()
	}
}
func (p *peer) write() {
	t := time.NewTicker(20 * time.Second)
	defer t.Stop()
	defer p.close()
	for {
		select {
		case <-p.done:
			return
		case v := <-p.out:
			_ = p.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if p.conn.WriteJSON(v) != nil {
				return
			}
		case <-t.C:
			_ = p.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if p.conn.WriteJSON(envelope{Type: "ping"}) != nil {
				return
			}
		}
	}
}
func newRelay(file, key string) (*relay, error) {
	r := &relay{file: file, registrationHash: digest(key), records: map[string]*hostRecord{}, hosts: map[string]*peer{}, mobiles: map[string]map[string]*peer{}, tickets: map[string]ticket{}, rates: map[string]rate{}, connections: map[*peer]bool{}, ingress: map[string]*exchange{}, published: map[string]bool{}}
	if file != "" {
		data, err := os.ReadFile(file)
		if err == nil {
			if err = json.Unmarshal(data, &r.records); err != nil {
				return nil, err
			}
			if r.records == nil {
				return nil, errors.New("invalid state")
			}
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	for id, h := range r.records {
		if h == nil || h.ID != id || h.Devices == nil {
			return nil, errors.New("invalid host state")
		}
	}
	return r, nil
}
func (r *relay) persist() error {
	if r.file == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(r.file), 0700); err != nil {
		return err
	}
	b, err := json.Marshal(r.records)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(r.file), ".relay-*")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(name, r.file)
}
func (r *relay) close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	for p := range r.connections {
		p.close()
	}
}
func (r *relay) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { reply(w, 200, map[string]bool{"ok": true}) })
	mux.HandleFunc("POST /v1/hosts", r.register)
	if r.autoRegistration {
		mux.HandleFunc("POST /v1/hosts/auto", func(w http.ResponseWriter, req *http.Request) {
			r.createHost(w, req, true)
		})
	}
	mux.HandleFunc("DELETE /v1/hosts/{host}", r.retire)
	mux.HandleFunc("POST /v1/pair", r.pair)
	mux.HandleFunc("GET /v1/socket", r.socket)
	mux.HandleFunc("/v1/agents/{host}/{rest...}", r.ingressRequest)
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// React Native's iOS WebSocket includes a same-origin header. Accept it
		// while rejecting browser requests originating on unrelated sites.
		if origin := req.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host != req.Host || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
				fail(w, 403, "不允许的请求来源")
				return
			}
		}
		ip, _, _ := net.SplitHostPort(req.RemoteAddr)
		if r.trustProxy {
			if forwarded := net.ParseIP(req.Header.Get("X-Real-IP")); forwarded != nil {
				ip = forwarded.String()
			}
		}
		if req.URL.Path == "/healthz" {
			mux.ServeHTTP(w, req)
			return
		}
		r.mu.Lock()
		now := time.Now()
		for k, v := range r.rates {
			if now.After(v.Until) {
				delete(r.rates, k)
			}
		}
		limit := 60
		if req.URL.Path == "/v1/hosts/auto" {
			ip, limit = "enroll:"+ip, 3
		} else if strings.HasPrefix(req.URL.Path, "/v1/agents/") {
			ip, limit = "agents:"+ip, 120
		}
		v := r.rates[ip]
		if v.Until.IsZero() {
			v.Until = now.Add(time.Minute)
		}
		v.Count++
		if len(r.rates) < 4096 || r.rates[ip].Count > 0 {
			r.rates[ip] = v
		} else {
			v.Count = 61
		}
		closed := r.closed
		r.mu.Unlock()
		if closed {
			fail(w, 503, "中转服务正在关闭")
			return
		}
		if v.Count > limit {
			fail(w, 429, "请求过于频繁，请稍后重试")
			return
		}
		mux.ServeHTTP(w, req)
	})
}
func decode(w http.ResponseWriter, req *http.Request, target any) bool {
	req.Body = http.MaxBytesReader(w, req.Body, 8192)
	d := json.NewDecoder(req.Body)
	if d.Decode(target) != nil || d.Decode(new(any)) != io.EOF {
		fail(w, 400, "请求格式无效")
		return false
	}
	return true
}
func (r *relay) register(w http.ResponseWriter, req *http.Request) {
	if !matches(r.registrationHash, strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")) {
		fail(w, 401, "服务器接入密钥无效")
		return
	}
	r.createHost(w, req, false)
}

// A self-registered identity is newly generated. The request cannot name
// an existing host, attach a device, or mint a ticket for another host.
func (r *relay) createHost(w http.ResponseWriter, req *http.Request, automatic bool) {
	var body struct {
		Name string `json:"name"`
	}
	if !decode(w, req, &body) {
		return
	}
	if len(body.Name) > 120 {
		fail(w, 400, "设备名称过长")
		return
	}
	id, token := secret(), secret()
	h := &hostRecord{ID: id, Name: body.Name, TokenHash: digest(token), Devices: map[string]deviceRecord{}}
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	autoCount, pending := 0, 0
	for k, old := range r.records {
		if !old.Automatic {
			continue
		}
		if old.PendingUntil != 0 && len(old.Devices) == 0 {
			if old.PendingUntil < now.Unix() && r.hosts[k] == nil {
				delete(r.records, k)
				continue
			}
			pending++
		}
		autoCount++
	}
	if automatic {
		// Reserve capacity for pre-existing and admin-provisioned installations.
		if pending >= 48 || autoCount >= 192 || len(r.records) >= 224 {
			fail(w, 429, "自动注册暂时繁忙，请稍后重试")
			return
		}
		h.Name = "Agent Connect Mac"
		h.Automatic = true
		h.PendingUntil = now.Add(24 * time.Hour).Unix()
	}
	if len(r.records) >= 256 {
		fail(w, 409, "主机数量已达上限")
		return
	}
	r.records[id] = h
	if r.persist() != nil {
		delete(r.records, id)
		fail(w, 500, "无法保存配对信息")
		return
	}
	reply(w, 201, map[string]string{"hostId": id, "token": token})
}

// Owner-authenticated retirement also lets deployment smoke tests clean up
// their disposable host without retaining credentials in production.
func (r *relay) retire(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := req.PathValue("host")
	h := r.records[id]
	if h == nil || !matches(h.TokenHash, strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")) {
		fail(w, 401, "主机身份无效")
		return
	}
	delete(r.records, id)
	if r.persist() != nil {
		r.records[id] = h
		fail(w, 500, "无法保存移除结果")
		return
	}
	if p := r.hosts[id]; p != nil {
		delete(r.hosts, id)
		r.closeIngress(id)
		p.close()
	}
	for _, p := range r.mobiles[id] {
		p.close()
	}
	delete(r.mobiles, id)
	for key, t := range r.tickets {
		if t.Host == id {
			delete(r.tickets, key)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
func (r *relay) pair(w http.ResponseWriter, req *http.Request) {
	var body struct {
		Ticket string `json:"ticket"`
		Name   string `json:"name"`
	}
	if !decode(w, req, &body) {
		return
	}
	if len(body.Name) > 120 || len(body.Ticket) != 43 {
		fail(w, 400, "配对信息无效")
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	key := digest(body.Ticket)
	t, ok := r.tickets[key]
	if !ok || time.Now().After(t.Expires) || r.hosts[t.Host] == nil {
		delete(r.tickets, key)
		fail(w, 410, "二维码已失效或 Mac 已离线，请重新生成")
		return
	}
	h := r.records[t.Host]
	if len(h.Devices) >= 8 {
		fail(w, 409, "最多配对 8 台手机，请先在 Mac 移除旧设备")
		return
	}
	id, token := secret(), secret()
	name := strings.TrimSpace(body.Name)
	if name == "" {
		name = "我的手机"
	}
	h.Devices[id] = deviceRecord{ID: id, Name: name, TokenHash: digest(token), CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	deadline := h.PendingUntil
	h.PendingUntil = 0
	if r.persist() != nil {
		h.PendingUntil = deadline
		delete(h.Devices, id)
		fail(w, 500, "无法保存配对信息")
		return
	}
	delete(r.tickets, key)
	r.hosts[t.Host].send(map[string]any{"type": "paired", "deviceId": id})
	r.sendDevices(t.Host)
	reply(w, 200, map[string]string{"hostId": t.Host, "deviceId": id, "token": token, "hostName": h.Name})
}
func (r *relay) sendDevices(host string) {
	if p := r.hosts[host]; p != nil {
		devices := make([]map[string]any, 0)
		for _, d := range r.records[host].Devices {
			online := false
			for _, m := range r.mobiles[host] {
				if m.device == d.ID {
					online = true
				}
			}
			devices = append(devices, map[string]any{"id": d.ID, "name": d.Name, "createdAt": d.CreatedAt, "online": online})
		}
		p.send(map[string]any{"type": "devices", "devices": devices})
	}
}
func (r *relay) socket(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	full := len(r.connections) >= 256
	r.mu.Unlock()
	if full {
		fail(w, 503, "连接数量已达上限")
		return
	}
	c, err := (&websocket.Upgrader{HandshakeTimeout: 5 * time.Second, EnableCompression: true}).Upgrade(w, req, nil)
	if err != nil {
		return
	}
	// Streaming patches are small and frequent; a deeper queue absorbs bursts on
	// slow mobile links. A consumer that still cannot keep up is disconnected.
	p := &peer{conn: c, out: make(chan any, 256), done: make(chan struct{}), id: secret()}
	r.mu.Lock()
	if r.closed || len(r.connections) >= 256 {
		r.mu.Unlock()
		p.close()
		return
	}
	r.connections[p] = true
	r.mu.Unlock()
	defer func() { r.detach(p); p.close() }()
	c.SetReadLimit(8192)
	c.EnableWriteCompression(true)
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	var auth struct{ Type, Role, HostID, DeviceID, Token string }
	if c.ReadJSON(&auth) != nil || auth.Type != "auth" {
		return
	}
	r.mu.Lock()
	h := r.records[auth.HostID]
	valid := h != nil
	if valid {
		if auth.Role == "host" {
			valid = matches(h.TokenHash, auth.Token)
			p.owner = true
		} else if auth.Role == "mobile" {
			d, ok := h.Devices[auth.DeviceID]
			valid = ok && matches(d.TokenHash, auth.Token)
		} else {
			valid = false
		}
	}
	if !valid {
		r.mu.Unlock()
		_ = c.SetWriteDeadline(time.Now().Add(time.Second))
		_ = c.WriteJSON(envelope{Type: "unauthorized", Error: "配对已失效，请重新扫码"})
		_ = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4401, "配对已失效，请重新扫码"), time.Now().Add(time.Second))
		return
	}
	p.host, p.device = auth.HostID, auth.DeviceID
	go p.write()
	if p.owner {
		if previous := r.hosts[p.host]; previous != nil {
			previous.close()
		}
		r.closeIngress(p.host)
		r.hosts[p.host] = p
		p.send(map[string]any{"type": "ready"})
		r.sendDevices(p.host)
		for _, m := range r.mobiles[p.host] {
			p.send(envelope{Type: "peer.join", Peer: m.id})
			m.send(map[string]any{"type": "host", "online": true})
		}
		c.SetReadLimit(16 * 1024 * 1024)
	} else {
		if r.mobiles[p.host] == nil {
			r.mobiles[p.host] = map[string]*peer{}
		}
		for _, old := range r.mobiles[p.host] {
			if old.device == p.device {
				delete(r.mobiles[p.host], old.id)
				old.close()
				if hp := r.hosts[p.host]; hp != nil {
					hp.send(envelope{Type: "peer.leave", Peer: old.id})
				}
			}
		}
		r.mobiles[p.host][p.id] = p
		p.send(map[string]any{"type": "ready", "online": r.hosts[p.host] != nil})
		if hp := r.hosts[p.host]; hp != nil {
			hp.send(envelope{Type: "peer.join", Peer: p.id})
		}
		r.sendDevices(p.host)
		c.SetReadLimit(256 * 1024)
	}
	r.mu.Unlock()
	// Phones get a request budget and a byte budget per minute. Attachment chunks
	// (up to 8 attachments of 8 MB each) need many requests but stay within bytes.
	count, bytes, window := 0, 0, time.Now()
	for {
		_ = c.SetReadDeadline(time.Now().Add(65 * time.Second))
		_, data, err := c.ReadMessage()
		if err != nil {
			return
		}
		var e envelope
		if json.Unmarshal(data, &e) != nil {
			return
		}
		if e.Type == "pong" {
			continue
		}
		if !p.owner {
			if time.Since(window) > time.Minute {
				count, bytes, window = 0, 0, time.Now()
			}
			count++
			bytes += len(data)
			if count > 600 || bytes > 96*1024*1024 {
				return
			}
		}
		r.mu.Lock()
		r.route(p, e)
		r.mu.Unlock()
	}
}
func (r *relay) detach(p *peer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.connections, p)
	if p.owner && r.hosts[p.host] == p {
		delete(r.hosts, p.host)
		r.closeIngress(p.host)
		for key, t := range r.tickets {
			if t.Host == p.host {
				delete(r.tickets, key)
			}
		}
		for _, m := range r.mobiles[p.host] {
			m.send(map[string]any{"type": "host", "online": false})
		}
	} else if !p.owner && r.mobiles[p.host][p.id] == p {
		delete(r.mobiles[p.host], p.id)
		if h := r.hosts[p.host]; h != nil {
			h.send(envelope{Type: "peer.leave", Peer: p.id})
			r.sendDevices(p.host)
		}
	}
}

// Called while holding mu: routing and revocation are ordered atomically.
func (r *relay) route(p *peer, e envelope) {
	if p.owner {
		if r.hosts[p.host] != p {
			return
		}
		switch e.Type {
		case "pair":
			for key, t := range r.tickets {
				if t.Host == p.host || time.Now().After(t.Expires) {
					delete(r.tickets, key)
				}
			}
			token, expires := secret(), time.Now().Add(5*time.Minute)
			r.tickets[digest(token)] = ticket{Host: p.host, Expires: expires}
			p.send(map[string]any{"type": "ticket", "ticket": token, "expiresAt": expires.UnixMilli()})
		case "revoke":
			h := r.records[p.host]
			old, ok := h.Devices[e.DeviceID]
			if !ok {
				return
			}
			delete(h.Devices, e.DeviceID)
			if r.persist() != nil {
				h.Devices[e.DeviceID] = old
				p.send(envelope{Type: "error", Error: "无法保存撤销结果，请重试"})
				return
			}
			for id, m := range r.mobiles[p.host] {
				if m.device == e.DeviceID {
					delete(r.mobiles[p.host], id)
					_ = m.conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4401, "设备已移除"), time.Now().Add(time.Second))
					m.close()
					p.send(envelope{Type: "peer.leave", Peer: id})
				}
			}
			r.sendDevices(p.host)
		case "ingress":
			if e.Enabled {
				r.published[p.host] = true
			} else {
				r.closeIngress(p.host)
			}
		case "http.head", "http.data", "http.end":
			r.ingressFrame(p, e)
		case "event", "response":
			if e.Peer == "" && e.Type == "event" {
				for _, m := range r.mobiles[p.host] {
					m.send(e)
				}
			} else if m := r.mobiles[p.host][e.Peer]; m != nil {
				e.Peer = ""
				m.send(e)
			}
		}
	} else if r.mobiles[p.host][p.id] == p && e.Type == "request" && len(e.ID) > 0 && len(e.ID) <= 100 && len(e.Method) <= 40 {
		if h := r.hosts[p.host]; h != nil {
			h.send(envelope{Type: "request", ID: e.ID, Peer: p.id, Method: e.Method, Params: e.Params})
		} else {
			p.send(envelope{Type: "response", ID: e.ID, Error: "Mac 已离线，请保持客户端运行"})
		}
	}
}
