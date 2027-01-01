package store

import "testing"

func attachTestPair(t *testing.T, s *Store) (*Node, *InboundConfig, *InboundConfig) {
	t.Helper()
	node := &Node{Name: "n", Address: "203.0.113.5", GRPCPort: 50051, Token: "t"}
	if err := s.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	a := &InboundConfig{Name: "a", Protocol: "trojan", Enabled: true, Params: map[string]any{"port": 443, "password": "secret-trojan-password"}}
	b := &InboundConfig{Name: "b", Protocol: "trojan", Enabled: true, Params: map[string]any{"port": 8443, "password": "secret-trojan-password"}}
	for _, in := range []*InboundConfig{a, b} {
		if err := s.CreateInbound(in); err != nil {
			t.Fatal(err)
		}
	}
	return node, a, b
}

func TestSetNodeInboundsKeepsExistingBindingSettings(t *testing.T) {
	s := openTestStore(t)
	node, a, b := attachTestPair(t, s)
	if err := s.SetNodeInboundBindings(node.ID, []NodeInboundBinding{{
		InboundID: a.ID, PublicAddress: "edge.example.com", PublicPort: 30443, EgressInterface: "eth1",
	}}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetNodeInbounds(node.ID, []string{a.ID, b.ID}); err != nil {
		t.Fatal(err)
	}
	atts, err := s.ListNodeInboundAttachments(node.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(atts) != 2 {
		t.Fatalf("attachments = %d", len(atts))
	}
	for _, att := range atts {
		switch att.ID {
		case a.ID:
			if att.PublicAddress != "edge.example.com" || att.PublicPort != 30443 || att.EgressInterface != "eth1" {
				t.Fatalf("kept binding lost settings: %+v", att)
			}
		case b.ID:
			if att.PublicAddress != "" || att.PublicPort != 0 {
				t.Fatalf("new binding should start empty: %+v", att)
			}
		}
	}
}

func TestDetachRemovesTLSBinding(t *testing.T) {
	s := openTestStore(t)
	node, a, _ := attachTestPair(t, s)
	if err := s.SetNodeInbounds(node.ID, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutNodeInboundTLSBinding(&NodeInboundTLSBinding{NodeID: node.ID, InboundID: a.ID, Mode: "legacy"}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetNodeInbounds(node.ID, nil); err != nil {
		t.Fatal(err)
	}
	bindings, err := s.ListNodeInboundTLSBindings(node.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(bindings) != 0 {
		t.Fatalf("TLS bindings left after detach: %+v", bindings)
	}
}
