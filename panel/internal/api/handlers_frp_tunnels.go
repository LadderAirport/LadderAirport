package api

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ladderairport/panel/internal/store"
)

const (
	frpcMaxLongPollSec = 25
	frpcMaxClockSkew   = 300
)

var supportedFRPProxyTypes = []string{
	"tcp", "udp", "http", "https", "tcpmux", "stcp", "xtcp", "sudp",
}

func frpClientTokenAAD(clientID string) string {
	return "frp-client:" + clientID
}

func sha256HexString(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func constantTimeStringEqual(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	sa := sha256.Sum256([]byte(a))
	sb := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(sa[:], sb[:]) == 1
}

func extractBearerToken(r *http.Request) (string, bool) {
	raw := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "Bearer "
	if !strings.HasPrefix(raw, prefix) {
		return "", false
	}
	tok := strings.TrimSpace(strings.TrimPrefix(raw, prefix))
	return tok, tok != ""
}

// --- Long-poll wakeup helpers for ladder-frpc ---

func (s *Server) frpcWaitChannel(clientID string) <-chan struct{} {
	s.frpcNotifyMu.Lock()
	defer s.frpcNotifyMu.Unlock()
	if s.frpcWaiters == nil {
		s.frpcWaiters = make(map[string]chan struct{})
	}
	ch, ok := s.frpcWaiters[clientID]
	if !ok {
		ch = make(chan struct{})
		s.frpcWaiters[clientID] = ch
	}
	return ch
}

func (s *Server) notifyFRPCClient(clientID string) {
	s.frpcNotifyMu.Lock()
	defer s.frpcNotifyMu.Unlock()
	if ch, ok := s.frpcWaiters[clientID]; ok {
		close(ch)
		delete(s.frpcWaiters, clientID)
	}
}

func (s *Server) notifyAllFRPCClients() {
	s.frpcNotifyMu.Lock()
	defer s.frpcNotifyMu.Unlock()
	for id, ch := range s.frpcWaiters {
		close(ch)
		delete(s.frpcWaiters, id)
	}
}

// --- Admin: FRPS-enabled node summary ---

type frpNodeSummary struct {
	NodeID                string                     `json:"node_id"`
	NodeName              string                     `json:"node_name"`
	NodeStatus            string                     `json:"node_status"`
	ControlMode           string                     `json:"control_mode"`
	Enabled               bool                       `json:"enabled"`
	ServerAddr            string                     `json:"server_addr"`
	BindPort              int                        `json:"bind_port"`
	AllowPorts            []store.FRPServerPortRange `json:"allow_ports"`
	TLSForce              bool                       `json:"tls_force"`
	MaxPortsPerClient     int64                      `json:"max_ports_per_client"`
	VhostHTTPPort         int                        `json:"vhost_http_port"`
	VhostHTTPSPort        int                        `json:"vhost_https_port"`
	TCPMuxHTTPConnectPort int                        `json:"tcpmux_httpconnect_port"`
	SubdomainHost         string                     `json:"subdomain_host"`
	RuntimeState          string                     `json:"runtime_state"`
	FRPSVersion           string                     `json:"frps_version"`
	LastError             string                     `json:"last_error"`
}

func (s *Server) handleListFRPNodes(w http.ResponseWriter, _ *http.Request) {
	nodes, err := s.Store.ListNodes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	configs, err := s.Store.ListFRPServerConfigs()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cfgByNode := make(map[string]*store.FRPServerConfig, len(configs))
	for _, cfg := range configs {
		cfgByNode[cfg.NodeID] = cfg
	}
	out := make([]frpNodeSummary, 0, len(nodes))
	for i := range nodes {
		n := &nodes[i]
		cfg := cfgByNode[n.ID]
		item := frpNodeSummary{
			NodeID:       n.ID,
			NodeName:     n.Name,
			NodeStatus:   n.Status,
			ControlMode:  n.ControlMode,
			ServerAddr:   s.frpsServerAddr(n, cfg),
			AllowPorts:   []store.FRPServerPortRange{},
			RuntimeState: "stopped",
		}
		if cfg != nil {
			item.Enabled = cfg.Enabled
			item.BindPort = cfg.BindPort
			item.AllowPorts = cfg.AllowPorts
			item.TLSForce = cfg.TLSForce
			item.MaxPortsPerClient = cfg.MaxPortsPerClient
			item.VhostHTTPPort = cfg.VhostHTTPPort
			item.VhostHTTPSPort = cfg.VhostHTTPSPort
			item.TCPMuxHTTPConnectPort = cfg.TCPMuxHTTPConnectPort
			item.SubdomainHost = cfg.SubdomainHost
			item.RuntimeState = cfg.RuntimeState
			item.FRPSVersion = cfg.FRPSVersion
			item.LastError = cfg.LastError
		}
		out = append(out, item)
	}
	writeJSON(w, http.StatusOK, out)
}

// --- Admin: FRP Clients CRUD ---

func (s *Server) handleListFRPClients(w http.ResponseWriter, _ *http.Request) {
	clients, err := s.Store.ListFRPClients()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for _, c := range clients {
		if cfg, err := s.buildFRPCClientConfig(c); err == nil {
			c.ExpectedConfigHash = cfg.ConfigHash
		}
	}
	writeJSON(w, http.StatusOK, clients)
}

func (s *Server) handleCreateFRPClient(w http.ResponseWriter, r *http.Request) {
	if s.Secrets == nil {
		writeError(w, http.StatusServiceUnavailable, "凭据密钥存储尚未初始化")
		return
	}
	var req struct {
		Name    string `json:"name"`
		Note    string `json:"note"`
		Enabled *bool  `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeError(w, http.StatusBadRequest, "客户端名称不能为空")
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	tok, err := randomToken(24)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "生成客户端令牌失败")
		return
	}
	// Pre-assign UUID so AAD matches the persisted row ID.
	c := &store.FRPClient{
		Name:      name,
		Note:      strings.TrimSpace(req.Note),
		TokenHash: sha256HexString(tok),
		Enabled:   enabled,
	}
	created, err := s.Store.CreateFRPClient(c)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	enc, err := s.Secrets.Encrypt([]byte(tok), frpClientTokenAAD(created.ID))
	if err != nil {
		_ = s.Store.DeleteFRPClient(created.ID)
		writeError(w, http.StatusInternalServerError, "加密客户端令牌失败")
		return
	}
	if err := s.Store.UpdateFRPClientToken(created.ID, enc, c.TokenHash); err != nil {
		_ = s.Store.DeleteFRPClient(created.ID)
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	created.TokenCiphertext = enc
	writeJSON(w, http.StatusCreated, map[string]any{
		"client":          created,
		"generated_token": tok,
	})
}

func (s *Server) handleUpdateFRPClient(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	var req struct {
		Name    string `json:"name"`
		Note    string `json:"note"`
		Enabled *bool  `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeError(w, http.StatusBadRequest, "客户端名称不能为空")
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	updated, err := s.Store.UpdateFRPClient(&store.FRPClient{
		ID:      id,
		Name:    name,
		Note:    strings.TrimSpace(req.Note),
		Enabled: enabled,
	})
	if err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		} else if strings.Contains(strings.ToLower(err.Error()), "unique") {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	s.notifyFRPCClient(id)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteFRPClient(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	if err := s.Store.DeleteFRPClient(id); err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	s.notifyFRPCClient(id)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleRevealFRPClientToken(w http.ResponseWriter, r *http.Request) {
	if s.Secrets == nil {
		writeError(w, http.StatusServiceUnavailable, "凭据密钥存储尚未初始化")
		return
	}
	id := pathID(r)
	c, err := s.Store.GetFRPClient(id)
	if err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	raw, err := s.Secrets.Decrypt(c.TokenCiphertext, frpClientTokenAAD(c.ID))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "解密客户端令牌失败")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"client_token": string(raw)})
}

func (s *Server) handleRotateFRPClientToken(w http.ResponseWriter, r *http.Request) {
	if s.Secrets == nil {
		writeError(w, http.StatusServiceUnavailable, "凭据密钥存储尚未初始化")
		return
	}
	id := pathID(r)
	if _, err := s.Store.GetFRPClient(id); err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	tok, err := randomToken(24)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "生成客户端令牌失败")
		return
	}
	enc, err := s.Secrets.Encrypt([]byte(tok), frpClientTokenAAD(id))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "加密客户端令牌失败")
		return
	}
	if err := s.Store.UpdateFRPClientToken(id, enc, sha256HexString(tok)); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.notifyFRPCClient(id)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"client_token": tok})
}

// --- Admin: FRP Tunnels CRUD ---

func (s *Server) handleListFRPTunnels(w http.ResponseWriter, r *http.Request) {
	tunnels, err := s.Store.ListFRPTunnels(r.URL.Query().Get("node_id"), r.URL.Query().Get("client_id"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, tunnels)
}

func (s *Server) validateFRPTunnel(t *store.FRPTunnel, excludeID string) error {
	if strings.TrimSpace(t.Name) == "" {
		return fmt.Errorf("隧道名称不能为空")
	}
	if strings.ContainsAny(t.Name, " \t\r\n") {
		return fmt.Errorf("隧道名称不能包含空白字符")
	}
	if !slices.Contains(supportedFRPProxyTypes, t.Type) {
		return fmt.Errorf("不支持的隧道协议类型：%s", t.Type)
	}
	if t.LocalPort < 1 || t.LocalPort > 65535 {
		return fmt.Errorf("本地端口必须在 1 到 65535 之间")
	}
	node, err := s.Store.GetNode(t.NodeID)
	if err != nil {
		return fmt.Errorf("所属节点不存在")
	}
	frpsCfg, err := s.Store.GetFRPServerConfig(t.NodeID)
	if err != nil || !frpsCfg.Enabled {
		return fmt.Errorf("节点 %q 尚未启用 FRPS，请先在节点详情的 FRPS 页签启用", node.Name)
	}
	if _, err := s.Store.GetFRPClient(t.ClientID); err != nil {
		return fmt.Errorf("所属客户端不存在")
	}
	if t.Type == "tcp" || t.Type == "udp" {
		if t.RemotePort < 0 || t.RemotePort > 65535 {
			return fmt.Errorf("远端端口必须在 0 到 65535 之间")
		}
		if t.RemotePort > 0 && len(frpsCfg.AllowPorts) > 0 && !portInFRPAllowRanges(t.RemotePort, frpsCfg.AllowPorts) {
			return fmt.Errorf("远端端口 %d 不在节点 %q 的 FRPS 允许端口范围内", t.RemotePort, node.Name)
		}
		if t.RemotePort > 0 && t.Enabled {
			existing, err := s.Store.ListFRPTunnels(t.NodeID, "")
			if err != nil {
				return fmt.Errorf("校验端口冲突失败：%w", err)
			}
			for _, other := range existing {
				if other.ID == excludeID || !other.Enabled {
					continue
				}
				if other.Type == t.Type && other.RemotePort == t.RemotePort {
					return fmt.Errorf("节点 %q 上已存在使用 %s 端口 %d 的启用隧道 %q", node.Name, t.Type, t.RemotePort, other.Name)
				}
			}
		}
	}
	if (t.Type == "http" || t.Type == "https" || t.Type == "tcpmux") && len(t.CustomDomains) == 0 && strings.TrimSpace(t.Subdomain) == "" {
		return fmt.Errorf("%s 隧道至少需要配置自定义域名或子域名", t.Type)
	}
	if err := tunnelSupportedByNodeFRPS(t, node.Name, frpsCfg); err != nil {
		return err
	}
	if (t.Type == "stcp" || t.Type == "xtcp" || t.Type == "sudp") && strings.TrimSpace(t.SecretKey) == "" {
		return fmt.Errorf("%s 隧道必须配置密钥 (secret_key)", t.Type)
	}
	if t.ProxyProtocolVersion != "" && t.ProxyProtocolVersion != "v1" && t.ProxyProtocolVersion != "v2" {
		return fmt.Errorf("Proxy Protocol 版本仅支持 v1 或 v2")
	}
	return nil
}

// tunnelSupportedByNodeFRPS checks whether the target agent node's FRPS config
// exposes the required listener/domain features for tunnel t.
func tunnelSupportedByNodeFRPS(t *store.FRPTunnel, nodeName string, cfg *store.FRPServerConfig) error {
	if cfg == nil || !cfg.Enabled {
		return fmt.Errorf("节点 %q 尚未启用 FRPS", nodeName)
	}
	switch t.Type {
	case "http":
		if cfg.VhostHTTPPort <= 0 {
			return fmt.Errorf("节点 %q 未配置 FRPS Vhost HTTP 端口，已禁用 HTTP 隧道", nodeName)
		}
	case "https":
		if cfg.VhostHTTPSPort <= 0 {
			return fmt.Errorf("节点 %q 未配置 FRPS Vhost HTTPS 端口，已禁用 HTTPS 隧道", nodeName)
		}
	case "tcpmux":
		if cfg.TCPMuxHTTPConnectPort <= 0 {
			return fmt.Errorf("节点 %q 未配置 FRPS TCPMux 端口，已禁用 TCPMux 隧道", nodeName)
		}
	}
	if (t.Type == "http" || t.Type == "https" || t.Type == "tcpmux") && strings.TrimSpace(t.Subdomain) != "" && strings.TrimSpace(cfg.SubdomainHost) == "" {
		return fmt.Errorf("节点 %q 未配置 FRPS 子域名后缀 (subdomain_host)，已禁用子域名隧道", nodeName)
	}
	return nil
}

func portInFRPAllowRanges(port int, ranges []store.FRPServerPortRange) bool {
	for _, r := range ranges {
		end := r.End
		if end == 0 {
			end = r.Start
		}
		if port >= r.Start && port <= end {
			return true
		}
	}
	return false
}

func normalizeFRPTunnel(t *store.FRPTunnel) {
	t.Name = strings.TrimSpace(t.Name)
	t.Type = strings.ToLower(strings.TrimSpace(t.Type))
	t.LocalIP = strings.TrimSpace(t.LocalIP)
	if t.LocalIP == "" {
		t.LocalIP = "127.0.0.1"
	}
	t.Subdomain = strings.TrimSpace(t.Subdomain)
	t.HostHeaderRewrite = strings.TrimSpace(t.HostHeaderRewrite)
	t.HTTPUser = strings.TrimSpace(t.HTTPUser)
	t.HTTPPassword = strings.TrimSpace(t.HTTPPassword)
	t.RouteByHTTPUser = strings.TrimSpace(t.RouteByHTTPUser)
	t.Multiplexer = strings.TrimSpace(t.Multiplexer)
	t.SecretKey = strings.TrimSpace(t.SecretKey)
	t.ProxyProtocolVersion = strings.TrimSpace(t.ProxyProtocolVersion)
	t.BandwidthLimit = strings.TrimSpace(t.BandwidthLimit)
	if t.CustomDomains == nil {
		t.CustomDomains = []string{}
	}
	if t.Locations == nil {
		t.Locations = []string{}
	}
	if t.AllowUsers == nil {
		t.AllowUsers = []string{}
	}
}

func (s *Server) handleCreateFRPTunnel(w http.ResponseWriter, r *http.Request) {
	var t store.FRPTunnel
	if err := decodeJSON(w, r, &t); err != nil {
		writeDecodeError(w, err)
		return
	}
	normalizeFRPTunnel(&t)
	if err := s.validateFRPTunnel(&t, ""); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	created, err := s.Store.CreateFRPTunnel(&t)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	s.notifyFRPCClient(created.ClientID)
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleUpdateFRPTunnel(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	old, err := s.Store.GetFRPTunnel(id)
	if err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	var t store.FRPTunnel
	if err := decodeJSON(w, r, &t); err != nil {
		writeDecodeError(w, err)
		return
	}
	t.ID = id
	normalizeFRPTunnel(&t)
	if err := s.validateFRPTunnel(&t, id); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	updated, err := s.Store.UpdateFRPTunnel(&t)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	s.notifyFRPCClient(old.ClientID)
	if updated.ClientID != old.ClientID {
		s.notifyFRPCClient(updated.ClientID)
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleToggleFRPTunnel(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	var req struct {
		Enabled bool `json:"enabled"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	t, err := s.Store.GetFRPTunnel(id)
	if err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	t.Enabled = req.Enabled
	if req.Enabled {
		if err := s.validateFRPTunnel(t, id); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	updated, err := s.Store.SetFRPTunnelEnabled(id, req.Enabled)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.notifyFRPCClient(updated.ClientID)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteFRPTunnel(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	old, err := s.Store.GetFRPTunnel(id)
	if err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	if err := s.Store.DeleteFRPTunnel(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.notifyFRPCClient(old.ClientID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// --- Admin: Live FRPS Observation across all FRPS-enabled nodes ---

type frpObservedClient struct {
	NodeID          string `json:"node_id"`
	NodeName        string `json:"node_name"`
	ClientID        string `json:"client_id"`
	RunID           string `json:"run_id"`
	User            string `json:"user"`
	Version         string `json:"version"`
	WireProtocol    string `json:"wire_protocol"`
	Hostname        string `json:"hostname"`
	ClientIP        string `json:"client_ip"`
	ConnectedAtUnix int64  `json:"connected_at_unix"`
	Online          bool   `json:"online"`
}

type frpObservedProxy struct {
	NodeID             string   `json:"node_id"`
	NodeName           string   `json:"node_name"`
	Name               string   `json:"name"`
	Type               string   `json:"type"`
	Status             string   `json:"status"`
	User               string   `json:"user"`
	ClientID           string   `json:"client_id"`
	LocalIP            string   `json:"local_ip"`
	LocalPort          int      `json:"local_port"`
	RemotePort         int      `json:"remote_port,omitempty"`
	CustomDomains      []string `json:"custom_domains,omitempty"`
	Subdomain          string   `json:"subdomain,omitempty"`
	CurrentConnections int64    `json:"current_connections"`
	TrafficInBytes     int64    `json:"traffic_in_bytes"`
	TrafficOutBytes    int64    `json:"traffic_out_bytes"`
	LastStartTime      string   `json:"last_start_time,omitempty"`
}

type frpNodeObservationError struct {
	NodeID   string `json:"node_id"`
	NodeName string `json:"node_name"`
	Error    string `json:"error"`
}

func (s *Server) handleGetFRPObservations(w http.ResponseWriter, r *http.Request) {
	nodes, err := s.Store.ListNodes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	configs, err := s.Store.ListFRPServerConfigs()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	enabledByNode := make(map[string]*store.FRPServerConfig, len(configs))
	for _, cfg := range configs {
		if cfg.Enabled {
			enabledByNode[cfg.NodeID] = cfg
		}
	}

	var (
		mu       sync.Mutex
		wg       sync.WaitGroup
		clients  = make([]frpObservedClient, 0)
		proxies  = make([]frpObservedProxy, 0)
		nodeErrs = make([]frpNodeObservationError, 0)
	)

	for i := range nodes {
		node := nodes[i]
		if _, ok := enabledByNode[node.ID]; !ok {
			continue
		}
		wg.Add(1)
		go func(n store.Node) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(r.Context(), s.opTimeout())
			defer cancel()

			liveClient, live, err := s.liveClientFor(ctx, &n)
			if err != nil {
				mu.Lock()
				nodeErrs = append(nodeErrs, frpNodeObservationError{NodeID: n.ID, NodeName: n.Name, Error: err.Error()})
				mu.Unlock()
				return
			}
			if !live || liveClient == nil {
				mu.Lock()
				nodeErrs = append(nodeErrs, frpNodeObservationError{NodeID: n.ID, NodeName: n.Name, Error: "节点当前无实时通道（uplink WS 未连接）"})
				mu.Unlock()
				return
			}
			defer liveClient.Close()

			mc, ok := liveClient.(NodeFRPSMappings)
			if !ok {
				mu.Lock()
				nodeErrs = append(nodeErrs, frpNodeObservationError{NodeID: n.ID, NodeName: n.Name, Error: "节点 Agent 不支持 FRPS 在线映射"})
				mu.Unlock()
				return
			}
			resp, err := mc.GetFRPServerMappings(ctx)
			if err != nil {
				mu.Lock()
				nodeErrs = append(nodeErrs, frpNodeObservationError{NodeID: n.ID, NodeName: n.Name, Error: err.Error()})
				mu.Unlock()
				return
			}

			mu.Lock()
			defer mu.Unlock()
			for _, cl := range resp.GetClients() {
				clients = append(clients, frpObservedClient{
					NodeID:          n.ID,
					NodeName:        n.Name,
					ClientID:        cl.GetClientId(),
					RunID:           cl.GetRunId(),
					User:            cl.GetUser(),
					Version:         cl.GetVersion(),
					WireProtocol:    cl.GetWireProtocol(),
					Hostname:        cl.GetHostname(),
					ClientIP:        cl.GetClientIp(),
					ConnectedAtUnix: cl.GetConnectedAtUnix(),
					Online:          cl.GetOnline(),
				})
			}
			for _, p := range resp.GetMappings() {
				proxies = append(proxies, frpObservedProxy{
					NodeID:             n.ID,
					NodeName:           n.Name,
					Name:               p.GetName(),
					Type:               p.GetType(),
					Status:             p.GetStatus(),
					User:               p.GetUser(),
					ClientID:           p.GetClientId(),
					LocalIP:            p.GetLocalIp(),
					LocalPort:          int(p.GetLocalPort()),
					RemotePort:         int(p.GetRemotePort()),
					CustomDomains:      p.GetCustomDomains(),
					Subdomain:          p.GetSubdomain(),
					CurrentConnections: p.GetCurrentConnections(),
					TrafficInBytes:     p.GetTrafficInBytes(),
					TrafficOutBytes:    p.GetTrafficOutBytes(),
					LastStartTime:      p.GetLastStartTime(),
				})
			}
		}(node)
	}
	wg.Wait()

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"clients":     clients,
		"proxies":     proxies,
		"node_errors": nodeErrs,
	})
}

// --- Public Client API (ladder-frpc, Bearer <client_token>) ---

type frpcTunnelSpec struct {
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	Type                 string   `json:"type"`
	LocalIP              string   `json:"local_ip"`
	LocalPort            int      `json:"local_port"`
	RemotePort           int      `json:"remote_port,omitempty"`
	CustomDomains        []string `json:"custom_domains,omitempty"`
	Subdomain            string   `json:"subdomain,omitempty"`
	Locations            []string `json:"locations,omitempty"`
	HostHeaderRewrite    string   `json:"host_header_rewrite,omitempty"`
	HTTPUser             string   `json:"http_user,omitempty"`
	HTTPPassword         string   `json:"http_password,omitempty"`
	RouteByHTTPUser      string   `json:"route_by_http_user,omitempty"`
	Multiplexer          string   `json:"multiplexer,omitempty"`
	SecretKey            string   `json:"secret_key,omitempty"`
	AllowUsers           []string `json:"allow_users,omitempty"`
	ProxyProtocolVersion string   `json:"proxy_protocol_version,omitempty"`
	UseEncryption        bool     `json:"use_encryption,omitempty"`
	UseCompression       bool     `json:"use_compression,omitempty"`
	BandwidthLimit       string   `json:"bandwidth_limit,omitempty"`
}

type frpcNodeBundle struct {
	NodeID     string           `json:"node_id"`
	NodeName   string           `json:"node_name"`
	ServerAddr string           `json:"server_addr"`
	ServerPort int              `json:"server_port"`
	AuthToken  string           `json:"auth_token"`
	TLSForce   bool             `json:"tls_force"`
	Tunnels    []frpcTunnelSpec `json:"tunnels"`
}

type frpcConfigResponse struct {
	ClientID   string           `json:"client_id"`
	ClientName string           `json:"client_name"`
	ConfigHash string           `json:"config_hash"`
	Changed    bool             `json:"changed"`
	Nodes      []frpcNodeBundle `json:"nodes"`
}

func (s *Server) authFRPCClient(r *http.Request) (*store.FRPClient, error) {
	if s.Secrets == nil {
		return nil, fmt.Errorf("凭据密钥存储尚未初始化")
	}
	tok, ok := extractBearerToken(r)
	if !ok {
		return nil, fmt.Errorf("缺少有效的 Bearer 令牌")
	}
	c, err := s.Store.GetFRPClientByTokenHash(sha256HexString(tok))
	if err != nil {
		return nil, fmt.Errorf("客户端令牌无效")
	}
	plain, err := s.Secrets.Decrypt(c.TokenCiphertext, frpClientTokenAAD(c.ID))
	if err != nil || !constantTimeStringEqual(string(plain), tok) {
		return nil, fmt.Errorf("客户端令牌校验失败")
	}
	return c, nil
}

func (s *Server) buildFRPCClientConfig(client *store.FRPClient) (frpcConfigResponse, error) {
	resp := frpcConfigResponse{
		ClientID:   client.ID,
		ClientName: client.Name,
		Changed:    true,
		Nodes:      []frpcNodeBundle{},
	}
	if !client.Enabled {
		raw, _ := json.Marshal(resp.Nodes)
		resp.ConfigHash = sha256HexString(string(raw))
		return resp, nil
	}
	tunnels, err := s.Store.ListEnabledFRPTunnelsByClient(client.ID)
	if err != nil {
		return resp, err
	}
	nodes, err := s.Store.ListNodes()
	if err != nil {
		return resp, err
	}
	frpsConfigs, err := s.Store.ListFRPServerConfigs()
	if err != nil {
		return resp, err
	}
	nodeByID := make(map[string]*store.Node, len(nodes))
	for i := range nodes {
		nodeByID[nodes[i].ID] = &nodes[i]
	}
	frpsByNode := make(map[string]*store.FRPServerConfig, len(frpsConfigs))
	for _, cfg := range frpsConfigs {
		frpsByNode[cfg.NodeID] = cfg
	}

	order := make([]string, 0)
	grouped := make(map[string]*frpcNodeBundle)
	for _, t := range tunnels {
		n, ok := nodeByID[t.NodeID]
		if !ok {
			continue
		}
		frpsCfg, ok := frpsByNode[t.NodeID]
		if !ok || !frpsCfg.Enabled || frpsCfg.AuthTokenCiphertext == "" {
			continue
		}
		// Never generate client tunnel configs that the target agent's FRPS does not support.
		if err := tunnelSupportedByNodeFRPS(t, n.Name, frpsCfg); err != nil {
			continue
		}
		bundle, exists := grouped[n.ID]
		if !exists {
			if s.Secrets == nil {
				return resp, fmt.Errorf("凭据密钥存储尚未初始化")
			}
			authPlain, err := s.Secrets.Decrypt(frpsCfg.AuthTokenCiphertext, frpsTokenAAD(n.ID))
			if err != nil {
				return resp, fmt.Errorf("解密节点 %q 的 FRPS 认证令牌失败：%w", n.Name, err)
			}
			addr := s.frpsServerAddr(n, frpsCfg)
			if addr == "" {
				continue
			}
			bundle = &frpcNodeBundle{
				NodeID:     n.ID,
				NodeName:   n.Name,
				ServerAddr: addr,
				ServerPort: frpsCfg.BindPort,
				AuthToken:  string(authPlain),
				TLSForce:   frpsCfg.TLSForce,
				Tunnels:    []frpcTunnelSpec{},
			}
			grouped[n.ID] = bundle
			order = append(order, n.ID)
		}
		bundle.Tunnels = append(bundle.Tunnels, frpcTunnelSpec{
			ID:                   t.ID,
			Name:                 t.Name,
			Type:                 t.Type,
			LocalIP:              t.LocalIP,
			LocalPort:            t.LocalPort,
			RemotePort:           t.RemotePort,
			CustomDomains:        t.CustomDomains,
			Subdomain:            t.Subdomain,
			Locations:            t.Locations,
			HostHeaderRewrite:    t.HostHeaderRewrite,
			HTTPUser:             t.HTTPUser,
			HTTPPassword:         t.HTTPPassword,
			RouteByHTTPUser:      t.RouteByHTTPUser,
			Multiplexer:          t.Multiplexer,
			SecretKey:            t.SecretKey,
			AllowUsers:           t.AllowUsers,
			ProxyProtocolVersion: t.ProxyProtocolVersion,
			UseEncryption:        t.UseEncryption,
			UseCompression:       t.UseCompression,
			BandwidthLimit:       t.BandwidthLimit,
		})
	}
	for _, id := range order {
		resp.Nodes = append(resp.Nodes, *grouped[id])
	}
	raw, err := json.Marshal(resp.Nodes)
	if err != nil {
		return resp, err
	}
	resp.ConfigHash = sha256HexString(string(raw))
	return resp, nil
}

func (s *Server) handleFRPCConfig(w http.ResponseWriter, r *http.Request) {
	client, err := s.authFRPCClient(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	wantHash := strings.TrimSpace(r.URL.Query().Get("hash"))
	waitSec, _ := strconv.Atoi(r.URL.Query().Get("wait"))
	if waitSec > frpcMaxLongPollSec {
		waitSec = frpcMaxLongPollSec
	}

	resp, err := s.buildFRPCClientConfig(client)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if r.Method == http.MethodGet && wantHash != "" && resp.ConfigHash == wantHash && waitSec > 0 {
		ch := s.frpcWaitChannel(client.ID)
		timer := time.NewTimer(time.Duration(waitSec) * time.Second)
		select {
		case <-ch:
			timer.Stop()
			client, err = s.Store.GetFRPClient(client.ID)
			if err != nil {
				writeError(w, http.StatusUnauthorized, "客户端已删除")
				return
			}
			resp, err = s.buildFRPCClientConfig(client)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
		case <-timer.C:
		case <-r.Context().Done():
			timer.Stop()
			return
		}
	}

	w.Header().Set("X-Config-Hash", resp.ConfigHash)
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	if wantHash != "" && resp.ConfigHash == wantHash {
		writeJSON(w, http.StatusOK, frpcConfigResponse{
			ClientID:   resp.ClientID,
			ClientName: resp.ClientName,
			ConfigHash: resp.ConfigHash,
			Changed:    false,
		})
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleFRPCReport(w http.ResponseWriter, r *http.Request) {
	client, err := s.authFRPCClient(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	var req struct {
		CollectedAtUnix   int64                       `json:"collected_at_unix"`
		AppliedConfigHash string                      `json:"applied_config_hash"`
		Version           string                      `json:"version"`
		Hostname          string                      `json:"hostname"`
		OS                string                      `json:"os"`
		Arch              string                      `json:"arch"`
		LastError         string                      `json:"last_error"`
		Nodes             []store.FRPClientNodeStatus `json:"nodes"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	now := time.Now().Unix()
	if req.CollectedAtUnix <= 0 || req.CollectedAtUnix > now+frpcMaxClockSkew {
		req.CollectedAtUnix = now
	}
	if err := s.Store.UpdateFRPClientReport(
		client.ID,
		strings.TrimSpace(req.Hostname),
		strings.TrimSpace(req.OS),
		strings.TrimSpace(req.Arch),
		strings.TrimSpace(req.Version),
		strings.TrimSpace(req.AppliedConfigHash),
		strings.TrimSpace(req.LastError),
		clientIP(r),
		req.Nodes,
		req.CollectedAtUnix,
	); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
