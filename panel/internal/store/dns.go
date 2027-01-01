package store

import (
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// ErrManagedDomainNotFound is wrapped by managed-domain lookups so background
// jobs can tell a deleted target from a transient failure.
var ErrManagedDomainNotFound = errors.New("托管域名不存在")

const dnsAccountCols = `id, name, provider, zone, credentials_ciphertext, settings_json,
	enabled, last_test_unix, last_test_error, created_at_unix, updated_at_unix`

func scanDNSAccount(row interface{ Scan(...any) error }) (*DNSAccount, error) {
	var account DNSAccount
	var settingsJSON string
	var enabled int
	if err := row.Scan(
		&account.ID, &account.Name, &account.Provider, &account.Zone,
		&account.CredentialsCiphertext, &settingsJSON, &enabled,
		&account.LastTestUnix, &account.LastTestError,
		&account.CreatedAtUnix, &account.UpdatedAtUnix,
	); err != nil {
		return nil, err
	}
	account.Enabled = enabled != 0
	account.HasCredentials = account.CredentialsCiphertext != ""
	account.Settings = map[string]any{}
	if err := unmarshalJSON(settingsJSON, &account.Settings); err != nil {
		return nil, fmt.Errorf("解析 DNS 账号设置失败：%w", err)
	}
	return &account, nil
}

func (s *Store) CreateDNSAccount(account *DNSAccount) error {
	if account == nil || account.Name == "" || account.Provider == "" || account.Zone == "" {
		return fmt.Errorf("必须提供 DNS 账号名称、供应商和区域")
	}
	settingsJSON, err := marshalJSON(account.Settings)
	if err != nil {
		return fmt.Errorf("编码 DNS 账号设置失败：%w", err)
	}
	if account.ID == "" {
		account.ID = newID()
	}
	now := nowUnix()
	account.CreatedAtUnix = now
	account.UpdatedAtUnix = now
	_, err = s.db.Exec(`
		INSERT INTO dns_accounts (
			id, name, provider, zone, credentials_ciphertext, settings_json, enabled,
			last_test_unix, last_test_error, created_at_unix, updated_at_unix
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		account.ID, account.Name, account.Provider, account.Zone, account.CredentialsCiphertext,
		settingsJSON, boolToInt(account.Enabled), account.LastTestUnix,
		account.LastTestError, now, now,
	)
	if err != nil {
		return fmt.Errorf("创建 DNS 账号失败：%w", err)
	}
	account.HasCredentials = account.CredentialsCiphertext != ""
	return nil
}

func (s *Store) UpdateDNSAccount(account *DNSAccount) error {
	if account == nil || account.ID == "" || account.Name == "" ||
		account.Provider == "" || account.Zone == "" {
		return fmt.Errorf("必须提供完整的 DNS 账号")
	}
	var incompatibleDomains int
	if err := s.db.QueryRow(`
		SELECT COUNT(*) FROM managed_domains
		WHERE dns_account_id = ? AND zone <> ?`,
		account.ID, account.Zone,
	).Scan(&incompatibleDomains); err != nil {
		return fmt.Errorf("检查 DNS 账号区域引用失败：%w", err)
	}
	if incompatibleDomains > 0 {
		return fmt.Errorf("DNS 账号已关联其他区域的托管域名；请为新区域创建独立账号")
	}
	settingsJSON, err := marshalJSON(account.Settings)
	if err != nil {
		return fmt.Errorf("编码 DNS 账号设置失败：%w", err)
	}
	account.UpdatedAtUnix = nowUnix()
	res, err := s.db.Exec(`
		UPDATE dns_accounts SET name = ?, provider = ?, zone = ?, credentials_ciphertext = ?,
			settings_json = ?, enabled = ?, last_test_unix = ?,
			last_test_error = ?, updated_at_unix = ?
		WHERE id = ?`,
		account.Name, account.Provider, account.Zone, account.CredentialsCiphertext, settingsJSON,
		boolToInt(account.Enabled), account.LastTestUnix, account.LastTestError,
		account.UpdatedAtUnix, account.ID,
	)
	if err != nil {
		return fmt.Errorf("更新 DNS 账号失败：%w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("DNS 账号不存在：%s", account.ID)
	}
	account.HasCredentials = account.CredentialsCiphertext != ""
	return nil
}

func (s *Store) GetDNSAccount(id string) (*DNSAccount, error) {
	account, err := scanDNSAccount(s.db.QueryRow(
		`SELECT `+dnsAccountCols+` FROM dns_accounts WHERE id = ?`, id,
	))
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("DNS 账号不存在：%s", id)
	}
	if err != nil {
		return nil, fmt.Errorf("读取 DNS 账号失败：%w", err)
	}
	return account, nil
}

func (s *Store) ListDNSAccounts() ([]DNSAccount, error) {
	rows, err := s.db.Query(`SELECT ` + dnsAccountCols + ` FROM dns_accounts ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("查询 DNS 账号失败：%w", err)
	}
	defer rows.Close()
	out := []DNSAccount{}
	for rows.Next() {
		account, err := scanDNSAccount(rows)
		if err != nil {
			return nil, fmt.Errorf("读取 DNS 账号失败：%w", err)
		}
		out = append(out, *account)
	}
	return out, rows.Err()
}

func (s *Store) DeleteDNSAccount(id string) error {
	res, err := s.db.Exec(`DELETE FROM dns_accounts WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除 DNS 账号失败；请先解除关联域名：%w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("DNS 账号不存在：%s", id)
	}
	return nil
}

const managedDomainCols = `id, node_id, dns_account_id, zone, fqdn, record_mode,
	address_source, manual_ipv4, manual_ipv6, manual_cname, ttl, enabled, state,
	desired_ipv4, desired_ipv6, desired_cname, observed_ipv4_json,
	observed_ipv6_json, observed_cname_json, provider_record_a_id,
	provider_record_aaaa_id, provider_record_cname_id, created_a_by_panel,
	created_aaaa_by_panel, created_cname_by_panel, last_reconcile_unix,
	next_reconcile_unix, retry_count, last_error, created_at_unix, updated_at_unix`

func scanManagedDomain(row interface{ Scan(...any) error }) (*ManagedDomain, error) {
	var domain ManagedDomain
	var enabled, createdA, createdAAAA, createdCNAME int
	var observedIPv4JSON, observedIPv6JSON, observedCNAMEJSON string
	if err := row.Scan(
		&domain.ID, &domain.NodeID, &domain.DNSAccountID, &domain.Zone, &domain.FQDN,
		&domain.RecordMode, &domain.AddressSource, &domain.ManualIPv4,
		&domain.ManualIPv6, &domain.ManualCNAME, &domain.TTL, &enabled, &domain.State,
		&domain.DesiredIPv4, &domain.DesiredIPv6, &domain.DesiredCNAME,
		&observedIPv4JSON, &observedIPv6JSON, &observedCNAMEJSON,
		&domain.ProviderRecordAID, &domain.ProviderRecordAAAAID,
		&domain.ProviderRecordCNAMEID, &createdA, &createdAAAA, &createdCNAME,
		&domain.LastReconcileUnix, &domain.NextReconcileUnix, &domain.RetryCount,
		&domain.LastError, &domain.CreatedAtUnix, &domain.UpdatedAtUnix,
	); err != nil {
		return nil, err
	}
	domain.Enabled = enabled != 0
	domain.CreatedAByPanel = createdA != 0
	domain.CreatedAAAAByPanel = createdAAAA != 0
	domain.CreatedCNAMEByPanel = createdCNAME != 0
	domain.ObservedIPv4 = []string{}
	domain.ObservedIPv6 = []string{}
	domain.ObservedCNAME = []string{}
	if err := unmarshalJSON(observedIPv4JSON, &domain.ObservedIPv4); err != nil {
		return nil, fmt.Errorf("解析域名 IPv4 观测值失败：%w", err)
	}
	if err := unmarshalJSON(observedIPv6JSON, &domain.ObservedIPv6); err != nil {
		return nil, fmt.Errorf("解析域名 IPv6 观测值失败：%w", err)
	}
	if err := unmarshalJSON(observedCNAMEJSON, &domain.ObservedCNAME); err != nil {
		return nil, fmt.Errorf("解析域名 CNAME 观测值失败：%w", err)
	}
	return &domain, nil
}

func (s *Store) CreateManagedDomain(domain *ManagedDomain) error {
	if domain == nil || domain.NodeID == "" || domain.DNSAccountID == "" ||
		domain.Zone == "" || domain.FQDN == "" {
		return fmt.Errorf("必须提供节点、DNS 账号、区域和完整域名")
	}
	if err := s.validateManagedDomainZone(domain.DNSAccountID, domain.Zone); err != nil {
		return err
	}
	if domain.ID == "" {
		domain.ID = newID()
	}
	if domain.RecordMode == "" {
		domain.RecordMode = "a"
	}
	if domain.AddressSource == "" {
		domain.AddressSource = "manual"
	}
	if domain.TTL == 0 {
		domain.TTL = 300
	}
	if domain.State == "" {
		domain.State = "pending"
	}
	if domain.ObservedIPv4 == nil {
		domain.ObservedIPv4 = []string{}
	}
	if domain.ObservedIPv6 == nil {
		domain.ObservedIPv6 = []string{}
	}
	if domain.ObservedCNAME == nil {
		domain.ObservedCNAME = []string{}
	}
	observedIPv4JSON, err := marshalJSON(domain.ObservedIPv4)
	if err != nil {
		return err
	}
	observedIPv6JSON, err := marshalJSON(domain.ObservedIPv6)
	if err != nil {
		return err
	}
	observedCNAMEJSON, err := marshalJSON(domain.ObservedCNAME)
	if err != nil {
		return err
	}
	now := nowUnix()
	domain.CreatedAtUnix = now
	domain.UpdatedAtUnix = now
	_, err = s.db.Exec(`
		INSERT INTO managed_domains (
			id, node_id, dns_account_id, zone, fqdn, record_mode, address_source,
			manual_ipv4, manual_ipv6, manual_cname, ttl, enabled, state, desired_ipv4,
			desired_ipv6, desired_cname, observed_ipv4_json, observed_ipv6_json,
			observed_cname_json, provider_record_a_id, provider_record_aaaa_id,
			provider_record_cname_id, created_a_by_panel, created_aaaa_by_panel,
			created_cname_by_panel, last_reconcile_unix, next_reconcile_unix,
			retry_count, last_error, created_at_unix, updated_at_unix
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		domain.ID, domain.NodeID, domain.DNSAccountID, domain.Zone, domain.FQDN,
		domain.RecordMode, domain.AddressSource, domain.ManualIPv4, domain.ManualIPv6,
		domain.ManualCNAME, domain.TTL, boolToInt(domain.Enabled), domain.State,
		domain.DesiredIPv4, domain.DesiredIPv6, domain.DesiredCNAME, observedIPv4JSON,
		observedIPv6JSON, observedCNAMEJSON, domain.ProviderRecordAID,
		domain.ProviderRecordAAAAID, domain.ProviderRecordCNAMEID,
		boolToInt(domain.CreatedAByPanel), boolToInt(domain.CreatedAAAAByPanel),
		boolToInt(domain.CreatedCNAMEByPanel), domain.LastReconcileUnix,
		domain.NextReconcileUnix, domain.RetryCount, domain.LastError, now, now,
	)
	if err != nil {
		return fmt.Errorf("创建托管域名失败：%w", err)
	}
	return nil
}

func (s *Store) UpdateManagedDomain(domain *ManagedDomain) error {
	if domain == nil || domain.ID == "" {
		return fmt.Errorf("必须提供托管域名 ID")
	}
	if err := s.validateManagedDomainZone(domain.DNSAccountID, domain.Zone); err != nil {
		return err
	}
	observedIPv4JSON, err := marshalJSON(domain.ObservedIPv4)
	if err != nil {
		return err
	}
	observedIPv6JSON, err := marshalJSON(domain.ObservedIPv6)
	if err != nil {
		return err
	}
	observedCNAMEJSON, err := marshalJSON(domain.ObservedCNAME)
	if err != nil {
		return err
	}
	domain.UpdatedAtUnix = nowUnix()
	res, err := s.db.Exec(`
		UPDATE managed_domains SET node_id = ?, dns_account_id = ?, zone = ?,
			fqdn = ?, record_mode = ?, address_source = ?, manual_ipv4 = ?,
			manual_ipv6 = ?, manual_cname = ?, ttl = ?, enabled = ?, state = ?,
			desired_ipv4 = ?, desired_ipv6 = ?, desired_cname = ?,
			observed_ipv4_json = ?, observed_ipv6_json = ?, observed_cname_json = ?,
			provider_record_a_id = ?, provider_record_aaaa_id = ?,
			provider_record_cname_id = ?, created_a_by_panel = ?,
			created_aaaa_by_panel = ?, created_cname_by_panel = ?,
			last_reconcile_unix = ?, next_reconcile_unix = ?, retry_count = ?,
			last_error = ?, updated_at_unix = ?
		WHERE id = ?`,
		domain.NodeID, domain.DNSAccountID, domain.Zone, domain.FQDN,
		domain.RecordMode, domain.AddressSource, domain.ManualIPv4,
		domain.ManualIPv6, domain.ManualCNAME, domain.TTL, boolToInt(domain.Enabled),
		domain.State, domain.DesiredIPv4, domain.DesiredIPv6, domain.DesiredCNAME,
		observedIPv4JSON, observedIPv6JSON, observedCNAMEJSON, domain.ProviderRecordAID,
		domain.ProviderRecordAAAAID, domain.ProviderRecordCNAMEID,
		boolToInt(domain.CreatedAByPanel), boolToInt(domain.CreatedAAAAByPanel),
		boolToInt(domain.CreatedCNAMEByPanel), domain.LastReconcileUnix,
		domain.NextReconcileUnix, domain.RetryCount, domain.LastError,
		domain.UpdatedAtUnix, domain.ID,
	)
	if err != nil {
		return fmt.Errorf("更新托管域名失败：%w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("%w：%s", ErrManagedDomainNotFound, domain.ID)
	}
	return nil
}

func (s *Store) validateManagedDomainZone(accountID, zone string) error {
	var accountZone string
	if err := s.db.QueryRow(
		`SELECT zone FROM dns_accounts WHERE id = ?`, accountID,
	).Scan(&accountZone); err != nil {
		if err == sql.ErrNoRows {
			return fmt.Errorf("DNS 账号不存在：%s", accountID)
		}
		return fmt.Errorf("读取 DNS 账号区域失败：%w", err)
	}
	if accountZone == "" {
		return fmt.Errorf("DNS 账号尚未配置区域")
	}
	if accountZone != zone {
		return fmt.Errorf("托管域名区域必须与 DNS 账号区域一致：%s", accountZone)
	}
	return nil
}

func (s *Store) GetManagedDomain(id string) (*ManagedDomain, error) {
	domain, err := scanManagedDomain(s.db.QueryRow(
		`SELECT `+managedDomainCols+` FROM managed_domains WHERE id = ?`, id,
	))
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w：%s", ErrManagedDomainNotFound, id)
	}
	if err != nil {
		return nil, fmt.Errorf("读取托管域名失败：%w", err)
	}
	return domain, nil
}

func (s *Store) ListManagedDomains() ([]ManagedDomain, error) {
	rows, err := s.db.Query(`SELECT ` + managedDomainCols + `
		FROM managed_domains ORDER BY fqdn`)
	if err != nil {
		return nil, fmt.Errorf("查询托管域名失败：%w", err)
	}
	defer rows.Close()
	out := []ManagedDomain{}
	for rows.Next() {
		domain, err := scanManagedDomain(rows)
		if err != nil {
			return nil, fmt.Errorf("读取托管域名失败：%w", err)
		}
		out = append(out, *domain)
	}
	return out, rows.Err()
}

// ListManagedDomainsByNode returns managed domains bound to one node.
func (s *Store) ListManagedDomainsByNode(nodeID string) ([]ManagedDomain, error) {
	rows, err := s.db.Query(`SELECT `+managedDomainCols+`
		FROM managed_domains WHERE node_id = ? ORDER BY fqdn`, nodeID)
	if err != nil {
		return nil, fmt.Errorf("查询节点托管域名失败：%w", err)
	}
	defer rows.Close()
	out := []ManagedDomain{}
	for rows.Next() {
		domain, err := scanManagedDomain(rows)
		if err != nil {
			return nil, fmt.Errorf("读取托管域名失败：%w", err)
		}
		out = append(out, *domain)
	}
	return out, rows.Err()
}

func (s *Store) ListManagedDomainsDue(now int64, limit int) ([]ManagedDomain, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT `+managedDomainCols+`
		FROM managed_domains
		WHERE enabled = 1 AND next_reconcile_unix <= ?
		ORDER BY next_reconcile_unix, created_at_unix LIMIT ?`, now, limit)
	if err != nil {
		return nil, fmt.Errorf("查询待同步域名失败：%w", err)
	}
	defer rows.Close()
	out := []ManagedDomain{}
	for rows.Next() {
		domain, err := scanManagedDomain(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *domain)
	}
	return out, rows.Err()
}

func (s *Store) DeleteManagedDomain(id string) error {
	certificates, bindings, err := s.ManagedDomainTLSUsage(id)
	if err != nil {
		return err
	}
	if certificates > 0 || bindings > 0 {
		return fmt.Errorf(
			"删除托管域名失败；请先解除 %d 个协议证书和 %d 个 TLS 绑定",
			certificates, bindings,
		)
	}
	res, err := s.db.Exec(`DELETE FROM managed_domains WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除托管域名失败：%w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("%w：%s", ErrManagedDomainNotFound, id)
	}
	return nil
}

func (s *Store) ManagedDomainTLSUsage(id string) (certificates, bindings int, err error) {
	if err = s.db.QueryRow(
		`SELECT COUNT(*) FROM protocol_certificates WHERE managed_domain_id = ?`, id,
	).Scan(&certificates); err != nil {
		return 0, 0, fmt.Errorf("检查托管域名证书引用失败：%w", err)
	}
	if err = s.db.QueryRow(
		`SELECT COUNT(*) FROM node_inbound_tls_bindings WHERE managed_domain_id = ?`, id,
	).Scan(&bindings); err != nil {
		return 0, 0, fmt.Errorf("检查托管域名 TLS 引用失败：%w", err)
	}
	return certificates, bindings, nil
}

// ScheduleManagedDomainRetry persists only the reconcile scheduling columns.
// It deliberately skips zone validation so a domain whose full row cannot be
// written (for example, one left inconsistent by an old release) still backs
// off instead of being picked up again on every runner tick.
func (s *Store) ScheduleManagedDomainRetry(id, state string, retryCount int, nextUnix int64, lastError string) error {
	res, err := s.db.Exec(`
		UPDATE managed_domains SET state = ?, retry_count = ?, next_reconcile_unix = ?,
			last_error = ?, updated_at_unix = ?
		WHERE id = ?`,
		state, retryCount, nextUnix, lastError, nowUnix(), id,
	)
	if err != nil {
		return fmt.Errorf("更新托管域名重试计划失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("%w：%s", ErrManagedDomainNotFound, id)
	}
	return nil
}

// splitMultiZoneDNSAccounts repairs v0.10.0 accounts whose managed domains
// span several zones. Under the one-account-one-zone model such accounts keep
// an empty zone and every write to them or their domains fails. The zone with the
// most domains stays on the original account (so its credentials, which are
// encrypted with the account ID as associated data, remain valid). Every other
// zone moves to a new disabled account without credentials; the operator
// re-enters credentials and enables it.
func (s *Store) splitMultiZoneDNSAccounts() error {
	type zoneCount struct {
		zone  string
		count int
	}
	rows, err := s.db.Query(`
		SELECT a.id, d.zone, COUNT(*)
		FROM dns_accounts a JOIN managed_domains d ON d.dns_account_id = a.id
		WHERE a.zone = ''
			AND 1 < (
				SELECT COUNT(DISTINCT zone) FROM managed_domains
				WHERE managed_domains.dns_account_id = a.id
			)
		GROUP BY a.id, d.zone`)
	if err != nil {
		return fmt.Errorf("检查旧版多区域 DNS 账号失败：%w", err)
	}
	byAccount := map[string][]zoneCount{}
	var accountIDs []string
	for rows.Next() {
		var id string
		var zc zoneCount
		if err := rows.Scan(&id, &zc.zone, &zc.count); err != nil {
			rows.Close()
			return fmt.Errorf("读取旧版多区域 DNS 账号失败：%w", err)
		}
		if _, ok := byAccount[id]; !ok {
			accountIDs = append(accountIDs, id)
		}
		byAccount[id] = append(byAccount[id], zc)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("读取旧版多区域 DNS 账号失败：%w", err)
	}
	if len(accountIDs) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("拆分旧版多区域 DNS 账号失败：%w", err)
	}
	defer func() { _ = tx.Rollback() }()
	now := nowUnix()
	for _, id := range accountIDs {
		zones := byAccount[id]
		sort.Slice(zones, func(i, j int) bool {
			if zones[i].count != zones[j].count {
				return zones[i].count > zones[j].count
			}
			return zones[i].zone < zones[j].zone
		})
		var name, provider, settingsJSON string
		if err := tx.QueryRow(
			`SELECT name, provider, settings_json FROM dns_accounts WHERE id = ?`, id,
		).Scan(&name, &provider, &settingsJSON); err != nil {
			return fmt.Errorf("读取旧版多区域 DNS 账号失败：%w", err)
		}
		if _, err := tx.Exec(
			`UPDATE dns_accounts SET zone = ?, updated_at_unix = ? WHERE id = ?`,
			zones[0].zone, now, id,
		); err != nil {
			return fmt.Errorf("拆分旧版多区域 DNS 账号失败：%w", err)
		}
		for _, zc := range zones[1:] {
			newName, err := uniqueDNSAccountName(tx, name+" ("+zc.zone+")")
			if err != nil {
				return err
			}
			newAccountID := newID()
			if _, err := tx.Exec(`
				INSERT INTO dns_accounts (
					id, name, provider, zone, credentials_ciphertext, settings_json, enabled,
					last_test_unix, last_test_error, created_at_unix, updated_at_unix
				) VALUES (?, ?, ?, ?, '', ?, 0, 0, ?, ?, ?)`,
				newAccountID, newName, provider, zc.zone, settingsJSON,
				"从旧版多区域账号「"+name+"」拆分而来，请重新填写凭据后启用",
				now, now,
			); err != nil {
				return fmt.Errorf("拆分旧版多区域 DNS 账号失败：%w", err)
			}
			if _, err := tx.Exec(`
				UPDATE managed_domains SET dns_account_id = ?, updated_at_unix = ?
				WHERE dns_account_id = ? AND zone = ?`,
				newAccountID, now, id, zc.zone,
			); err != nil {
				return fmt.Errorf("迁移托管域名到拆分后的 DNS 账号失败：%w", err)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("拆分旧版多区域 DNS 账号失败：%w", err)
	}
	return nil
}

func uniqueDNSAccountName(tx *sql.Tx, base string) (string, error) {
	candidate := base
	for i := 2; ; i++ {
		var exists int
		if err := tx.QueryRow(
			`SELECT COUNT(*) FROM dns_accounts WHERE name = ? COLLATE NOCASE`, candidate,
		).Scan(&exists); err != nil {
			return "", fmt.Errorf("检查 DNS 账号名称失败：%w", err)
		}
		if exists == 0 {
			return candidate, nil
		}
		candidate = strings.TrimSpace(base) + fmt.Sprintf(" #%d", i)
	}
}
