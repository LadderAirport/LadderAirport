package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/ladderairport/panel/internal/store"
)

const (
	frpcWSSubprotocol    = "ladder-frpc.v1"
	frpcWSWriteTimeout   = 15 * time.Second
	frpcWSPingInterval   = 20 * time.Second
	frpcWSPingTimeout    = 10 * time.Second
	frpcWSMaxFrameBytes  = 4 << 20
	frpcUpgradeWaitLimit = 120 * time.Second
	frpcDefaultRepo      = "LadderAirport/LadderFrp"
	frpcReleaseCacheTTL  = 10 * time.Minute
)

type frpcWSMessage struct {
	Type          string               `json:"type"` // "config" | "report" | "upgrade" | "upgrade_result"
	Config        *frpcConfigResponse  `json:"config,omitempty"`
	Report        *frpcReportPayload   `json:"report,omitempty"`
	Upgrade       *frpcUpgradeRequest  `json:"upgrade,omitempty"`
	UpgradeResult *frpcUpgradeResult   `json:"upgrade_result,omitempty"`
}

type frpcReportPayload struct {
	CollectedAtUnix   int64                       `json:"collected_at_unix"`
	AppliedConfigHash string                      `json:"applied_config_hash"`
	Version           string                      `json:"version"`
	FRPVersion        string                      `json:"frp_version"`
	Hostname          string                      `json:"hostname"`
	OS                string                      `json:"os"`
	Arch              string                      `json:"arch"`
	LastError         string                      `json:"last_error"`
	Nodes             []store.FRPClientNodeStatus `json:"nodes"`
}

type frpcUpgradeRequest struct {
	RequestID   string `json:"request_id,omitempty"`
	Version     string `json:"version,omitempty"`
	Repo        string `json:"repo,omitempty"`
	DownloadURL string `json:"download_url,omitempty"`
	SHA256      string `json:"sha256,omitempty"`
}

type frpcUpgradeResult struct {
	RequestID       string `json:"request_id,omitempty"`
	Status          string `json:"status"` // downloading, applying, succeeded, failed
	Version         string `json:"version,omitempty"`
	PreviousVersion string `json:"previous_version,omitempty"`
	Message         string `json:"message,omitempty"`
}

type frpcWSSession struct {
	clientID  string
	tokenHash string
	conn      *websocket.Conn
	writeMu   sync.Mutex
	pushCh    chan struct{}
	cancel    context.CancelFunc

	upgradeMu      sync.Mutex
	upgradeWaiters map[string]chan frpcUpgradeResult
}

func (sess *frpcWSSession) triggerPush() {
	select {
	case sess.pushCh <- struct{}{}:
	default:
	}
}

func (sess *frpcWSSession) writeJSON(ctx context.Context, msg frpcWSMessage) error {
	raw, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	sess.writeMu.Lock()
	defer sess.writeMu.Unlock()
	writeCtx, cancel := context.WithTimeout(ctx, frpcWSWriteTimeout)
	defer cancel()
	return sess.conn.Write(writeCtx, websocket.MessageText, raw)
}

func (sess *frpcWSSession) registerUpgradeWaiter(reqID string) chan frpcUpgradeResult {
	sess.upgradeMu.Lock()
	defer sess.upgradeMu.Unlock()
	if sess.upgradeWaiters == nil {
		sess.upgradeWaiters = make(map[string]chan frpcUpgradeResult)
	}
	ch := make(chan frpcUpgradeResult, 4)
	sess.upgradeWaiters[reqID] = ch
	return ch
}

func (sess *frpcWSSession) unregisterUpgradeWaiter(reqID string) {
	sess.upgradeMu.Lock()
	defer sess.upgradeMu.Unlock()
	delete(sess.upgradeWaiters, reqID)
}

func (sess *frpcWSSession) deliverUpgradeResult(res frpcUpgradeResult) {
	sess.upgradeMu.Lock()
	ch := sess.upgradeWaiters[res.RequestID]
	sess.upgradeMu.Unlock()
	if ch == nil {
		return
	}
	select {
	case ch <- res:
	default:
	}
}

func (sess *frpcWSSession) closeUpgradeWaiters() {
	sess.upgradeMu.Lock()
	defer sess.upgradeMu.Unlock()
	for id, ch := range sess.upgradeWaiters {
		close(ch)
		delete(sess.upgradeWaiters, id)
	}
}

func (s *Server) registerFRPCSession(sess *frpcWSSession) {
	s.frpcNotifyMu.Lock()
	if s.frpcSessions == nil {
		s.frpcSessions = make(map[string]*frpcWSSession)
	}
	old := s.frpcSessions[sess.clientID]
	s.frpcSessions[sess.clientID] = sess
	s.frpcNotifyMu.Unlock()

	if old != nil && old != sess {
		old.cancel()
		_ = old.conn.Close(websocket.StatusNormalClosure, "客户端已建立新连接")
	}
}

func (s *Server) unregisterFRPCSession(sess *frpcWSSession) bool {
	s.frpcNotifyMu.Lock()
	defer s.frpcNotifyMu.Unlock()
	if s.frpcSessions[sess.clientID] == sess {
		delete(s.frpcSessions, sess.clientID)
		return true
	}
	return false
}

func (s *Server) activeFRPCSession(clientID string) *frpcWSSession {
	s.frpcNotifyMu.Lock()
	defer s.frpcNotifyMu.Unlock()
	return s.frpcSessions[clientID]
}

// handleFRPCWS upgrades an authenticated ladder-frpc connection to a persistent
// WebSocket. Panel immediately pushes the client's tunnel configuration and
// re-pushes on any tunnel/node change; the client pushes periodic reports over
// the same socket. Disconnect marks the client offline immediately.
func (s *Server) handleFRPCWS(w http.ResponseWriter, r *http.Request) {
	client, err := s.authFRPCClient(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		Subprotocols: []string{frpcWSSubprotocol},
	})
	if err != nil {
		return
	}
	if conn.Subprotocol() != frpcWSSubprotocol {
		_ = conn.Close(websocket.StatusPolicyViolation, "子协议不匹配")
		return
	}
	conn.SetReadLimit(frpcWSMaxFrameBytes)

	remoteIP := clientIP(r)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	sess := &frpcWSSession{
		clientID:  client.ID,
		tokenHash: client.TokenHash,
		conn:      conn,
		pushCh:    make(chan struct{}, 1),
		cancel:    cancel,
	}
	s.registerFRPCSession(sess)
	defer func() {
		sess.closeUpgradeWaiters()
		if s.unregisterFRPCSession(sess) {
			_ = s.Store.MarkFRPClientOffline(client.ID)
		}
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}()

	// Push initial configuration immediately upon connect.
	lastSentHash := ""
	if cfg, err := s.buildFRPCClientConfig(client); err == nil {
		if err := sess.writeJSON(ctx, frpcWSMessage{Type: "config", Config: &cfg}); err != nil {
			return
		}
		lastSentHash = cfg.ConfigHash
	}

	// Background push + keepalive ping loop.
	go func() {
		pingTicker := time.NewTicker(frpcWSPingInterval)
		defer pingTicker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-sess.pushCh:
				latest, err := s.Store.GetFRPClient(sess.clientID)
				if err != nil || latest.TokenHash != sess.tokenHash {
					cancel()
					_ = conn.Close(websocket.StatusPolicyViolation, "客户端凭据已失效")
					return
				}
				cfg, err := s.buildFRPCClientConfig(latest)
				if err != nil {
					continue
				}
				if cfg.ConfigHash == lastSentHash {
					continue
				}
				if err := sess.writeJSON(ctx, frpcWSMessage{Type: "config", Config: &cfg}); err != nil {
					cancel()
					return
				}
				lastSentHash = cfg.ConfigHash
			case <-pingTicker.C:
				pingCtx, pingCancel := context.WithTimeout(ctx, frpcWSPingTimeout)
				err := conn.Ping(pingCtx)
				pingCancel()
				if err != nil {
					cancel()
					return
				}
			}
		}
	}()

	// Read loop for inbound client report & upgrade_result frames.
	for {
		msgType, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if msgType != websocket.MessageText && msgType != websocket.MessageBinary {
			continue
		}
		var env frpcWSMessage
		if err := json.Unmarshal(data, &env); err != nil {
			continue
		}
		switch env.Type {
		case "report":
			if env.Report != nil {
				_ = s.applyFRPCReport(sess.clientID, *env.Report, remoteIP)
			}
		case "upgrade_result":
			if env.UpgradeResult != nil {
				sess.deliverUpgradeResult(*env.UpgradeResult)
			}
		}
	}
}

func (s *Server) applyFRPCReport(clientID string, req frpcReportPayload, remoteIP string) error {
	now := time.Now().Unix()
	if req.CollectedAtUnix <= 0 || req.CollectedAtUnix > now+frpcMaxClockSkew {
		req.CollectedAtUnix = now
	}
	return s.Store.UpdateFRPClientReport(
		clientID,
		strings.TrimSpace(req.Hostname),
		strings.TrimSpace(req.OS),
		strings.TrimSpace(req.Arch),
		strings.TrimSpace(req.Version),
		strings.TrimSpace(req.FRPVersion),
		strings.TrimSpace(req.AppliedConfigHash),
		strings.TrimSpace(req.LastError),
		remoteIP,
		req.Nodes,
		req.CollectedAtUnix,
	)
}

// handleUpgradeFRPClient pushes a remote smooth-upgrade command over the
// client's active WebSocket connection and waits for preparation/handoff result.
func (s *Server) handleUpgradeFRPClient(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	client, err := s.Store.GetFRPClient(id)
	if err != nil {
		status := http.StatusInternalServerError
		if isNotFound(err) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	var req frpcUpgradeRequest
	if r.Body != nil && r.ContentLength != 0 {
		if err := decodeJSON(w, r, &req); err != nil {
			writeDecodeError(w, err)
			return
		}
	}
	req.Version = strings.TrimSpace(req.Version)
	req.Repo = strings.TrimSpace(req.Repo)
	req.DownloadURL = strings.TrimSpace(req.DownloadURL)
	req.SHA256 = strings.TrimSpace(req.SHA256)
	if req.DownloadURL != "" && req.SHA256 == "" {
		writeError(w, http.StatusBadRequest, "自定义下载地址必须同时提供 SHA256 校验值")
		return
	}
	if req.Repo == "" {
		req.Repo = frpcDefaultRepo
	}
	if req.Version == "" {
		req.Version = "latest"
	}

	sess := s.activeFRPCSession(id)
	if sess == nil {
		writeError(w, http.StatusConflict, fmt.Sprintf("客户端 %q 当前未通过 WebSocket 在线连接，无法远程升级", client.Name))
		return
	}

	req.RequestID = uuid.NewString()
	ch := sess.registerUpgradeWaiter(req.RequestID)
	defer sess.unregisterUpgradeWaiter(req.RequestID)

	if err := sess.writeJSON(r.Context(), frpcWSMessage{
		Type:    "upgrade",
		Upgrade: &req,
	}); err != nil {
		writeError(w, http.StatusBadGateway, fmt.Sprintf("发送升级指令失败：%v", err))
		return
	}

	waitTimer := time.NewTimer(frpcUpgradeWaitLimit)
	defer waitTimer.Stop()

	for {
		select {
		case res, ok := <-ch:
			if !ok {
				writeJSON(w, http.StatusOK, map[string]any{
					"ok":               true,
					"status":           "restarting",
					"version":          req.Version,
					"previous_version": client.Version,
					"message":          "客户端连接已断开，正在重启切换新版本",
				})
				return
			}
			if res.Status == "downloading" {
				continue
			}
			if res.Status == "failed" {
				writeError(w, http.StatusBadGateway, fmt.Sprintf("客户端升级失败：%s", res.Message))
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":               true,
				"status":           res.Status,
				"version":          res.Version,
				"previous_version": res.PreviousVersion,
				"message":          res.Message,
			})
			return
		case <-waitTimer.C:
			writeError(w, http.StatusGatewayTimeout, "等待客户端下载校验升级包超时")
			return
		case <-r.Context().Done():
			return
		}
	}
}

type frpcLatestReleaseCache struct {
	version   string
	htmlURL   string
	fetchedAt time.Time
}

func (s *Server) handleGetFRPLatestRelease(w http.ResponseWriter, r *http.Request) {
	s.frpcLatestMu.Lock()
	cached := s.frpcLatest
	s.frpcLatestMu.Unlock()

	if cached != nil && time.Since(cached.fetchedAt) < frpcReleaseCacheTTL {
		writeJSON(w, http.StatusOK, map[string]any{
			"repo":     frpcDefaultRepo,
			"version":  cached.version,
			"html_url": cached.htmlURL,
		})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.github.com/repos/"+frpcDefaultRepo+"/releases/latest", nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "ladder-airport-panel")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"repo":     frpcDefaultRepo,
			"version":  "",
			"html_url": "",
			"error":    err.Error(),
		})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeJSON(w, http.StatusOK, map[string]any{
			"repo":     frpcDefaultRepo,
			"version":  "",
			"html_url": "",
			"error":    fmt.Sprintf("HTTP %d", resp.StatusCode),
		})
		return
	}
	var rel struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"repo":     frpcDefaultRepo,
			"version":  "",
			"html_url": "",
			"error":    err.Error(),
		})
		return
	}
	entry := &frpcLatestReleaseCache{
		version:   strings.TrimSpace(rel.TagName),
		htmlURL:   strings.TrimSpace(rel.HTMLURL),
		fetchedAt: time.Now(),
	}
	s.frpcLatestMu.Lock()
	s.frpcLatest = entry
	s.frpcLatestMu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"repo":     frpcDefaultRepo,
		"version":  entry.version,
		"html_url": entry.htmlURL,
	})
}
