package main

import (
	"bufio"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestIngressIsOptInStreamsAndCancels(t *testing.T) {
	f := setup(t, "")
	h := f.register()
	url := f.server.URL + "/v1/agents/" + h["hostId"].(string) + "/mcp"
	host := f.socket("host", h)
	readType(t, host, "ready")
	if res, _ := http.Post(url, "application/json", strings.NewReader("{}")); res.StatusCode != 404 {
		t.Fatal("ingress must stay closed until the host publishes it")
	}
	_ = host.WriteJSON(envelope{Type: "ingress", Enabled: true})
	time.Sleep(50 * time.Millisecond)
	done := make(chan string)
	go func() {
		req, _ := http.NewRequest("POST", url+"?x=1", strings.NewReader(`{"jsonrpc":"2.0"}`))
		req.Header.Set("Authorization", "Bearer caller-token")
		req.Header.Set("Cookie", "secret")
		req.Header.Set("X-Conversation-Id", "thread")
		req.Header.Set("X-Session-Id", "session")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			done <- "error " + err.Error()
			return
		}
		defer res.Body.Close()
		line, _ := bufio.NewReader(res.Body).ReadString('\n')
		done <- res.Header.Get("Content-Type") + "|" + res.Header.Get("X-Conversation-Id") + "|" + res.Header.Get("Set-Cookie") + "|" + line
		_, _ = io.ReadAll(res.Body)
	}()
	request := readType(t, host, "http")
	params := request["params"].(map[string]any)
	headers := params["headers"].(map[string]any)
	if params["path"] != "/mcp" || params["query"] != "x=1" || params["body"] != `{"jsonrpc":"2.0"}` ||
		headers["authorization"] != "Bearer caller-token" || headers["cookie"] != nil ||
		headers["x-conversation-id"] != "thread" || headers["x-session-id"] != "session" {
		t.Fatalf("unexpected request %v", params)
	}
	id := request["id"].(string)
	_ = host.WriteJSON(envelope{Type: "http.head", ID: id, Status: 200, Headers: map[string]string{"Content-Type": "text/event-stream", "Set-Cookie": "x", "X-Conversation-Id": "thread"}})
	_ = host.WriteJSON(envelope{Type: "http.data", ID: id, Chunk: "data: 你好\n"})
	if got := <-done; got != "text/event-stream|thread||data: 你好\n" {
		t.Fatalf("stream not delivered: %q", got)
	}
	_ = host.WriteJSON(envelope{Type: "http.end", ID: id})

	other := f.register()
	if res, _ := http.Post(f.server.URL+"/v1/agents/"+other["hostId"].(string)+"/mcp", "application/json", nil); res.StatusCode != 404 {
		t.Fatal("another host must not be reachable")
	}

	go func() {
		res, err := http.Post(url, "application/json", nil)
		if err == nil {
			res.Body.Close()
		}
	}()
	readType(t, host, "http")
	_ = host.Close()
	time.Sleep(100 * time.Millisecond)
	if res, _ := http.Post(url, "application/json", nil); res.StatusCode != 404 {
		t.Fatal("a reconnecting host must publish again")
	}
}

func TestIngressCancelsWhenCallerLeaves(t *testing.T) {
	f := setup(t, "")
	h := f.register()
	host := f.socket("host", h)
	readType(t, host, "ready")
	_ = host.WriteJSON(envelope{Type: "ingress", Enabled: true})
	time.Sleep(50 * time.Millisecond)
	client := &http.Client{Timeout: 300 * time.Millisecond}
	go func() {
		if res, err := client.Post(f.server.URL+"/v1/agents/"+h["hostId"].(string)+"/v1/chat/completions", "application/json", nil); err == nil {
			res.Body.Close()
		}
	}()
	id := readType(t, host, "http")["id"]
	if readType(t, host, "http.cancel")["id"] != id {
		t.Fatal("host must learn that the caller left")
	}
}

func TestIngressOutlivesServerWriteTimeout(t *testing.T) {
	f := setup(t, "")
	h := f.register()
	host := f.socket("host", h)
	readType(t, host, "ready")
	_ = host.WriteJSON(envelope{Type: "ingress", Enabled: true})
	time.Sleep(50 * time.Millisecond)
	server := httptest.NewUnstartedServer(f.r.handler())
	server.Config.WriteTimeout = 100 * time.Millisecond
	server.Start()
	defer server.Close()
	url := server.URL + "/v1/agents/" + h["hostId"].(string) + "/openai/v1/chat/completions"
	result := make(chan string, 1)
	go func() {
		res, err := (&http.Client{Timeout: 3 * time.Second}).Post(url, "application/json", nil)
		if err != nil {
			result <- err.Error()
			return
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		result <- string(body)
	}()
	id := readType(t, host, "http")["id"].(string)
	for _, frame := range []envelope{{Type: "http.head", Status: 200}, {Type: "http.data", Chunk: ": ping\n\n"}, {Type: "http.data", Chunk: "data: [DONE]\n\n"}, {Type: "http.end"}} {
		time.Sleep(120 * time.Millisecond)
		frame.ID = id
		_ = host.WriteJSON(frame)
	}
	if got := <-result; got != ": ping\n\ndata: [DONE]\n\n" {
		t.Fatalf("truncated reply: %q", got)
	}
}

func TestIngressInterruptedStreamDoesNotFinishSuccessfully(t *testing.T) {
	f := setup(t, "")
	h := f.register()
	host := f.socket("host", h)
	readType(t, host, "ready")
	_ = host.WriteJSON(envelope{Type: "ingress", Enabled: true})
	// Wait until the server has processed the publication on this socket.
	_ = host.WriteJSON(envelope{Type: "pair"})
	readType(t, host, "ticket")
	for _, mode := range []string{"failed", "oversize", "disconnected"} {
		t.Run(mode, func(t *testing.T) {
			result := make(chan string, 1)
			go func() {
				res, err := (&http.Client{Timeout: 3 * time.Second}).Post(f.server.URL+"/v1/agents/"+h["hostId"].(string)+"/v1/chat/completions", "application/json", nil)
				if err != nil {
					result <- err.Error()
					return
				}
				defer res.Body.Close()
				data, err := io.ReadAll(res.Body)
				if err != io.ErrUnexpectedEOF {
					result <- "did not report interrupted stream"
					return
				}
				result <- string(data)
			}()
			id := readType(t, host, "http")["id"].(string)
			_ = host.WriteJSON(envelope{Type: "http.head", ID: id, Status: 200})
			_ = host.WriteJSON(envelope{Type: "http.data", ID: id, Chunk: "partial"})
			switch mode {
			case "failed":
				_ = host.WriteJSON(envelope{Type: "http.end", ID: id, Error: "stream_interrupted"})
			case "oversize":
				_ = host.WriteJSON(envelope{Type: "http.data", ID: id, Chunk: strings.Repeat("a", (1<<20)+1)})
				if readType(t, host, "http.cancel")["id"] != id {
					t.Fatal("missing cancellation")
				}
			case "disconnected":
				_ = host.Close()
			}
			if got := <-result; got != "partial" {
				t.Fatalf("unexpected result: %q", got)
			}
		})
	}
}
