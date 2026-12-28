package main

import (
	"bufio"
	"io"
	"net/http"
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
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			done <- "error " + err.Error()
			return
		}
		defer res.Body.Close()
		line, _ := bufio.NewReader(res.Body).ReadString('\n')
		done <- res.Header.Get("Content-Type") + "|" + line
		_, _ = io.ReadAll(res.Body)
	}()
	request := readType(t, host, "http")
	params := request["params"].(map[string]any)
	headers := params["headers"].(map[string]any)
	if params["path"] != "/mcp" || params["query"] != "x=1" || params["body"] != `{"jsonrpc":"2.0"}` ||
		headers["authorization"] != "Bearer caller-token" || headers["cookie"] != nil {
		t.Fatalf("unexpected request %v", params)
	}
	id := request["id"].(string)
	_ = host.WriteJSON(envelope{Type: "http.head", ID: id, Status: 200, Headers: map[string]string{"Content-Type": "text/event-stream", "Set-Cookie": "x"}})
	_ = host.WriteJSON(envelope{Type: "http.data", ID: id, Chunk: "data: 你好\n"})
	if got := <-done; got != "text/event-stream|data: 你好\n" {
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
