package api_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/ladderairport/panel/internal/api"
	"github.com/ladderairport/panel/internal/store"
	agentv1 "github.com/ladderairport/proto/gen/go/agent/v1"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type mcpLive struct{ mockLive }

func (m *mcpLive) StreamLogs(_ context.Context, _ string, _ int32) (agentv1.AgentControl_StreamLogsClient, error) {
	return &logStream{lines: []*agentv1.LogLine{
		{TsUnixMs: 1000, Level: "info", Source: "agent", Message: "已应用配置"},
		{TsUnixMs: 2000, Level: "info", Source: "proxy", Message: "[11 0ms] inbound/vless[vr]: inbound connection from 1.2.3.4:5"},
		{TsUnixMs: 3000, Level: "error", Source: "proxy", Message: "[12 3ms] inbound/vless[vr]: REALITY: processed invalid connection"},
		{TsUnixMs: 4000, Level: "warn", Message: "上报失败：i/o timeout"},
	}}, nil
}

type bearerRoundTripper struct{ token string }

func (b bearerRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func mcpConnect(t *testing.T, baseURL, token string) *mcp.ClientSession {
	t.Helper()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint:             baseURL + "/mcp",
		HTTPClient:           &http.Client{Transport: bearerRoundTripper{token}},
		MaxRetries:           -1,
		DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func callTool(t *testing.T, cs *mcp.ClientSession, name string, args map[string]any) (*mcp.CallToolResult, string) {
	t.Helper()
	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	raw, _ := json.Marshal(res)
	return res, string(raw)
}

func TestMCPReadToolsNeverLeakCredentials(t *testing.T) {
	live := func(context.Context, store.Node, string) (api.NodeLive, error) {
		return &mcpLive{mockLive{pingOK: true, metricsOK: true}}, nil
	}
	ts, _, st := newTestServer(t, nil, live)
	sub := prepareRenderableSubscription(t, st)

	secretInbound := &store.InboundConfig{Name: "vr", Protocol: "vless", Enabled: true, Params: map[string]any{
		"port": 14443, "tls_mode": "reality", "server_name": "www.example.com",
		"handshake_server": "www.example.com", "handshake_server_port": 443,
		"uuid": "5b8c2d9e-1111-4222-8333-944455556666", "private_key": "EpZpYf0AMomQSzdetQdeHOuJZ3KLuxSvO28k5X6ObRo",
		"short_id": "a1b2c3d4e5f60718",
	}}
	if err := st.CreateInbound(secretInbound); err != nil {
		t.Fatal(err)
	}
	nodes, _ := st.ListNodes()
	if err := st.SetNodeInbounds(nodes[0].ID, []string{secretInbound.ID}); err != nil {
		t.Fatal(err)
	}
	source := &store.ExternalSource{Name: "airport", URL: "https://sub.example.net/api/v1/client/subscribe?token=PROVIDERSECRET123", Enabled: true}
	if err := st.CreateExternalSource(source); err != nil {
		t.Fatal(err)
	}

	tok, plain, err := st.CreateAPIToken("claude", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	node, _ := st.GetNode(nodes[0].ID)
	secrets := []string{
		plain, sub.Token, node.Token, "pw-tok", "5b8c2d9e-1111-4222-8333-944455556666",
		"EpZpYf0AMomQSzdetQdeHOuJZ3KLuxSvO28k5X6ObRo", "a1b2c3d4e5f60718", "PROVIDERSECRET123",
	}

	cs := mcpConnect(t, ts.URL, plain)
	tools, err := cs.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(tools.Tools) < 19 {
		t.Fatalf("tools = %d", len(tools.Tools))
	}
	for _, tool := range tools.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Fatalf("%s is not marked read-only", tool.Name)
		}
	}

	calls := map[string]map[string]any{
		"fleet_overview":        {},
		"list_nodes":            {},
		"get_node":              {"node": node.Name},
		"node_logs":             {"node": node.Name},
		"search_fleet_logs":     {"nodes": []string{node.ID}, "level": "error"},
		"node_metrics":          {"node": node.ID},
		"list_inbounds":         {},
		"list_subscriptions":    {},
		"preview_subscription":  {"subscription": sub.Name},
		"list_external_sources": {},
		"list_route_rules":      {},
		"list_proxy_chains":     {},
		"list_proxy_users":      {},
		"list_certificates":     {},
		"list_managed_domains":  {},
		"list_frp":              {},
		"list_tasks":            {},
		"list_audit_logs":       {},
		"preview_node_config":   {"node": node.Name},
	}
	for _, tool := range tools.Tools {
		if _, ok := calls[tool.Name]; !ok {
			t.Errorf("tool %s has no leak test call", tool.Name)
		}
	}
	for name, args := range calls {
		res, raw := callTool(t, cs, name, args)
		if res.IsError {
			t.Errorf("%s returned error: %s", name, raw)
			continue
		}
		for _, secret := range secrets {
			if secret != "" && strings.Contains(raw, secret) {
				t.Errorf("%s leaked %q: %s", name, secret, raw)
			}
		}
	}

	// Log filters: error level from the proxy only.
	_, raw := callTool(t, cs, "node_logs", map[string]any{"node": node.Name, "level": "error"})
	if !strings.Contains(raw, "REALITY") || strings.Contains(raw, "已应用配置") || strings.Contains(raw, "上报失败") {
		t.Fatalf("level filter: %s", raw)
	}
	_, raw = callTool(t, cs, "node_logs", map[string]any{"node": node.Name, "source": "agent"})
	if !strings.Contains(raw, "上报失败") || strings.Contains(raw, "REALITY") {
		t.Fatalf("source filter (legacy lines count as agent): %s", raw)
	}
	res, raw := callTool(t, cs, "get_node", map[string]any{"node": "no-such-node"})
	if !res.IsError || !strings.Contains(raw, "节点不存在") {
		t.Fatalf("unknown node: %s", raw)
	}

	// Calls are audited under the token name.
	audits, err := st.ListAutomationAudits(500)
	if err != nil {
		t.Fatal(err)
	}
	seen := false
	for _, a := range audits {
		if a.Actor == "mcp:claude" && a.Action == "mcp.get_node" {
			seen = true
		}
	}
	if !seen {
		t.Fatalf("no audit row for mcp:claude get_node: %+v", audits)
	}

	// A revoked token stops working.
	if err := st.RevokeAPIToken(tok.ID); err != nil {
		t.Fatal(err)
	}
	if code, _ := postMCP(t, ts.URL, plain); code != http.StatusUnauthorized {
		t.Fatalf("revoked token status = %d", code)
	}
}

func postMCP(t *testing.T, baseURL, token string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, baseURL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(body)
}

func TestMCPAuthentication(t *testing.T) {
	ts, _, st := newTestServer(t, nil, nil)
	if code, body := postMCP(t, ts.URL, ""); code != http.StatusUnauthorized || !strings.Contains(body, "缺少 API 令牌") {
		t.Fatalf("no token: %d %s", code, body)
	}
	if code, body := postMCP(t, ts.URL, "la_wrong"); code != http.StatusUnauthorized || !strings.Contains(body, "令牌无效") {
		t.Fatalf("bad token: %d %s", code, body)
	}
	_, plain, err := st.CreateAPIToken("t", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	// Behind a local reverse proxy the listener is loopback while Host is the
	// public name; that must still work.
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Host = "panel.example.com"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+plain)
	proxied, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	proxied.Body.Close()
	if proxied.StatusCode != http.StatusOK {
		t.Fatalf("proxied Host = %d", proxied.StatusCode)
	}

	// API tokens only open /mcp, never the REST API.
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/nodes", nil)
	req.Header.Set("Authorization", "Bearer "+plain)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("REST with API token = %d", resp.StatusCode)
	}
}

func TestAPITokenManagement(t *testing.T) {
	ts, client, _ := newTestServer(t, nil, nil)
	login(t, client, ts.URL, "admin").Body.Close()
	resp, body := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/api-tokens", map[string]any{"name": "x", "scopes": []string{"write"}})
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("write scope = %d %v", resp.StatusCode, body)
	}
	resp, body = doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/api-tokens", map[string]any{"name": "claude", "expires_in_days": 30})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d %v", resp.StatusCode, body)
	}
	plain, _ := body["plaintext"].(string)
	if !strings.HasPrefix(plain, "la_") {
		t.Fatalf("plaintext = %v", body)
	}
	if code, _ := postMCP(t, ts.URL, plain); code != http.StatusOK {
		t.Fatalf("new token on /mcp = %d", code)
	}
	id, _ := body["token"].(map[string]any)["id"].(string)
	req, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/v1/api-tokens/"+id, nil)
	del, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	del.Body.Close()
	if del.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke = %d", del.StatusCode)
	}
	if code, _ := postMCP(t, ts.URL, plain); code != http.StatusUnauthorized {
		t.Fatalf("revoked token on /mcp = %d", code)
	}
}
