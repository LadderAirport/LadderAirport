package mcpserver

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ladderairport/panel/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type fakeBackend struct {
	routes map[string]any
}

func (f *fakeBackend) API(_ context.Context, _, path string, _ url.Values) (int, []byte, error) {
	v, ok := f.routes[strings.TrimPrefix(path, "/api/v1")]
	if !ok {
		return http.StatusNotFound, []byte(`{"error":"不存在"}`), nil
	}
	b, _ := json.Marshal(v)
	return http.StatusOK, b, nil
}

func (f *fakeBackend) NodeLogs(context.Context, string, int, time.Duration) ([]LogLine, error) {
	return nil, nil
}

type nopGuard struct{}

func (nopGuard) LockedFor(string) time.Duration  { return 0 }
func (nopGuard) Fail(string)                     {}
func (nopGuard) Clear(string)                    {}
func (nopGuard) ClientIP(r *http.Request) string { return r.RemoteAddr }

type bearerRT struct{ token string }

func (b bearerRT) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func connect(t *testing.T, backend Backend) (*mcp.ClientSession, *store.Store) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	_, plain, err := st.CreateAPIToken("unit", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(New(Config{Store: st, Backend: backend, Guard: nopGuard{}, Version: "test"}))
	t.Cleanup(ts.Close)
	cs, err := mcp.NewClient(&mcp.Implementation{Name: "t", Version: "1"}, nil).Connect(context.Background(),
		&mcp.StreamableClientTransport{Endpoint: ts.URL, HTTPClient: &http.Client{Transport: bearerRT{plain}}, MaxRetries: -1, DisableStandaloneSSE: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs, st
}

func TestLeakCheckRefusesWholeResult(t *testing.T) {
	backend := &fakeBackend{routes: map[string]any{
		"/nodes": []obj{{"id": "n1", "name": "hk", "status": "online",
			"last_error": "load key: -----BEGIN EC PRIVATE KEY-----\nMHcCAQEE\n-----END EC PRIVATE KEY-----"}},
	}}
	cs, st := connect(t, backend)
	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "list_nodes", Arguments: map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(res)
	if !res.IsError || strings.Contains(string(raw), "MHcCAQEE") || !strings.Contains(string(raw), "私钥") {
		t.Fatalf("leak not refused: %s", raw)
	}
	audits, _ := st.ListAutomationAudits(10)
	if len(audits) != 1 || audits[0].Outcome != "error" || audits[0].Actor != "mcp:unit" {
		t.Fatalf("audits = %+v", audits)
	}
}

func TestGuideResource(t *testing.T) {
	cs, _ := connect(t, &fakeBackend{})
	res, err := cs.ReadResource(context.Background(), &mcp.ReadResourceParams{URI: guideURI})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Contents) != 1 || !strings.Contains(res.Contents[0].Text, "路由规则") {
		t.Fatalf("guide = %+v", res.Contents)
	}
}

func TestRedactConfig(t *testing.T) {
	var cfg any
	_ = json.Unmarshal([]byte(`{
		"inbounds": [{"type": "vless", "users": [{"uuid": "u1"}, {"uuid": "u2"}],
			"tls": {"certificate": ["-----BEGIN CERTIFICATE-----"], "key": ["k"],
				"reality": {"private_key": "pk", "short_id": ["s"]}}},
			{"type": "hysteria2", "obfs": {"type": "salamander", "password": "op"}},
			{"type": "shadowsocks", "method": "2022-blake3-aes-128-gcm", "password": "sp"}],
		"outbounds": [{"type": "direct", "tag": "direct"}]
	}`), &cfg)
	raw := string(mustJSON(redactConfig(cfg)))
	for _, secret := range []string{`"u1"`, `"pk"`, `"k"`, `"s"`, `"op"`, `"sp"`, "BEGIN CERTIFICATE"} {
		if strings.Contains(raw, secret) {
			t.Fatalf("redacted config still contains %s: %s", secret, raw)
		}
	}
	for _, keep := range []string{"已隐藏 2 个用户凭据", "salamander", "2022-blake3-aes-128-gcm", `"direct"`} {
		if !strings.Contains(raw, keep) {
			t.Fatalf("redacted config lost %s: %s", keep, raw)
		}
	}
}

func TestHumanizeTimesAndScrub(t *testing.T) {
	out := humanizeTimes(obj{"last_seen_unix": json.Number("1798884349"), "expire_at_unix": json.Number("0"),
		"nested": []any{obj{"created_at_unix": float64(1)}}}).(obj)
	if _, ok := out["last_seen"].(string); !ok || out["expire_at"] != nil || out["last_seen_unix"] != nil {
		t.Fatalf("humanized = %+v", out)
	}
	if got := scrubURLs(`Get "https://sub.example.net/api?token=abc": timeout`); strings.Contains(got, "token") || !strings.Contains(got, "sub.example.net") {
		t.Fatalf("scrubbed = %q", got)
	}
	if got := externalSourceView(obj{"url": "https://a.example/s?t=1"}); got["url_host"] != "a.example" || got["url"] != nil {
		t.Fatalf("source view = %+v", got)
	}
}

func TestInboundViewHidesSecretParams(t *testing.T) {
	v := inboundView(obj{"id": "i", "protocol": "tuic", "params": obj{
		"port": 1, "uuid": "u", "password": "p", "congestion_control": "bbr", "tls_key_pem": "k"}})
	raw := string(mustJSON(v))
	if strings.Contains(raw, `"u"`) || strings.Contains(raw, `"p"`) || strings.Contains(raw, `"k"`) || !strings.Contains(raw, "bbr") {
		t.Fatalf("inbound view = %s", raw)
	}
	if hidden := v["hidden_params"].([]string); strings.Join(hidden, ",") != "password,tls_key_pem,uuid" {
		t.Fatalf("hidden = %v", hidden)
	}
}

func TestAuditCoalescesReads(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	a := newAuditor(st)
	tok := &store.APIToken{ID: "t", Name: "c"}
	for range 5 {
		a.record(auditEntry{token: tok, tool: "list_nodes", readOnly: true, outcome: "ok"})
	}
	a.record(auditEntry{token: tok, tool: "list_nodes", readOnly: true, outcome: "error", detail: "x"})
	// Expire the window: the next row reports the absorbed calls.
	a.windows["t\x00list_nodes"].start = time.Now().Add(-2 * time.Minute)
	a.record(auditEntry{token: tok, tool: "list_nodes", readOnly: true, outcome: "ok"})
	logs, _ := st.ListAutomationAudits(10)
	if len(logs) != 3 {
		t.Fatalf("rows = %d %+v", len(logs), logs)
	}
	found := false
	for _, l := range logs {
		found = found || strings.Contains(l.Detail, "另有 4 次")
	}
	if !found {
		t.Fatalf("no coalesced count: %+v", logs)
	}
}
