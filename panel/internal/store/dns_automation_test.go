package store

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func createDNSFixture(t *testing.T, s *Store) (*Node, *InboundConfig, *DNSAccount, *ManagedDomain, *ACMEAccount) {
	t.Helper()
	node := &Node{
		Name:     "dns-node",
		Address:  "192.0.2.10",
		GRPCPort: 50051,
		Status:   "unknown",
	}
	if err := s.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	inbound := &InboundConfig{
		Name:     "tls-inbound",
		Protocol: "trojan",
		Params:   map[string]any{"port": 443},
		Enabled:  true,
	}
	if err := s.CreateInbound(inbound); err != nil {
		t.Fatal(err)
	}
	if err := s.SetNodeInbounds(node.ID, []string{inbound.ID}); err != nil {
		t.Fatal(err)
	}
	account := &DNSAccount{
		Name:                  "cloudflare-primary",
		Provider:              "cloudflare",
		Zone:                  "example.com",
		CredentialsCiphertext: "v1.encrypted.value",
		Settings:              map[string]any{"zone_id": "zone"},
		Enabled:               true,
	}
	if err := s.CreateDNSAccount(account); err != nil {
		t.Fatal(err)
	}
	domain := &ManagedDomain{
		NodeID:        node.ID,
		DNSAccountID:  account.ID,
		Zone:          "example.com",
		FQDN:          "edge.example.com",
		RecordMode:    "dual",
		AddressSource: "agent_public",
		TTL:           300,
		Enabled:       true,
		ObservedIPv4:  []string{},
		ObservedIPv6:  []string{},
	}
	if err := s.CreateManagedDomain(domain); err != nil {
		t.Fatal(err)
	}
	acme := &ACMEAccount{
		Name:                 "letsencrypt-staging",
		DirectoryURL:         "https://acme-staging-v02.api.letsencrypt.org/directory",
		Email:                "ops@example.com",
		AccountKeyCiphertext: "v1.account.key",
		Status:               "active",
	}
	if err := s.CreateACMEAccount(acme); err != nil {
		t.Fatal(err)
	}
	return node, inbound, account, domain, acme
}

func TestDNSAndCertificateStoreRoundTrip(t *testing.T) {
	s := openTestStore(t)
	node, inbound, account, domain, acme := createDNSFixture(t, s)

	gotAccount, err := s.GetDNSAccount(account.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !gotAccount.HasCredentials || gotAccount.Settings["zone_id"] != "zone" {
		t.Fatalf("unexpected DNS account: %+v", gotAccount)
	}

	domain.DesiredIPv4 = "192.0.2.10"
	domain.ObservedIPv4 = []string{"192.0.2.10"}
	domain.State = "ready"
	if err := s.UpdateManagedDomain(domain); err != nil {
		t.Fatal(err)
	}
	gotDomain, err := s.GetManagedDomain(domain.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotDomain.State != "ready" || len(gotDomain.ObservedIPv4) != 1 {
		t.Fatalf("unexpected managed domain: %+v", gotDomain)
	}

	certificate := &ProtocolCertificate{
		NodeID:          node.ID,
		ManagedDomainID: domain.ID,
		ACMEAccountID:   acme.ID,
		Domains:         []string{domain.FQDN},
		Status:          "active",
		AgentKeyID:      "key-generation-1",
		ActiveCertPath:  "/var/lib/ladder-airport/protocol-certs/cert/gen/fullchain.pem",
		ActiveKeyPath:   "/var/lib/ladder-airport/protocol-certs/cert/gen/privkey.pem",
		Revision:        1,
	}
	if err := s.CreateProtocolCertificate(certificate); err != nil {
		t.Fatal(err)
	}
	if err := s.PutNodeInboundTLSBinding(&NodeInboundTLSBinding{
		NodeID:          node.ID,
		InboundID:       inbound.ID,
		Mode:            "managed",
		ManagedDomainID: domain.ID,
		CertificateID:   certificate.ID,
	}); err != nil {
		t.Fatal(err)
	}
	binding, err := s.GetNodeInboundTLSBinding(node.ID, inbound.ID)
	if err != nil {
		t.Fatal(err)
	}
	if binding.Mode != "managed" || binding.CertificateID != certificate.ID {
		t.Fatalf("unexpected binding: %+v", binding)
	}
}

func TestDNSAccountDeleteIsRestrictedWhileReferenced(t *testing.T) {
	s := openTestStore(t)
	_, _, account, _, _ := createDNSFixture(t, s)
	err := s.DeleteDNSAccount(account.ID)
	if err == nil || !strings.Contains(err.Error(), "解除关联域名") {
		t.Fatalf("DeleteDNSAccount error = %v", err)
	}
}

func TestDNSAccountZoneCannotChangeWhileDomainUsesIt(t *testing.T) {
	s := openTestStore(t)
	_, _, account, _, _ := createDNSFixture(t, s)
	account.Zone = "example.net"
	err := s.UpdateDNSAccount(account)
	if err == nil || !strings.Contains(err.Error(), "独立账号") {
		t.Fatalf("UpdateDNSAccount error = %v", err)
	}
}

func TestDNSAccountZoneMigratesFromV0100Settings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v0100.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	account := &DNSAccount{
		Name: "legacy", Provider: "cloudflare", Zone: "placeholder.invalid",
		CredentialsCiphertext: "encrypted", Settings: map[string]any{}, Enabled: true,
	}
	if err := s.CreateDNSAccount(account); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(
		`UPDATE dns_accounts SET zone = '', settings_json = '{"test_zone":"Example.COM."}' WHERE id = ?`,
		account.ID,
	); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	got, err := s.GetDNSAccount(account.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Zone != "example.com" {
		t.Fatalf("migrated zone = %q", got.Zone)
	}
}

func TestRemovedCallbackAccountsAreDisabledWithoutDeletingState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "callback.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	node := &Node{Name: "edge", Address: "192.0.2.10", GRPCPort: 50051}
	if err := s.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	account := &DNSAccount{
		Name: "legacy-callback", Provider: "callback", Zone: "example.com",
		CredentialsCiphertext: "encrypted", Settings: map[string]any{}, Enabled: true,
	}
	if err := s.CreateDNSAccount(account); err != nil {
		t.Fatal(err)
	}
	domain := &ManagedDomain{
		NodeID: node.ID, DNSAccountID: account.ID, Zone: account.Zone,
		FQDN: "edge.example.com", RecordMode: "a", AddressSource: "manual",
		ManualIPv4: "192.0.2.10", TTL: 300, Enabled: true,
	}
	if err := s.CreateManagedDomain(domain); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	gotAccount, err := s.GetDNSAccount(account.ID)
	if err != nil {
		t.Fatal(err)
	}
	gotDomain, err := s.GetManagedDomain(domain.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotAccount.Enabled || !strings.Contains(gotAccount.LastTestError, "停止支持") ||
		gotDomain.Enabled || gotDomain.State != "disabled" ||
		!strings.Contains(gotDomain.LastError, "停止支持") {
		t.Fatalf("account=%+v domain=%+v", gotAccount, gotDomain)
	}
}

func TestManagedDomainDeleteIsRestrictedWhileCertificateExists(t *testing.T) {
	s := openTestStore(t)
	node, _, _, domain, acme := createDNSFixture(t, s)
	certificate := &ProtocolCertificate{
		NodeID: node.ID, ManagedDomainID: domain.ID, ACMEAccountID: acme.ID,
		Domains: []string{domain.FQDN}, Status: "pending",
	}
	if err := s.CreateProtocolCertificate(certificate); err != nil {
		t.Fatal(err)
	}
	err := s.DeleteManagedDomain(domain.ID)
	if err == nil || !strings.Contains(err.Error(), "解除") {
		t.Fatalf("DeleteManagedDomain error = %v", err)
	}
}

func TestAutomationJobLeaseAndIdempotentEnqueue(t *testing.T) {
	s := openTestStore(t)
	first, err := s.EnqueueAutomationJob(&AutomationJob{
		Type:       "dns.reconcile",
		TargetType: "managed_domain",
		TargetID:   "domain-1",
		Payload:    map[string]any{"force": true},
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.EnqueueAutomationJob(&AutomationJob{
		Type:       "dns.reconcile",
		TargetType: "managed_domain",
		TargetID:   "domain-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID {
		t.Fatalf("duplicate active job created: %s != %s", second.ID, first.ID)
	}
	now := time.Now()
	jobs, err := s.ClaimAutomationJobs("worker-a", now, time.Minute, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) != 1 || jobs[0].State != "running" || jobs[0].Attempt != 1 {
		t.Fatalf("unexpected claimed jobs: %+v", jobs)
	}
	if err := s.FinishAutomationJob(first.ID, "worker-b", "success", "", 0); err == nil {
		t.Fatal("wrong lease owner completed job")
	}
	if err := s.FinishAutomationJob(first.ID, "worker-a", "success", "", 0); err != nil {
		t.Fatal(err)
	}
	third, err := s.EnqueueAutomationJob(&AutomationJob{
		Type:       "dns.reconcile",
		TargetType: "managed_domain",
		TargetID:   "domain-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if third.ID == first.ID {
		t.Fatal("completed job was incorrectly reused")
	}
}

func TestForceEnqueueAutomationJobReplacesWaitingRetry(t *testing.T) {
	s := openTestStore(t)
	first, err := s.EnqueueAutomationJob(&AutomationJob{
		Type: "certificate.issue", TargetType: "protocol_certificate", TargetID: "cert-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	claimed, err := s.ClaimAutomationJobs("worker-a", now, time.Minute, 10)
	if err != nil || len(claimed) != 1 {
		t.Fatalf("claimed=%+v err=%v", claimed, err)
	}
	if err := s.FinishAutomationJob(
		first.ID, "worker-a", "retry_wait", "旧版 DNS-01 失败",
		now.Add(6*time.Hour).Unix(),
	); err != nil {
		t.Fatal(err)
	}

	retry, err := s.ForceEnqueueAutomationJob(&AutomationJob{
		Type: "certificate.issue", TargetType: "protocol_certificate", TargetID: "cert-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if retry.ID == first.ID || retry.State != "pending" ||
		retry.NextRunUnix > time.Now().Unix() {
		t.Fatalf("retry=%+v", retry)
	}
	old, err := s.GetAutomationJob(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if old.State != "failed" || old.LastError != "旧版 DNS-01 失败" {
		t.Fatalf("old=%+v", old)
	}
	again, err := s.ForceEnqueueAutomationJob(&AutomationJob{
		Type: "certificate.issue", TargetType: "protocol_certificate", TargetID: "cert-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != retry.ID {
		t.Fatalf("pending retry was duplicated: %s != %s", again.ID, retry.ID)
	}
	jobs, err := s.ListAutomationJobs(10)
	if err != nil || len(jobs) != 2 || jobs[0].ID != retry.ID {
		t.Fatalf("jobs=%+v err=%v", jobs, err)
	}
}

func TestAutomationJobExpiredRunningLeaseIsRecovered(t *testing.T) {
	s := openTestStore(t)
	job, err := s.EnqueueAutomationJob(&AutomationJob{
		Type: "dns.reconcile", TargetType: "managed_domain", TargetID: "domain-expired",
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	first, err := s.ClaimAutomationJobs("dead-worker", now, time.Minute, 10)
	if err != nil || len(first) != 1 {
		t.Fatalf("first claim=%+v err=%v", first, err)
	}
	recovered, err := s.ClaimAutomationJobs("new-worker", now.Add(2*time.Minute), time.Minute, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(recovered) != 1 || recovered[0].ID != job.ID ||
		recovered[0].LeaseOwner != "new-worker" || recovered[0].Attempt != 2 {
		t.Fatalf("recovered=%+v", recovered)
	}
}

func TestDeleteNodeCancelsDNSAndCertificateJobs(t *testing.T) {
	s := openTestStore(t)
	node, _, _, domain, acme := createDNSFixture(t, s)
	certificate := &ProtocolCertificate{
		NodeID: node.ID, ManagedDomainID: domain.ID, ACMEAccountID: acme.ID,
		Domains: []string{domain.FQDN}, Status: "pending",
	}
	if err := s.CreateProtocolCertificate(certificate); err != nil {
		t.Fatal(err)
	}
	for _, job := range []*AutomationJob{
		{Type: "dns.reconcile", TargetType: "managed_domain", TargetID: domain.ID},
		{Type: "certificate.issue", TargetType: "protocol_certificate", TargetID: certificate.ID},
	} {
		if _, err := s.EnqueueAutomationJob(job); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.DeleteNode(node.ID); err != nil {
		t.Fatal(err)
	}
	jobs, err := s.ListAutomationJobs(10)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) != 0 {
		t.Fatalf("orphan jobs remain: %+v", jobs)
	}
}

func TestMultiZoneV0100DNSAccountIsSplitPerZone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "multizone.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	node := &Node{Name: "edge", Address: "192.0.2.10", GRPCPort: 50051}
	if err := s.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	account := &DNSAccount{
		Name: "legacy", Provider: "cloudflare", Zone: "example.com",
		CredentialsCiphertext: "encrypted", Settings: map[string]any{"k": "v"}, Enabled: true,
	}
	if err := s.CreateDNSAccount(account); err != nil {
		t.Fatal(err)
	}
	// A name collision forces the split account to pick a unique name.
	if err := s.CreateDNSAccount(&DNSAccount{
		Name: "legacy (example.net)", Provider: "cloudflare", Zone: "other.org", Enabled: true,
		Settings: map[string]any{},
	}); err != nil {
		t.Fatal(err)
	}
	mk := func(fqdn string) *ManagedDomain {
		d := &ManagedDomain{
			NodeID: node.ID, DNSAccountID: account.ID, Zone: "example.com",
			FQDN: fqdn, RecordMode: "a", AddressSource: "manual",
			ManualIPv4: "192.0.2.10", TTL: 300, Enabled: true,
		}
		if err := s.CreateManagedDomain(d); err != nil {
			t.Fatal(err)
		}
		return d
	}
	a, b, c := mk("a.example.com"), mk("b.example.com"), mk("c.example.net")
	// Recreate the v0.10.0 state: no account zone, domains in two zones.
	if _, err := s.db.Exec(`UPDATE dns_accounts SET zone = '' WHERE id = ?`, account.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE managed_domains SET zone = 'example.net' WHERE id = ?`, c.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // second open must be a no-op
		s, err = Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			if err := s.Close(); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Cleanup(func() { _ = s.Close() })
	original, err := s.GetDNSAccount(account.ID)
	if err != nil {
		t.Fatal(err)
	}
	if original.Zone != "example.com" || original.CredentialsCiphertext != "encrypted" || !original.Enabled {
		t.Fatalf("original account = %+v", original)
	}
	for _, d := range []*ManagedDomain{a, b} {
		got, _ := s.GetManagedDomain(d.ID)
		if got.DNSAccountID != account.ID {
			t.Fatalf("domain %s moved: %+v", d.FQDN, got)
		}
		got.Enabled = false
		if err := s.UpdateManagedDomain(got); err != nil {
			t.Fatalf("UpdateManagedDomain(%s) = %v", d.FQDN, err)
		}
	}
	moved, _ := s.GetManagedDomain(c.ID)
	split, err := s.GetDNSAccount(moved.DNSAccountID)
	if err != nil || moved.DNSAccountID == account.ID {
		t.Fatalf("c.example.net not moved: %+v %v", moved, err)
	}
	if split.Zone != "example.net" || split.Enabled || split.CredentialsCiphertext != "" ||
		split.Provider != "cloudflare" || split.Settings["k"] != "v" ||
		split.Name != "legacy (example.net) #2" || !strings.Contains(split.LastTestError, "重新填写凭据") {
		t.Fatalf("split account = %+v", split)
	}
	if err := s.UpdateManagedDomain(moved); err != nil {
		t.Fatalf("UpdateManagedDomain(moved) = %v", err)
	}
	accounts, _ := s.ListDNSAccounts()
	if len(accounts) != 3 {
		t.Fatalf("accounts = %d, want 3 (split must run once)", len(accounts))
	}
}

func TestCallbackMigrationKeepsDeletingState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "callback-deleting.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	node := &Node{Name: "edge", Address: "192.0.2.10", GRPCPort: 50051}
	if err := s.CreateNode(node); err != nil {
		t.Fatal(err)
	}
	account := &DNSAccount{
		Name: "legacy-callback", Provider: "callback", Zone: "example.com",
		CredentialsCiphertext: "encrypted", Settings: map[string]any{}, Enabled: true,
	}
	if err := s.CreateDNSAccount(account); err != nil {
		t.Fatal(err)
	}
	domain := &ManagedDomain{
		NodeID: node.ID, DNSAccountID: account.ID, Zone: account.Zone,
		FQDN: "edge.example.com", RecordMode: "a", AddressSource: "manual",
		ManualIPv4: "192.0.2.10", TTL: 300, Enabled: false, State: "deleting",
		CreatedAByPanel: true,
	}
	if err := s.CreateManagedDomain(domain); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	got, err := s.GetManagedDomain(domain.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != "deleting" {
		t.Fatalf("state = %q, want deleting", got.State)
	}
}

func TestScheduleManagedDomainRetrySkipsZoneValidation(t *testing.T) {
	s := openTestStore(t)
	_, _, account, domain, _ := createDNSFixture(t, s)
	if _, err := s.db.Exec(`UPDATE dns_accounts SET zone = '' WHERE id = ?`, account.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateManagedDomain(domain); err == nil {
		t.Fatal("expected zone validation failure")
	}
	if err := s.ScheduleManagedDomainRetry(domain.ID, "retry_wait", 3, 12345, "失败"); err != nil {
		t.Fatal(err)
	}
	got, _ := s.GetManagedDomain(domain.ID)
	if got.State != "retry_wait" || got.RetryCount != 3 || got.NextReconcileUnix != 12345 || got.LastError != "失败" {
		t.Fatalf("domain = %+v", got)
	}
	if err := s.ScheduleManagedDomainRetry("missing", "retry_wait", 1, 1, ""); !errors.Is(err, ErrManagedDomainNotFound) {
		t.Fatalf("missing err = %v", err)
	}
}
