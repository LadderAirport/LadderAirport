package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/ladderairport/panel/internal/api"
	"github.com/ladderairport/panel/internal/store"
)

func TestFRPTunnelsClientPullReportAndObservations(t *testing.T) {
	live := &frpsMockLive{mockLive: &mockLive{pingOK: true}, state: "stopped"}
	ts, adminClient, st := newTestServer(t, nil, func(context.Context, store.Node, string) (api.NodeLive, error) {
		return live, nil
	})
	resp := login(t, adminClient, ts.URL, "admin")
	resp.Body.Close()

	node := &store.Node{
		Name: "frp-edge", Address: "198.51.100.10", GRPCPort: 50051,
		Status: "online", Capabilities: []string{"frps-v1", "frps-mappings-v1"},
	}
	if err := st.CreateNode(node); err != nil {
		t.Fatal(err)
	}

	// Enable FRPS on the node via existing LadderAirport pipeline.
	frpsResp, _ := doJSON(t, adminClient, http.MethodPut, ts.URL+"/api/v1/nodes/"+node.ID+"/frps", map[string]any{
		"enabled":              true,
		"bind_addr":            "0.0.0.0",
		"bind_port":            7000,
		"proxy_bind_addr":      "0.0.0.0",
		"allow_ports":          []map[string]int{{"start": 20000, "end": 20050}},
		"auth_token":           "edge-frps-token",
		"tls_force":            true,
		"max_ports_per_client": 8,
	})
	if frpsResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT frps status = %d", frpsResp.StatusCode)
	}

	// Create FRP client.
	cResp, cPayload := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/clients", map[string]any{
		"name": "nas-home", "note": "test", "enabled": true,
	})
	if cResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST frp/clients status = %d payload = %#v", cResp.StatusCode, cPayload)
	}
	clientToken, _ := cPayload["generated_token"].(string)
	clientObj, _ := cPayload["client"].(map[string]any)
	clientID, _ := clientObj["id"].(string)
	if clientToken == "" || clientID == "" {
		t.Fatalf("missing token or client id: %#v", cPayload)
	}

	// Reject out-of-range port.
	badResp, _ := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/tunnels", map[string]any{
		"node_id": node.ID, "client_id": clientID, "name": "bad-port",
		"type": "tcp", "local_ip": "127.0.0.1", "local_port": 22, "remote_port": 29999, "enabled": true,
	})
	if badResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for out-of-range port, got %d", badResp.StatusCode)
	}

	// Create valid TCP tunnel.
	tResp, tPayload := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/tunnels", map[string]any{
		"node_id": node.ID, "client_id": clientID, "name": "ssh-nas",
		"type": "tcp", "local_ip": "127.0.0.1", "local_port": 22, "remote_port": 20022, "enabled": true,
	})
	if tResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST frp/tunnels status = %d payload = %#v", tResp.StatusCode, tPayload)
	}

	// Pull config as ladder-frpc with Bearer token (no admin cookie).
	req, err := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/frpc/config", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+clientToken)
	pullResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer pullResp.Body.Close()
	if pullResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/frpc/config status = %d", pullResp.StatusCode)
	}
	var cfg struct {
		ClientID   string `json:"client_id"`
		ConfigHash string `json:"config_hash"`
		Changed    bool   `json:"changed"`
		Nodes      []struct {
			NodeID     string `json:"node_id"`
			ServerAddr string `json:"server_addr"`
			ServerPort int    `json:"server_port"`
			AuthToken  string `json:"auth_token"`
			Tunnels    []struct {
				Name       string `json:"name"`
				RemotePort int    `json:"remote_port"`
			} `json:"tunnels"`
		} `json:"nodes"`
	}
	if err := json.NewDecoder(pullResp.Body).Decode(&cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.ClientID != clientID || cfg.ConfigHash == "" || len(cfg.Nodes) != 1 {
		t.Fatalf("unexpected pull config: %+v", cfg)
	}
	if cfg.Nodes[0].ServerAddr != "198.51.100.10" || cfg.Nodes[0].AuthToken != "edge-frps-token" || len(cfg.Nodes[0].Tunnels) != 1 {
		t.Fatalf("unexpected node bundle: %+v", cfg.Nodes[0])
	}

	// Report status as ladder-frpc.
	reportBody, _ := json.Marshal(map[string]any{
		"applied_config_hash": cfg.ConfigHash,
		"hostname":            "nas-box",
		"os":                  "linux",
		"arch":                "amd64",
		"version":             "frp-0.69.0",
		"nodes":               []map[string]any{{"node_id": node.ID, "state": "running", "tunnel_count": 1}},
	})
	repReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/frpc/report", bytes.NewReader(reportBody))
	repReq.Header.Set("Authorization", "Bearer "+clientToken)
	repReq.Header.Set("Content-Type", "application/json")
	repResp, err := http.DefaultClient.Do(repReq)
	if err != nil {
		t.Fatal(err)
	}
	repResp.Body.Close()
	if repResp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/v1/frpc/report status = %d", repResp.StatusCode)
	}

	// Verify client is online and converged.
	updated, err := st.GetFRPClient(clientID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Status != "online" || updated.AppliedConfigHash != cfg.ConfigHash || updated.Hostname != "nas-box" {
		t.Fatalf("unexpected reported client: %+v", updated)
	}

	// Verify live FRPS observations aggregate through existing NodeFRPSMappings.
	obsResp, obsPayload := doJSON(t, adminClient, http.MethodGet, ts.URL+"/api/v1/frp/observations", nil)
	if obsResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/frp/observations status = %d payload = %#v", obsResp.StatusCode, obsPayload)
	}
	obsClients, _ := obsPayload["clients"].([]any)
	if len(obsClients) != 1 {
		t.Fatalf("expected 1 observed client from mock frps, got %#v", obsPayload)
	}

	// Verify node-capability guards: HTTP/HTTPS/TCPMux rejected when node lacks those ports.
	for _, tc := range []map[string]any{
		{"name": "no-http", "type": "http", "custom_domains": []string{"a.example.com"}},
		{"name": "no-https", "type": "https", "custom_domains": []string{"b.example.com"}},
		{"name": "no-mux", "type": "tcpmux", "custom_domains": []string{"c.example.com"}},
	} {
		tc["node_id"] = node.ID
		tc["client_id"] = clientID
		tc["local_ip"] = "127.0.0.1"
		tc["local_port"] = 8080
		tc["enabled"] = true
		r, _ := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/tunnels", tc)
		if r.StatusCode != http.StatusBadRequest {
			t.Fatalf("%s: expected 400 when node lacks listener port, got %d", tc["name"], r.StatusCode)
		}
	}

	// Configure vhost_http_port on node -> HTTP tunnel with custom_domains succeeds, subdomain still blocked.
	frpsResp2, _ := doJSON(t, adminClient, http.MethodPut, ts.URL+"/api/v1/nodes/"+node.ID+"/frps", map[string]any{
		"enabled":              true,
		"bind_addr":            "0.0.0.0",
		"bind_port":            7000,
		"proxy_bind_addr":      "0.0.0.0",
		"allow_ports":          []map[string]int{{"start": 20000, "end": 20050}},
		"tls_force":            true,
		"max_ports_per_client": 8,
		"vhost_http_port":      8080,
	})
	if frpsResp2.StatusCode != http.StatusOK {
		t.Fatalf("PUT frps with vhost_http_port status = %d", frpsResp2.StatusCode)
	}
	subResp, _ := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/tunnels", map[string]any{
		"node_id": node.ID, "client_id": clientID, "name": "http-sub",
		"type": "http", "local_ip": "127.0.0.1", "local_port": 80, "subdomain": "app", "enabled": true,
	})
	if subResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 when node lacks subdomain_host, got %d", subResp.StatusCode)
	}
	httpResp, _ := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/tunnels", map[string]any{
		"node_id": node.ID, "client_id": clientID, "name": "http-app",
		"type": "http", "local_ip": "127.0.0.1", "local_port": 80, "custom_domains": []string{"app.example.com"}, "enabled": true,
	})
	if httpResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for HTTP tunnel when vhost_http_port is set, got %d", httpResp.StatusCode)
	}

	// Clearing vhost_http_port on the node must disable generating the HTTP tunnel in /api/v1/frpc/config.
	frpsResp3, _ := doJSON(t, adminClient, http.MethodPut, ts.URL+"/api/v1/nodes/"+node.ID+"/frps", map[string]any{
		"enabled":              true,
		"bind_addr":            "0.0.0.0",
		"bind_port":            7000,
		"proxy_bind_addr":      "0.0.0.0",
		"allow_ports":          []map[string]int{{"start": 20000, "end": 20050}},
		"tls_force":            true,
		"max_ports_per_client": 8,
		"vhost_http_port":      0,
	})
	if frpsResp3.StatusCode != http.StatusOK {
		t.Fatalf("PUT frps clearing vhost_http_port status = %d", frpsResp3.StatusCode)
	}
	req2, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/frpc/config", nil)
	req2.Header.Set("Authorization", "Bearer "+clientToken)
	pullResp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	defer pullResp2.Body.Close()
	var cfg2 struct {
		Nodes []struct {
			Tunnels []struct {
				Name string `json:"name"`
			} `json:"tunnels"`
		} `json:"nodes"`
	}
	if err := json.NewDecoder(pullResp2.Body).Decode(&cfg2); err != nil {
		t.Fatal(err)
	}
	if len(cfg2.Nodes) != 1 || len(cfg2.Nodes[0].Tunnels) != 1 || cfg2.Nodes[0].Tunnels[0].Name != "ssh-nas" {
		t.Fatalf("expected HTTP tunnel to be omitted when node vhost_http_port is cleared, got %+v", cfg2)
	}
}

func TestFRPCWebSocketPushReportAndImmediateOffline(t *testing.T) {
	live := &frpsMockLive{mockLive: &mockLive{pingOK: true}, state: "stopped"}
	ts, adminClient, st := newTestServer(t, nil, func(context.Context, store.Node, string) (api.NodeLive, error) {
		return live, nil
	})
	resp := login(t, adminClient, ts.URL, "admin")
	resp.Body.Close()

	node := &store.Node{
		Name: "ws-edge", Address: "198.51.100.20", GRPCPort: 50051,
		Status: "online", Capabilities: []string{"frps-v1", "frps-mappings-v1"},
	}
	if err := st.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	frpsResp, _ := doJSON(t, adminClient, http.MethodPut, ts.URL+"/api/v1/nodes/"+node.ID+"/frps", map[string]any{
		"enabled": true, "bind_addr": "0.0.0.0", "bind_port": 7000, "proxy_bind_addr": "0.0.0.0",
		"allow_ports": []map[string]int{{"start": 20000, "end": 20050}}, "auth_token": "ws-frps-tok", "tls_force": true,
	})
	if frpsResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT frps status = %d", frpsResp.StatusCode)
	}

	cResp, cPayload := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/clients", map[string]any{
		"name": "ws-client", "enabled": true,
	})
	if cResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST frp/clients status = %d", cResp.StatusCode)
	}
	clientToken := cPayload["generated_token"].(string)
	clientID := cPayload["client"].(map[string]any)["id"].(string)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/v1/frpc/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		Subprotocols: []string{"ladder-frpc.v1"},
		HTTPHeader:   http.Header{"Authorization": []string{"Bearer " + clientToken}},
	})
	if err != nil {
		t.Fatalf("websocket.Dial error: %v", err)
	}

	// 1. Receive initial empty config frame.
	_, raw, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("initial Read error: %v", err)
	}
	var env1 struct {
		Type   string `json:"type"`
		Config struct {
			ConfigHash string `json:"config_hash"`
			Nodes      []any  `json:"nodes"`
		} `json:"config"`
	}
	if err := json.Unmarshal(raw, &env1); err != nil || env1.Type != "config" || len(env1.Config.Nodes) != 0 {
		t.Fatalf("unexpected initial frame: %s (%v)", string(raw), err)
	}

	// 2. Send report frame over WS -> client becomes online.
	repRaw, _ := json.Marshal(map[string]any{
		"type": "report",
		"report": map[string]any{
			"applied_config_hash": env1.Config.ConfigHash,
			"hostname":            "ws-host",
			"os":                  "darwin",
			"arch":                "arm64",
			"version":             "frp-0.69.0",
		},
	})
	if err := conn.Write(ctx, websocket.MessageText, repRaw); err != nil {
		t.Fatalf("Write report error: %v", err)
	}

	// 3. Create tunnel on Panel -> must push updated config frame immediately over WS.
	tResp, _ := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/tunnels", map[string]any{
		"node_id": node.ID, "client_id": clientID, "name": "ws-ssh",
		"type": "tcp", "local_ip": "127.0.0.1", "local_port": 22, "remote_port": 20022, "enabled": true,
	})
	if tResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST tunnel status = %d", tResp.StatusCode)
	}
	_, raw2, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("push Read error: %v", err)
	}
	var env2 struct {
		Type   string `json:"type"`
		Config struct {
			ConfigHash string `json:"config_hash"`
			Nodes      []struct {
				Tunnels []struct {
					Name string `json:"name"`
				} `json:"tunnels"`
			} `json:"nodes"`
		} `json:"config"`
	}
	if err := json.Unmarshal(raw2, &env2); err != nil || env2.Type != "config" || len(env2.Config.Nodes) != 1 || env2.Config.Nodes[0].Tunnels[0].Name != "ws-ssh" {
		t.Fatalf("unexpected pushed frame: %s (%v)", string(raw2), err)
	}

	// Verify client is online before close.
	cOnline, err := st.GetFRPClient(clientID)
	if err != nil || cOnline.Status != "online" || cOnline.Hostname != "ws-host" {
		t.Fatalf("expected online client after WS report, got %+v (%v)", cOnline, err)
	}

	// 3.5 Send remote upgrade command from Panel over WS and verify client handshake.
	upgradeDone := make(chan struct{})
	var upgStatus int
	var upgPayload map[string]any
	go func() {
		defer close(upgradeDone)
		r, p := doJSON(t, adminClient, http.MethodPost, ts.URL+"/api/v1/frp/clients/"+clientID+"/upgrade", map[string]any{
			"version": "v0.3.0",
		})
		upgStatus = r.StatusCode
		upgPayload = p
	}()
	_, upgRaw, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("upgrade frame Read error: %v", err)
	}
	var upgEnv struct {
		Type    string `json:"type"`
		Upgrade struct {
			RequestID string `json:"request_id"`
			Version   string `json:"version"`
		} `json:"upgrade"`
	}
	if err := json.Unmarshal(upgRaw, &upgEnv); err != nil || upgEnv.Type != "upgrade" || upgEnv.Upgrade.Version != "v0.3.0" {
		t.Fatalf("unexpected upgrade frame: %s (%v)", string(upgRaw), err)
	}
	resRaw, _ := json.Marshal(map[string]any{
		"type": "upgrade_result",
		"upgrade_result": map[string]any{
			"request_id":       upgEnv.Upgrade.RequestID,
			"status":           "applying",
			"version":          "v0.3.0",
			"previous_version": "v0.2.0",
			"message":          "正在重启切换",
		},
	})
	if err := conn.Write(ctx, websocket.MessageText, resRaw); err != nil {
		t.Fatalf("Write upgrade_result error: %v", err)
	}
	<-upgradeDone
	if upgStatus != http.StatusOK || upgPayload["ok"] != true || upgPayload["version"] != "v0.3.0" {
		t.Fatalf("unexpected upgrade HTTP response: status=%d payload=%#v", upgStatus, upgPayload)
	}

	// 4. Close WS -> Panel marks client offline immediately.
	_ = conn.Close(websocket.StatusNormalClosure, "bye")
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		cAfter, err := st.GetFRPClient(clientID)
		if err == nil && cAfter.Status == "offline" {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	cAfter, _ := st.GetFRPClient(clientID)
	t.Fatalf("expected client to be marked offline immediately after WS close, got %+v", cAfter)
}
