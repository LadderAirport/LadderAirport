package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/ladderairport/panel/internal/store"
)

const (
	frpcWSSubprotocol   = "ladder-frpc.v1"
	frpcWSWriteTimeout  = 15 * time.Second
	frpcWSPingInterval  = 20 * time.Second
	frpcWSPingTimeout   = 10 * time.Second
	frpcWSMaxFrameBytes = 4 << 20
)

type frpcWSMessage struct {
	Type   string              `json:"type"` // "config" | "report"
	Config *frpcConfigResponse `json:"config,omitempty"`
	Report *frpcReportPayload  `json:"report,omitempty"`
}

type frpcReportPayload struct {
	CollectedAtUnix   int64                       `json:"collected_at_unix"`
	AppliedConfigHash string                      `json:"applied_config_hash"`
	Version           string                      `json:"version"`
	Hostname          string                      `json:"hostname"`
	OS                string                      `json:"os"`
	Arch              string                      `json:"arch"`
	LastError         string                      `json:"last_error"`
	Nodes             []store.FRPClientNodeStatus `json:"nodes"`
}

type frpcWSSession struct {
	clientID  string
	tokenHash string
	conn      *websocket.Conn
	writeMu   sync.Mutex
	pushCh    chan struct{}
	cancel    context.CancelFunc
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
					// Client deleted or token rotated -> terminate socket immediately.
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

	// Read loop for inbound client report frames.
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
		if env.Type == "report" && env.Report != nil {
			s.applyFRPCReport(sess.clientID, *env.Report, remoteIP)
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
		strings.TrimSpace(req.AppliedConfigHash),
		strings.TrimSpace(req.LastError),
		remoteIP,
		req.Nodes,
		req.CollectedAtUnix,
	)
}
