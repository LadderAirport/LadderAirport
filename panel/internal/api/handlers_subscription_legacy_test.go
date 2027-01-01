package api_test

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/ladderairport/panel/internal/store"
)

func loginAdmin(t *testing.T, client *http.Client, url string) {
	t.Helper()
	resp := login(t, client, url, "admin")
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status=%d", resp.StatusCode)
	}
}

// Empty node_inbounds / chain_ids are explicit selections and never mean
// "everything" (only the legacy inbound_ids field had that meaning).
func TestSubscriptionExplicitEmptySelectionsSelectNothing(t *testing.T) {
	ts, client, _ := newTestServer(t, nil, nil)
	loginAdmin(t, client, ts.URL)

	resp, created := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/subscriptions", map[string]any{
		"name":          "explicit-empty",
		"node_inbounds": []any{},
		"chain_ids":     []any{},
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create status=%d body=%v", resp.StatusCode, created)
	}
	if created["include_all_inbounds"] != false || created["include_all_chains"] != false {
		t.Fatalf("create: include_all_inbounds=%v include_all_chains=%v", created["include_all_inbounds"], created["include_all_chains"])
	}
	if created["include_standalone"] != true {
		t.Fatalf("create default include_standalone=%v, want true", created["include_standalone"])
	}
	id := created["id"].(string)

	// Select everything explicitly, then clear with empty lists.
	resp, updated := doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/subscriptions/"+id, map[string]any{
		"include_all_inbounds": true, "include_all_chains": true,
	})
	if resp.StatusCode != http.StatusOK || updated["include_all_chains"] != true {
		t.Fatalf("select all: status=%d body=%v", resp.StatusCode, updated)
	}
	resp, updated = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/subscriptions/"+id, map[string]any{
		"node_inbounds": []any{}, "chain_ids": []any{},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("clear status=%d body=%v", resp.StatusCode, updated)
	}
	if updated["include_all_inbounds"] != false || updated["include_all_chains"] != false {
		t.Fatalf("clear: include_all_inbounds=%v include_all_chains=%v", updated["include_all_inbounds"], updated["include_all_chains"])
	}

	// Legacy: an empty inbound_ids still means all inbounds.
	resp, updated = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/subscriptions/"+id, map[string]any{
		"inbound_ids": []any{},
	})
	if resp.StatusCode != http.StatusOK || updated["include_all_inbounds"] != true {
		t.Fatalf("legacy empty inbound_ids: status=%d body=%v", resp.StatusCode, updated)
	}
}

func TestSubscriptionLegacyInboundIDsReplaceNodeInbounds(t *testing.T) {
	ts, client, _ := newTestServer(t, nil, nil)
	loginAdmin(t, client, ts.URL)

	resp, created := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/subscriptions", map[string]any{
		"name":                 "legacy-switch",
		"include_all_inbounds": false,
		"node_inbounds":        []any{map[string]any{"node_id": "n1", "inbound_id": "i1"}},
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create status=%d body=%v", resp.StatusCode, created)
	}
	id := created["id"].(string)
	resp, updated := doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/subscriptions/"+id, map[string]any{
		"inbound_ids": []any{"i2"},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("update status=%d body=%v", resp.StatusCode, updated)
	}
	ids, _ := updated["inbound_ids"].([]any)
	pairs, _ := updated["node_inbounds"].([]any)
	if len(ids) != 1 || ids[0] != "i2" || len(pairs) != 0 || updated["include_all_inbounds"] != false {
		t.Fatalf("legacy update ignored: %v", updated)
	}

	// Blank-only legacy IDs are rejected instead of collapsing to "all".
	resp, body := doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/subscriptions/"+id, map[string]any{
		"inbound_ids": []any{"  "},
	})
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("blank inbound_ids status=%d body=%v", resp.StatusCode, body)
	}
}

func TestCreateSubscriptionKeepsRoutePlan(t *testing.T) {
	ts, client, st := newTestServer(t, nil, nil)
	loginAdmin(t, client, ts.URL)

	plan := &store.RoutePlan{Name: "p", Scope: "subscription", Enabled: true}
	if err := st.CreateRoutePlan(plan); err != nil {
		t.Fatal(err)
	}
	resp, created := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/subscriptions", map[string]any{
		"name": "with-plan", "route_plan_id": plan.ID,
	})
	if resp.StatusCode != http.StatusCreated || created["route_plan_id"] != plan.ID {
		t.Fatalf("create status=%d route_plan_id=%v", resp.StatusCode, created["route_plan_id"])
	}
	resp, body := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/subscriptions", map[string]any{
		"name": "bad-plan", "route_plan_id": "missing",
	})
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing plan status=%d body=%v", resp.StatusCode, body)
	}
}

// A per-binding public address pairs with its own port; use_domain=false must
// not swap it for the node control address.
func TestSubscriptionKeepsBindingPublicAddress(t *testing.T) {
	ts, client, st := newTestServer(t, nil, nil)
	loginAdmin(t, client, ts.URL)

	node := &store.Node{Name: "nat", Address: "198.51.100.7", GRPCPort: 50051, Token: "t", Status: "online"}
	if err := st.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	in := &store.InboundConfig{Name: "tr", Protocol: "trojan", Enabled: true,
		Params: map[string]any{"port": 443, "password": "secret-trojan-password"}}
	if err := st.CreateInbound(in); err != nil {
		t.Fatal(err)
	}
	if err := st.SetNodeInboundBindings(node.ID, []store.NodeInboundBinding{{
		InboundID: in.ID, PublicAddress: "edge.example.com", PublicPort: 30443,
	}}); err != nil {
		t.Fatal(err)
	}
	resp, created := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/subscriptions", map[string]any{
		"name": "nat-sub", "include_all_inbounds": true,
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create status=%d body=%v", resp.StatusCode, created)
	}
	preview, err := client.Get(ts.URL + "/api/v1/subscriptions/" + created["id"].(string) + "/preview?flag=clash&use_domain=false")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = preview.Body.Close() }()
	raw, _ := io.ReadAll(preview.Body)
	text := string(raw)
	if preview.StatusCode != http.StatusOK {
		t.Fatalf("preview status=%d body=%s", preview.StatusCode, text)
	}
	if !strings.Contains(text, "edge.example.com") || strings.Contains(text, "198.51.100.7") {
		t.Fatalf("binding public address not preserved:\n%s", text)
	}
}
