package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ladderairport/panel/internal/store"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type tokenKey struct{}

func tokenFromContext(ctx context.Context) *store.APIToken {
	t, _ := ctx.Value(tokenKey{}).(*store.APIToken)
	return t
}

// tokenFromRequest recovers the caller inside a tool handler.
func tokenFromRequest(req *mcp.CallToolRequest) *store.APIToken {
	if req == nil || req.Extra == nil || req.Extra.TokenInfo == nil {
		return nil
	}
	t, _ := req.Extra.TokenInfo.Extra["token"].(*store.APIToken)
	return t
}

func scopeKey(t *store.APIToken) string {
	scopes := slices.Clone(t.Scopes)
	slices.Sort(scopes)
	return strings.Join(scopes, ",")
}

// authenticate resolves the bearer token with Chinese errors and per-IP
// backoff before the SDK's bearer middleware runs.
func (s *Server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip := s.cfg.Guard.ClientIP(r)
		if remaining := s.cfg.Guard.LockedFor(ip); remaining > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(int(remaining.Seconds())+1))
			writeHTTPError(w, http.StatusTooManyRequests, "令牌验证失败次数过多，请稍后再试")
			return
		}
		raw, ok := bearer(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", `Bearer realm="ladder-airport"`)
			writeHTTPError(w, http.StatusUnauthorized, "缺少 API 令牌：请在请求头中携带 Authorization: Bearer <令牌>")
			return
		}
		tok, err := s.cfg.Store.AuthenticateAPIToken(raw, ip)
		if err != nil {
			if errors.Is(err, store.ErrAPITokenInvalid) {
				s.cfg.Guard.Fail(ip)
				w.Header().Set("WWW-Authenticate", `Bearer realm="ladder-airport", error="invalid_token"`)
				writeHTTPError(w, http.StatusUnauthorized, err.Error())
				return
			}
			writeHTTPError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.cfg.Guard.Clear(ip)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), tokenKey{}, tok)))
	})
}

// verify hands the already-resolved token to the SDK so tool handlers see
// it in req.Extra.TokenInfo.
func (s *Server) verify(ctx context.Context, _ string, r *http.Request) (*auth.TokenInfo, error) {
	tok := tokenFromContext(r.Context())
	if tok == nil {
		return nil, auth.ErrInvalidToken
	}
	info := &auth.TokenInfo{Scopes: tok.Scopes, UserID: tok.ID, Extra: map[string]any{"token": tok}}
	if tok.ExpiresAtUnix != 0 {
		info.Expiration = time.Unix(tok.ExpiresAtUnix, 0)
	}
	return info, nil
}

func bearer(r *http.Request) (string, bool) {
	fields := strings.Fields(r.Header.Get("Authorization"))
	if len(fields) != 2 || !strings.EqualFold(fields[0], "Bearer") || fields[1] == "" {
		return "", false
	}
	return fields[1], true
}

func writeHTTPError(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
