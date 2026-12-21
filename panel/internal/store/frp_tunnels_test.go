package store

import "testing"

func TestFRPClientsAndTunnelsCRUD(t *testing.T) {
	st, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open error: %v", err)
	}
	defer st.Close()

	node := &Node{Name: "frp-node", Address: "127.0.0.1", GRPCPort: 50051}
	if err := st.CreateNode(node); err != nil {
		t.Fatalf("CreateNode error: %v", err)
	}

	client, err := st.CreateFRPClient(&FRPClient{
		Name:            "home-nas",
		Note:            "test",
		TokenCiphertext: "enc-tok",
		TokenHash:       "hash-tok",
		Enabled:         true,
	})
	if err != nil {
		t.Fatalf("CreateFRPClient error: %v", err)
	}

	tun, err := st.CreateFRPTunnel(&FRPTunnel{
		NodeID:     node.ID,
		ClientID:   client.ID,
		Name:       "ssh-nas",
		Type:       "tcp",
		LocalIP:    "127.0.0.1",
		LocalPort:  22,
		RemotePort: 20022,
		Enabled:    true,
	})
	if err != nil {
		t.Fatalf("CreateFRPTunnel error: %v", err)
	}

	enabled, err := st.ListEnabledFRPTunnelsByClient(client.ID)
	if err != nil || len(enabled) != 1 || enabled[0].ID != tun.ID {
		t.Fatalf("ListEnabledFRPTunnelsByClient = %+v, %v", enabled, err)
	}

	if _, err := st.SetFRPTunnelEnabled(tun.ID, false); err != nil {
		t.Fatalf("SetFRPTunnelEnabled error: %v", err)
	}
	enabled, err = st.ListEnabledFRPTunnelsByClient(client.ID)
	if err != nil || len(enabled) != 0 {
		t.Fatalf("expected 0 enabled tunnels, got %d (%v)", len(enabled), err)
	}
}
