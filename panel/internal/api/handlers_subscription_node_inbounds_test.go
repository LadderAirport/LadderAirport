package api_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/ladderairport/panel/internal/store"
)

func TestSubscriptionNodeInboundsPartitionsByProtocolAndMachine(t *testing.T) {
	ts, client, st := newTestServer(t, nil, nil)
	resp := login(t, client, ts.URL, "admin")
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status=%d", resp.StatusCode)
	}

	hk := &store.Node{Name: "hk", Address: "203.0.113.10", GRPCPort: 50051, Token: "t1", Status: "online"}
	jp := &store.Node{Name: "jp", Address: "203.0.113.20", GRPCPort: 50051, Token: "t2", Status: "online"}
	for _, n := range []*store.Node{hk, jp} {
		if err := st.CreateNode(n); err != nil {
			t.Fatalf("CreateNode %s: %v", n.Name, err)
		}
	}

	vless := &store.InboundConfig{
		Name:     "vless",
		Protocol: "vless",
		Enabled:  true,
		Params: map[string]any{
			"port": 443,
			"uuid": "11111111-1111-4111-8111-111111111111",
		},
	}
	trojan := &store.InboundConfig{
		Name:     "trojan",
		Protocol: "trojan",
		Enabled:  true,
		Params: map[string]any{
			"port":     8443,
			"password": "secret-trojan-password",
		},
	}
	for _, ib := range []*store.InboundConfig{vless, trojan} {
		if err := st.CreateInbound(ib); err != nil {
			t.Fatalf("CreateInbound %s: %v", ib.Name, err)
		}
	}

	if err := st.SetNodeInbounds(hk.ID, []string{vless.ID, trojan.ID}); err != nil {
		t.Fatalf("SetNodeInbounds hk: %v", err)
	}
	if err := st.SetNodeInbounds(jp.ID, []string{vless.ID, trojan.ID}); err != nil {
		t.Fatalf("SetNodeInbounds jp: %v", err)
	}

	// Verify GET /api/v1/node-inbounds lists all 4 (node, inbound) pairs.
	optResp, err := client.Get(ts.URL + "/api/v1/node-inbounds")
	if err != nil {
		t.Fatalf("GET /node-inbounds: %v", err)
	}
	defer func() { _ = optResp.Body.Close() }()
	if optResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /node-inbounds status=%d", optResp.StatusCode)
	}
	var opts []map[string]any
	if err := json.NewDecoder(optResp.Body).Decode(&opts); err != nil {
		t.Fatalf("decode /node-inbounds: %v", err)
	}
	if len(opts) != 4 {
		t.Fatalf("expected 4 node-inbound options, got %d", len(opts))
	}

	// Create subscription selecting ONLY hk+vless and jp+trojan.
	createResp, created := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/subscriptions", map[string]any{
		"name":                 "scoped-sub",
		"include_standalone":   true,
		"include_all_inbounds": false,
		"include_all_chains":   false,
		"node_inbounds": []map[string]string{
			{"node_id": hk.ID, "inbound_id": vless.ID},
			{"node_id": jp.ID, "inbound_id": trojan.ID},
		},
	})
	if createResp.StatusCode != http.StatusCreated {
		t.Fatalf("create subscription status=%d body=%v", createResp.StatusCode, created)
	}
	token, _ := created["token"].(string)
	if token == "" {
		t.Fatalf("missing subscription token: %v", created)
	}

	subResp, err := http.Get(ts.URL + "/sub/" + token + "?format=singbox")
	if err != nil {
		t.Fatalf("GET /sub: %v", err)
	}
	defer func() { _ = subResp.Body.Close() }()
	if subResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /sub status=%d", subResp.StatusCode)
	}
	var doc struct {
		Outbounds []struct {
			Tag  string `json:"tag"`
			Type string `json:"type"`
		} `json:"outbounds"`
	}
	if err := json.NewDecoder(subResp.Body).Decode(&doc); err != nil {
		t.Fatalf("decode singbox sub: %v", err)
	}

	tags := map[string]bool{}
	for _, ob := range doc.Outbounds {
		if ob.Type == "vless" || ob.Type == "trojan" {
			tags[ob.Tag] = true
		}
	}
	if !tags["hk-vless"] || !tags["jp-trojan"] {
		t.Fatalf("missing expected proxy tags, got %v", tags)
	}
	if tags["jp-vless"] || tags["hk-trojan"] || len(tags) != 2 {
		t.Fatalf("unexpected leaked proxies (should partition by protocol+machine), got %v", tags)
	}

	// Verify updating node_inbounds changes rendered proxies.
	subID, _ := created["id"].(string)
	updResp, updBody := doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/subscriptions/"+subID, map[string]any{
		"include_all_inbounds": false,
		"node_inbounds": []map[string]string{
			{"node_id": jp.ID, "inbound_id": vless.ID},
		},
	})
	if updResp.StatusCode != http.StatusOK {
		t.Fatalf("update subscription status=%d body=%v", updResp.StatusCode, updBody)
	}

	subResp2, err := http.Get(ts.URL + "/sub/" + token + "?format=v2ray")
	if err != nil {
		t.Fatalf("GET /sub v2ray: %v", err)
	}
	defer func() { _ = subResp2.Body.Close() }()
	if subResp2.StatusCode != http.StatusOK {
		t.Fatalf("GET /sub v2ray status=%d", subResp2.StatusCode)
	}
	// Quick sanity check on updated subscription JSON field.
	rawNodeInbounds, _ := json.Marshal(updBody["node_inbounds"])
	if !strings.Contains(string(rawNodeInbounds), jp.ID) || strings.Contains(string(rawNodeInbounds), hk.ID) {
		t.Fatalf("updated node_inbounds mismatch: %s", string(rawNodeInbounds))
	}
}
