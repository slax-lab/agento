package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const testKey = "test-registration-key-not-for-production"

type fixture struct {
	r      *relay
	server *httptest.Server
	t      *testing.T
}

func setup(t *testing.T, file string) *fixture {
	t.Helper()
	r, err := newRelay(file, testKey)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(r.handler())
	f := &fixture{r, server, t}
	t.Cleanup(func() { r.close(); server.Close() })
	return f
}
func (f *fixture) post(path string, body any, key string, want int) map[string]any {
	f.t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", f.server.URL+path, bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	defer resp.Body.Close()
	var result map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&result)
	if resp.StatusCode != want {
		f.t.Fatalf("%s: status %d, want %d: %v", path, resp.StatusCode, want, result)
	}
	return result
}
func (f *fixture) register() map[string]any {
	return f.post("/v1/hosts", map[string]string{"name": "Test Mac"}, testKey, 201)
}
func (f *fixture) socket(role string, credentials map[string]any) *websocket.Conn {
	f.t.Helper()
	c, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v1/socket", nil)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _ = c.Close() })
	auth := map[string]any{"type": "auth", "role": role, "hostId": credentials["hostId"], "deviceId": credentials["deviceId"], "token": credentials["token"]}
	if err = c.WriteJSON(auth); err != nil {
		f.t.Fatal(err)
	}
	return c
}
func readType(t *testing.T, c *websocket.Conn, kind string) map[string]any {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		var m map[string]any
		if err := c.ReadJSON(&m); err != nil {
			t.Fatalf("waiting for %s: %v", kind, err)
		}
		if m["type"] == kind {
			return m
		}
	}
}
func pairPhone(f *fixture, host *websocket.Conn) map[string]any {
	f.t.Helper()
	_ = host.WriteJSON(envelope{Type: "pair"})
	ticket := readType(f.t, host, "ticket")
	return f.post("/v1/pair", map[string]any{"ticket": ticket["ticket"], "name": "Test phone"}, "", 200)
}

func TestPairingRoutingReconnectRevocation(t *testing.T) {
	file := filepath.Join(t.TempDir(), "relay.json")
	f := setup(t, file)
	f.post("/v1/hosts", map[string]string{"name": "Test"}, "wrong", 401)
	h := f.register()
	host := f.socket("host", h)
	readType(t, host, "ready")
	phone := pairPhone(f, host)
	mobile := f.socket("mobile", phone)
	if readType(t, mobile, "ready")["online"] != true {
		t.Fatal("host should be online")
	}
	joined := readType(t, host, "peer.join")
	peerID := joined["peer"].(string)
	_ = mobile.WriteJSON(map[string]any{"type": "request", "id": "r1", "method": "select", "peer": "spoofed", "params": map[string]string{"key": "conversation"}})
	request := readType(t, host, "request")
	if request["peer"] != peerID || request["method"] != "select" {
		t.Fatal("server must replace peer identity")
	}
	_ = host.WriteJSON(map[string]any{"type": "response", "peer": peerID, "id": "r1", "result": map[string]string{"text": "完整会话内容"}})
	response := readType(t, mobile, "response")
	if response["result"].(map[string]any)["text"] != "完整会话内容" {
		t.Fatal("response corrupted")
	}
	_ = host.Close()
	if readType(t, mobile, "host")["online"] != false {
		t.Fatal("offline status missing")
	}
	_ = mobile.WriteJSON(envelope{Type: "request", ID: "offline", Method: "send"})
	if readType(t, mobile, "response")["error"] == nil {
		t.Fatal("offline writes must fail")
	}
	host = f.socket("host", h)
	readType(t, host, "ready")
	readType(t, host, "peer.join")
	if readType(t, mobile, "host")["online"] != true {
		t.Fatal("reconnect status missing")
	}
	_ = host.WriteJSON(map[string]any{"type": "revoke", "deviceId": phone["deviceId"]})
	_ = mobile.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, _, err := mobile.ReadMessage()
	if !websocket.IsCloseError(err, 4401) {
		t.Fatalf("revocation must disconnect: %v", err)
	}
	restarted := setup(t, file)
	denied := restarted.socket("mobile", phone)
	readType(t, denied, "unauthorized")
	persistedHost := restarted.socket("host", h)
	readType(t, persistedHost, "ready")
}

func TestTicketsAreOneTimeExpireAndRotate(t *testing.T) {
	f := setup(t, "")
	host := f.socket("host", f.register())
	readType(t, host, "ready")
	_ = host.WriteJSON(envelope{Type: "pair"})
	first := readType(t, host, "ticket")["ticket"].(string)
	_ = host.WriteJSON(envelope{Type: "pair"})
	second := readType(t, host, "ticket")["ticket"].(string)
	f.post("/v1/pair", map[string]string{"ticket": first}, "", 410)
	f.r.mu.Lock()
	value := f.r.tickets[digest(second)]
	value.Expires = time.Now().Add(-time.Second)
	f.r.tickets[digest(second)] = value
	f.r.mu.Unlock()
	f.post("/v1/pair", map[string]string{"ticket": second}, "", 410)
	_ = host.WriteJSON(envelope{Type: "pair"})
	third := readType(t, host, "ticket")["ticket"].(string)
	f.post("/v1/pair", map[string]string{"ticket": third}, "", 200)
	f.post("/v1/pair", map[string]string{"ticket": third}, "", 410)
}

func TestHostIsolationAndPersistence(t *testing.T) {
	file := filepath.Join(t.TempDir(), "relay.json")
	f := setup(t, file)
	a, b := f.register(), f.register()
	ah, bh := f.socket("host", a), f.socket("host", b)
	readType(t, ah, "ready")
	readType(t, bh, "ready")
	phone := pairPhone(f, ah)
	m := f.socket("mobile", phone)
	readType(t, m, "ready")
	peerID := readType(t, ah, "peer.join")["peer"].(string)
	_ = bh.WriteJSON(map[string]any{"type": "event", "peer": peerID, "event": "chat", "data": "cross-host leak"})
	_ = ah.WriteJSON(map[string]any{"type": "event", "peer": peerID, "event": "chat", "data": "own host"})
	if readType(t, m, "event")["data"] != "own host" {
		t.Fatal("cross-host delivery")
	}
	bad := map[string]any{"hostId": b["hostId"], "deviceId": phone["deviceId"], "token": phone["token"]}
	readType(t, f.socket("mobile", bad), "unauthorized")
	restarted := setup(t, file)
	readType(t, restarted.socket("host", a), "ready")
	if readType(t, restarted.socket("mobile", phone), "ready")["online"] != true {
		t.Fatal("persistent mobile auth failed")
	}
}

func TestRejectBrowserAndOversizedBody(t *testing.T) {
	f := setup(t, "")
	req, _ := http.NewRequest("POST", f.server.URL+"/v1/pair", strings.NewReader("{}"))
	req.Header.Set("Origin", "https://untrusted.example")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 403 {
		t.Fatal("browser request accepted")
	}
	f.post("/v1/pair", map[string]string{"ticket": strings.Repeat("a", 9000)}, "", 400)
}

func TestOnlyHostOwnerCanRetireRegistration(t *testing.T) {
	file := filepath.Join(t.TempDir(), "relay.json")
	f := setup(t, file)
	credentials := f.register()
	host := f.socket("host", credentials)
	readType(t, host, "ready")
	phone := pairPhone(f, host)
	for _, attempt := range []struct {
		token  string
		status int
	}{{phone["token"].(string), 401}, {credentials["token"].(string), 204}} {
		req, _ := http.NewRequest("DELETE", f.server.URL+"/v1/hosts/"+credentials["hostId"].(string), nil)
		req.Header.Set("Authorization", "Bearer "+attempt.token)
		response, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != attempt.status {
			t.Fatalf("retirement status %d, want %d", response.StatusCode, attempt.status)
		}
	}
	restarted := setup(t, file)
	readType(t, restarted.socket("host", credentials), "unauthorized")
	readType(t, restarted.socket("mobile", phone), "unauthorized")
}

func TestReactNativeSameOriginWebSocket(t *testing.T) {
	f := setup(t, "")
	credentials := f.register()
	headers := http.Header{"Origin": []string{f.server.URL}}
	c, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v1/socket", headers)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if err = c.WriteJSON(map[string]any{"type": "auth", "role": "host", "hostId": credentials["hostId"], "token": credentials["token"]}); err != nil {
		t.Fatal(err)
	}
	readType(t, c, "ready")
}

func TestAutoRegistrationIsOptInScopedAndBounded(t *testing.T) {
	file := filepath.Join(t.TempDir(), "state.json")
	old := setup(t, "")
	old.post("/v1/hosts/auto", map[string]string{}, "", 405)
	r, err := newRelay(file, testKey)
	if err != nil {
		t.Fatal(err)
	}
	r.autoRegistration = true
	server := httptest.NewServer(r.handler())
	f := &fixture{r, server, t}
	t.Cleanup(func() { r.close(); server.Close() })
	admin := f.register()
	f.post("/v1/hosts", map[string]string{}, "", 401)
	h := f.post("/v1/hosts/auto", map[string]any{"hostId": admin["hostId"], "name": "fake"}, "", 201)
	if h["hostId"] == admin["hostId"] {
		t.Fatal("host reused")
	}
	host := f.socket("host", h)
	readType(t, host, "ready")
	phone := pairPhone(f, host)
	if phone["hostId"] != h["hostId"] {
		t.Fatal("incorrect host")
	}
	guest := f.post("/v1/hosts/auto", map[string]string{}, "", 201)
	id := guest["hostId"].(string)
	r.mu.Lock()
	r.records[id].PendingUntil = time.Now().Unix() - 1
	r.mu.Unlock()
	f.post("/v1/hosts/auto", map[string]string{}, "", 201)
	f.post("/v1/hosts/auto", map[string]string{}, "", 429)
	reloaded, err := newRelay(file, testKey)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.records[id] != nil || len(reloaded.records[h["hostId"].(string)].Devices) != 1 ||
		reloaded.records[h["hostId"].(string)].PendingUntil != 0 || reloaded.records[admin["hostId"].(string)] == nil {
		t.Fatal("registration retention")
	}
}
