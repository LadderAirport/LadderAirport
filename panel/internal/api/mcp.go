package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"time"

	"github.com/ladderairport/panel/internal/mcpserver"
	"github.com/ladderairport/panel/internal/store"
	"github.com/ladderairport/panel/internal/version"
)

// mcpBackend lets the MCP layer reach the admin API in process. The mux is
// the bare route table, without the session middleware: the MCP handler has
// already authenticated the API token.
type mcpBackend struct {
	s   *Server
	mux http.Handler
}

func (b *mcpBackend) API(ctx context.Context, method, path string, query url.Values) (int, []byte, error) {
	target := path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	req := httptest.NewRequestWithContext(ctx, method, target, nil)
	req.RemoteAddr = "127.0.0.1:0"
	rec := httptest.NewRecorder()
	b.mux.ServeHTTP(rec, req)
	body, err := io.ReadAll(rec.Result().Body)
	if err != nil {
		return 0, nil, err
	}
	return rec.Code, body, nil
}

func (b *mcpBackend) NodeLogs(ctx context.Context, nodeID string, tail int, follow time.Duration) ([]mcpserver.LogLine, error) {
	node, err := b.s.Store.GetNode(nodeID)
	if err != nil {
		return nil, err
	}
	client, live, err := b.s.liveClientFor(ctx, node)
	if err != nil {
		return nil, fmt.Errorf("连接节点失败：%w", err)
	}
	if !live {
		return nil, errors.New(errUplinkNoLiveRPC)
	}
	defer func() { _ = client.Close() }()

	// The agent streams its buffered tail first and then live lines, with no
	// marker between the two. Collect for a short grace period (enough for the
	// backlog) plus the requested follow window.
	sctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond+follow)
	defer cancel()
	stream, err := client.StreamLogs(sctx, "", int32(tail))
	if err != nil {
		return nil, err
	}
	var out []mcpserver.LogLine
	for {
		line, err := stream.Recv()
		if err != nil {
			if len(out) == 0 && sctx.Err() == nil && !errors.Is(err, io.EOF) {
				return nil, err
			}
			return out, nil
		}
		source := line.GetSource()
		if source == "" {
			source = "agent"
		}
		out = append(out, mcpserver.LogLine{
			TsUnixMs: line.GetTsUnixMs(),
			Level:    line.GetLevel(),
			Source:   source,
			Message:  line.GetMessage(),
		})
	}
}

// mcpGuard reuses the login backoff for failed API token attempts.
type mcpGuard struct{ s *Server }

func (g mcpGuard) LockedFor(ip string) time.Duration { return g.s.loginLockedFor(ip) }
func (g mcpGuard) Fail(ip string)                    { g.s.recordLoginFailure(ip) }
func (g mcpGuard) Clear(ip string)                   { g.s.clearLoginFailures(ip) }
func (g mcpGuard) ClientIP(r *http.Request) string   { return clientIP(r) }

func (s *Server) mountMCP(mux *http.ServeMux) {
	mux.Handle("/mcp", mcpserver.New(mcpserver.Config{
		Store:   s.Store,
		Backend: &mcpBackend{s: s, mux: mux},
		Guard:   mcpGuard{s: s},
		Version: version.Version,
	}))
}

// --- API token management (admin session) ---

func (s *Server) handleListAPITokens(w http.ResponseWriter, _ *http.Request) {
	tokens, err := s.Store.ListAPITokens()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, tokens)
}

type createAPITokenRequest struct {
	Name          string   `json:"name"`
	Scopes        []string `json:"scopes"`
	ExpiresInDays int      `json:"expires_in_days"`
}

// mcpImplementedScopes are the scopes that have tools today. Granting a
// scope with no tools would only widen a future token silently.
var mcpImplementedScopes = []string{store.ScopeRead}

func (s *Server) handleCreateAPIToken(w http.ResponseWriter, r *http.Request) {
	var req createAPITokenRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeDecodeError(w, err)
		return
	}
	for _, scope := range req.Scopes {
		allowed := false
		for _, ok := range mcpImplementedScopes {
			allowed = allowed || scope == ok
		}
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("暂不支持的令牌权限：%q（目前只提供只读权限）", scope))
			return
		}
	}
	if req.ExpiresInDays < 0 || req.ExpiresInDays > 3650 {
		writeError(w, http.StatusBadRequest, "有效期必须在 0 到 3650 天之间（0 表示不过期）")
		return
	}
	var expires int64
	if req.ExpiresInDays > 0 {
		expires = time.Now().Add(time.Duration(req.ExpiresInDays) * 24 * time.Hour).Unix()
	}
	tok, plaintext, err := s.Store.CreateAPIToken(req.Name, req.Scopes, expires)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"token": tok, "plaintext": plaintext})
}

func (s *Server) handleRevokeAPIToken(w http.ResponseWriter, r *http.Request) {
	if err := s.Store.RevokeAPIToken(pathID(r)); err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
