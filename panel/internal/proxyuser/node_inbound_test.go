package proxyuser

import (
	"testing"

	"github.com/ladderairport/panel/internal/store"
)

func TestBuildPlanScopesByNodeAndInbound(t *testing.T) {
	alice := testUser(t, "alice")
	bob := testUser(t, "bob")
	carol := testUser(t, "carol")

	chains := []store.ProxyChain{
		{
			ID:      "chain1",
			Name:    "hk-to-jp",
			Enabled: true,
			Hops: []store.ProxyChainHop{
				{NodeID: "node-hk", InboundID: "vless-1"},
				{NodeID: "node-jp", InboundID: "hy2-1"},
			},
		},
	}

	subs := []store.Subscription{
		// Alice only gets vless-1 on node-hk (NOT on node-jp).
		{
			UserID:            "alice",
			Enabled:           true,
			IncludeStandalone: true,
			NodeInbounds: []store.SubscriptionNodeInbound{
				{NodeID: "node-hk", InboundID: "vless-1"},
			},
		},
		// Bob uses legacy inbound-only selection on vless-1 (admitted on all nodes).
		{
			UserID:            "bob",
			Enabled:           true,
			IncludeStandalone: true,
			InboundIDs:        []string{"vless-1"},
		},
		// Carol only has chain1 (node-hk:vless-1 + node-jp:hy2-1).
		{
			UserID:            "carol",
			Enabled:           true,
			IncludeStandalone: false,
			ChainIDs:          []string{"chain1"},
		},
	}

	plan, err := BuildPlan([]store.ProxyUser{alice, bob, carol}, subs, chains)
	if err != nil {
		t.Fatalf("BuildPlan: %v", err)
	}

	gotNames := func(nodeID, inboundID string) []string {
		ids := plan.UsersForNodeInbound(nodeID, inboundID)
		names := make([]string, len(ids))
		for i, id := range ids {
			names[i] = id.Name
		}
		return names
	}

	// node-hk + vless-1: alice (NodeInbounds), bob (legacy InboundIDs), carol (chain hop)
	if got := gotNames("node-hk", "vless-1"); len(got) != 3 || got[0] != "alice" || got[1] != "bob" || got[2] != "carol" {
		t.Fatalf("node-hk/vless-1 = %v, want [alice bob carol]", got)
	}
	// node-jp + vless-1: ONLY bob (legacy InboundIDs); alice and carol must NOT leak to node-jp!
	if got := gotNames("node-jp", "vless-1"); len(got) != 1 || got[0] != "bob" {
		t.Fatalf("node-jp/vless-1 = %v, want [bob]", got)
	}
	// node-jp + hy2-1: ONLY carol (chain hop)
	if got := gotNames("node-jp", "hy2-1"); len(got) != 1 || got[0] != "carol" {
		t.Fatalf("node-jp/hy2-1 = %v, want [carol]", got)
	}
	// node-hk + hy2-1: nobody
	if got := gotNames("node-hk", "hy2-1"); len(got) != 0 {
		t.Fatalf("node-hk/hy2-1 = %v, want []", got)
	}
}
