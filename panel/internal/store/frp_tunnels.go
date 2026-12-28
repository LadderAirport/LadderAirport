package store

import (
	"database/sql"
	"fmt"
	"strings"

	"github.com/google/uuid"
)

const frpClientSelectSQL = `
	SELECT c.id, c.name, c.note, c.token_ciphertext, c.token_hash,
	       c.enabled, c.status, c.hostname, c.os, c.arch, c.version, c.frp_version,
	       c.applied_config_hash, c.last_error, c.last_seen_unix, c.last_ip,
	       c.node_statuses_json, c.created_at_unix, c.updated_at_unix,
	       (SELECT COUNT(*) FROM frp_tunnels t WHERE t.client_id = c.id) AS tunnel_count
	FROM frp_clients c`

func scanFRPClient(row interface{ Scan(...any) error }) (*FRPClient, error) {
	var c FRPClient
	var enabled int
	var statusesJSON string
	if err := row.Scan(
		&c.ID, &c.Name, &c.Note, &c.TokenCiphertext, &c.TokenHash,
		&enabled, &c.Status, &c.Hostname, &c.OS, &c.Arch, &c.Version, &c.FRPVersion,
		&c.AppliedConfigHash, &c.LastError, &c.LastSeenUnix, &c.LastIP,
		&statusesJSON, &c.CreatedAtUnix, &c.UpdatedAtUnix, &c.TunnelCount,
	); err != nil {
		return nil, err
	}
	c.Enabled = enabled != 0
	c.NodeStatuses = []FRPClientNodeStatus{}
	_ = unmarshalJSON(statusesJSON, &c.NodeStatuses)
	return &c, nil
}

func (s *Store) CreateFRPClient(c *FRPClient) (*FRPClient, error) {
	if c == nil {
		return nil, fmt.Errorf("必须提供 FRP 客户端配置")
	}
	if c.ID == "" {
		c.ID = uuid.NewString()
	}
	now := nowUnix()
	c.CreatedAtUnix = now
	c.UpdatedAtUnix = now
	_, err := s.db.Exec(`
		INSERT INTO frp_clients (
			id, name, note, token_ciphertext, token_hash,
			enabled, status, created_at_unix, updated_at_unix
		) VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?, ?)`,
		c.ID, c.Name, c.Note, c.TokenCiphertext, c.TokenHash,
		boolToInt(c.Enabled), now, now,
	)
	if err != nil {
		return nil, fmt.Errorf("创建 FRP 客户端失败：%w", err)
	}
	return s.GetFRPClient(c.ID)
}

func (s *Store) UpdateFRPClient(c *FRPClient) (*FRPClient, error) {
	if c == nil || c.ID == "" {
		return nil, fmt.Errorf("必须提供 FRP 客户端 ID")
	}
	res, err := s.db.Exec(`
		UPDATE frp_clients
		SET name = ?, note = ?, enabled = ?, updated_at_unix = ?
		WHERE id = ?`,
		c.Name, c.Note, boolToInt(c.Enabled), nowUnix(), c.ID,
	)
	if err != nil {
		return nil, fmt.Errorf("更新 FRP 客户端失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, fmt.Errorf("FRP 客户端不存在：%s", c.ID)
	}
	return s.GetFRPClient(c.ID)
}

func (s *Store) UpdateFRPClientToken(id, tokenCiphertext, tokenHash string) error {
	res, err := s.db.Exec(`
		UPDATE frp_clients
		SET token_ciphertext = ?, token_hash = ?, updated_at_unix = ?
		WHERE id = ?`,
		tokenCiphertext, tokenHash, nowUnix(), id,
	)
	if err != nil {
		return fmt.Errorf("更新 FRP 客户端令牌失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("FRP 客户端不存在：%s", id)
	}
	return nil
}

func (s *Store) DeleteFRPClient(id string) error {
	res, err := s.db.Exec(`DELETE FROM frp_clients WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除 FRP 客户端失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("FRP 客户端不存在：%s", id)
	}
	return nil
}

func (s *Store) GetFRPClient(id string) (*FRPClient, error) {
	c, err := scanFRPClient(s.db.QueryRow(frpClientSelectSQL+` WHERE c.id = ?`, id))
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("FRP 客户端不存在：%s", id)
	}
	if err != nil {
		return nil, fmt.Errorf("读取 FRP 客户端失败：%w", err)
	}
	return c, nil
}

func (s *Store) GetFRPClientByTokenHash(tokenHash string) (*FRPClient, error) {
	c, err := scanFRPClient(s.db.QueryRow(frpClientSelectSQL+` WHERE c.token_hash = ?`, tokenHash))
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("FRP 客户端不存在")
	}
	if err != nil {
		return nil, fmt.Errorf("读取 FRP 客户端失败：%w", err)
	}
	return c, nil
}

func (s *Store) ListFRPClients() ([]*FRPClient, error) {
	rows, err := s.db.Query(frpClientSelectSQL + ` ORDER BY c.created_at_unix ASC`)
	if err != nil {
		return nil, fmt.Errorf("读取 FRP 客户端列表失败：%w", err)
	}
	defer rows.Close()
	out := make([]*FRPClient, 0)
	for rows.Next() {
		c, err := scanFRPClient(rows)
		if err != nil {
			return nil, fmt.Errorf("读取 FRP 客户端失败：%w", err)
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) UpdateFRPClientReport(
	id, hostname, osName, arch, version, frpVersion, appliedHash, lastError, lastIP string,
	nodeStatuses []FRPClientNodeStatus,
	collectedAtUnix int64,
) error {
	statusesJSON, err := marshalJSON(nodeStatuses)
	if err != nil {
		statusesJSON = "[]"
	}
	_, err = s.db.Exec(`
		UPDATE frp_clients
		SET status = 'online', hostname = ?, os = ?, arch = ?, version = ?, frp_version = ?,
		    applied_config_hash = ?, last_error = ?, last_seen_unix = ?,
		    last_ip = ?, node_statuses_json = ?
		WHERE id = ? AND last_seen_unix <= ?`,
		hostname, osName, arch, version, frpVersion,
		appliedHash, lastError, collectedAtUnix,
		lastIP, statusesJSON, id, collectedAtUnix,
	)
	if err != nil {
		return fmt.Errorf("保存 FRP 客户端上报失败：%w", err)
	}
	return nil
}

func (s *Store) MarkStaleFRPClientsOffline(cutoffUnix int64) (int64, error) {
	res, err := s.db.Exec(`
		UPDATE frp_clients
		SET status = 'offline'
		WHERE status = 'online' AND last_seen_unix > 0 AND last_seen_unix < ?`,
		cutoffUnix,
	)
	if err != nil {
		return 0, fmt.Errorf("标记离线 FRP 客户端失败：%w", err)
	}
	return res.RowsAffected()
}

func (s *Store) MarkFRPClientOffline(id string) error {
	_, err := s.db.Exec(`
		UPDATE frp_clients
		SET status = 'offline'
		WHERE id = ? AND status = 'online'`,
		id,
	)
	if err != nil {
		return fmt.Errorf("标记 FRP 客户端离线失败：%w", err)
	}
	return nil
}

// --- FRP Tunnels ---

const frpTunnelSelectSQL = `
	SELECT t.id, t.node_id, COALESCE(n.name, ''), t.client_id, COALESCE(c.name, ''),
	       t.name, t.type, t.local_ip, t.local_port, t.remote_port,
	       t.custom_domains_json, t.subdomain, t.locations_json, t.host_header_rewrite,
	       t.http_user, t.http_password, t.route_by_http_user, t.multiplexer,
	       t.secret_key, t.allow_users_json, t.proxy_protocol_version,
	       t.use_encryption, t.use_compression, t.bandwidth_limit, t.enabled,
	       t.created_at_unix, t.updated_at_unix
	FROM frp_tunnels t
	LEFT JOIN nodes n ON n.id = t.node_id
	LEFT JOIN frp_clients c ON c.id = t.client_id`

func scanFRPTunnel(row interface{ Scan(...any) error }) (*FRPTunnel, error) {
	var t FRPTunnel
	var domainsJSON, locJSON, allowJSON string
	var useEnc, useComp, enabled int
	if err := row.Scan(
		&t.ID, &t.NodeID, &t.NodeName, &t.ClientID, &t.ClientName,
		&t.Name, &t.Type, &t.LocalIP, &t.LocalPort, &t.RemotePort,
		&domainsJSON, &t.Subdomain, &locJSON, &t.HostHeaderRewrite,
		&t.HTTPUser, &t.HTTPPassword, &t.RouteByHTTPUser, &t.Multiplexer,
		&t.SecretKey, &allowJSON, &t.ProxyProtocolVersion,
		&useEnc, &useComp, &t.BandwidthLimit, &enabled,
		&t.CreatedAtUnix, &t.UpdatedAtUnix,
	); err != nil {
		return nil, err
	}
	t.UseEncryption = useEnc != 0
	t.UseCompression = useComp != 0
	t.Enabled = enabled != 0
	t.CustomDomains = []string{}
	t.Locations = []string{}
	t.AllowUsers = []string{}
	_ = unmarshalJSON(domainsJSON, &t.CustomDomains)
	_ = unmarshalJSON(locJSON, &t.Locations)
	_ = unmarshalJSON(allowJSON, &t.AllowUsers)
	return &t, nil
}

func (s *Store) CreateFRPTunnel(t *FRPTunnel) (*FRPTunnel, error) {
	if t == nil {
		return nil, fmt.Errorf("必须提供隧道配置")
	}
	if t.ID == "" {
		t.ID = uuid.NewString()
	}
	now := nowUnix()
	t.CreatedAtUnix = now
	t.UpdatedAtUnix = now
	domainsJSON, _ := marshalJSON(t.CustomDomains)
	locJSON, _ := marshalJSON(t.Locations)
	allowJSON, _ := marshalJSON(t.AllowUsers)
	_, err := s.db.Exec(`
		INSERT INTO frp_tunnels (
			id, node_id, client_id, name, type, local_ip, local_port, remote_port,
			custom_domains_json, subdomain, locations_json, host_header_rewrite,
			http_user, http_password, route_by_http_user, multiplexer,
			secret_key, allow_users_json, proxy_protocol_version,
			use_encryption, use_compression, bandwidth_limit, enabled,
			created_at_unix, updated_at_unix
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		t.ID, t.NodeID, t.ClientID, t.Name, t.Type, t.LocalIP, t.LocalPort, t.RemotePort,
		domainsJSON, t.Subdomain, locJSON, t.HostHeaderRewrite,
		t.HTTPUser, t.HTTPPassword, t.RouteByHTTPUser, t.Multiplexer,
		t.SecretKey, allowJSON, t.ProxyProtocolVersion,
		boolToInt(t.UseEncryption), boolToInt(t.UseCompression), t.BandwidthLimit, boolToInt(t.Enabled),
		now, now,
	)
	if err != nil {
		return nil, fmt.Errorf("创建 FRP 隧道失败：%w", err)
	}
	return s.GetFRPTunnel(t.ID)
}

func (s *Store) UpdateFRPTunnel(t *FRPTunnel) (*FRPTunnel, error) {
	if t == nil || t.ID == "" {
		return nil, fmt.Errorf("必须提供隧道 ID")
	}
	domainsJSON, _ := marshalJSON(t.CustomDomains)
	locJSON, _ := marshalJSON(t.Locations)
	allowJSON, _ := marshalJSON(t.AllowUsers)
	res, err := s.db.Exec(`
		UPDATE frp_tunnels
		SET node_id = ?, client_id = ?, name = ?, type = ?, local_ip = ?, local_port = ?, remote_port = ?,
		    custom_domains_json = ?, subdomain = ?, locations_json = ?, host_header_rewrite = ?,
		    http_user = ?, http_password = ?, route_by_http_user = ?, multiplexer = ?,
		    secret_key = ?, allow_users_json = ?, proxy_protocol_version = ?,
		    use_encryption = ?, use_compression = ?, bandwidth_limit = ?, enabled = ?,
		    updated_at_unix = ?
		WHERE id = ?`,
		t.NodeID, t.ClientID, t.Name, t.Type, t.LocalIP, t.LocalPort, t.RemotePort,
		domainsJSON, t.Subdomain, locJSON, t.HostHeaderRewrite,
		t.HTTPUser, t.HTTPPassword, t.RouteByHTTPUser, t.Multiplexer,
		t.SecretKey, allowJSON, t.ProxyProtocolVersion,
		boolToInt(t.UseEncryption), boolToInt(t.UseCompression), t.BandwidthLimit, boolToInt(t.Enabled),
		nowUnix(), t.ID,
	)
	if err != nil {
		return nil, fmt.Errorf("更新 FRP 隧道失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, fmt.Errorf("FRP 隧道不存在：%s", t.ID)
	}
	return s.GetFRPTunnel(t.ID)
}

func (s *Store) SetFRPTunnelEnabled(id string, enabled bool) (*FRPTunnel, error) {
	res, err := s.db.Exec(`UPDATE frp_tunnels SET enabled = ?, updated_at_unix = ? WHERE id = ?`, boolToInt(enabled), nowUnix(), id)
	if err != nil {
		return nil, fmt.Errorf("切换 FRP 隧道状态失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, fmt.Errorf("FRP 隧道不存在：%s", id)
	}
	return s.GetFRPTunnel(id)
}

func (s *Store) DeleteFRPTunnel(id string) error {
	res, err := s.db.Exec(`DELETE FROM frp_tunnels WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除 FRP 隧道失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("FRP 隧道不存在：%s", id)
	}
	return nil
}

func (s *Store) GetFRPTunnel(id string) (*FRPTunnel, error) {
	t, err := scanFRPTunnel(s.db.QueryRow(frpTunnelSelectSQL+` WHERE t.id = ?`, id))
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("FRP 隧道不存在：%s", id)
	}
	if err != nil {
		return nil, fmt.Errorf("读取 FRP 隧道失败：%w", err)
	}
	return t, nil
}

func (s *Store) ListFRPTunnels(nodeID, clientID string) ([]*FRPTunnel, error) {
	query := frpTunnelSelectSQL
	var clauses []string
	var args []any
	if nodeID != "" {
		clauses = append(clauses, "t.node_id = ?")
		args = append(args, nodeID)
	}
	if clientID != "" {
		clauses = append(clauses, "t.client_id = ?")
		args = append(args, clientID)
	}
	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}
	query += " ORDER BY t.created_at_unix ASC"
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, fmt.Errorf("读取 FRP 隧道列表失败：%w", err)
	}
	defer rows.Close()
	out := make([]*FRPTunnel, 0)
	for rows.Next() {
		t, err := scanFRPTunnel(rows)
		if err != nil {
			return nil, fmt.Errorf("读取 FRP 隧道失败：%w", err)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) ListEnabledFRPTunnelsByClient(clientID string) ([]*FRPTunnel, error) {
	rows, err := s.db.Query(frpTunnelSelectSQL+` WHERE t.client_id = ? AND t.enabled = 1 ORDER BY t.node_id ASC, t.name ASC`, clientID)
	if err != nil {
		return nil, fmt.Errorf("读取客户端启用隧道失败：%w", err)
	}
	defer rows.Close()
	out := make([]*FRPTunnel, 0)
	for rows.Next() {
		t, err := scanFRPTunnel(rows)
		if err != nil {
			return nil, fmt.Errorf("读取客户端启用隧道失败：%w", err)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
