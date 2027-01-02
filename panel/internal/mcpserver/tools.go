package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/ladderairport/panel/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// toolDef is one registered tool. register adds it to an mcp.Server; the
// typed handler is bound there so the SDK infers the input schema.
type toolDef struct {
	name     string
	scope    string
	register func(s *Server, srv *mcp.Server)
}

// readTool defines a read-scope tool. fn returns the structured result and
// the audit target (usually the resource ID, may be empty).
func readTool[In any](name, title, desc string, fn func(ctx context.Context, s *Server, in In) (any, string, error)) toolDef {
	return toolDef{
		name:  name,
		scope: store.ScopeRead,
		register: func(s *Server, srv *mcp.Server) {
			mcp.AddTool(srv, &mcp.Tool{
				Name:        name,
				Title:       title,
				Description: desc,
				Annotations: &mcp.ToolAnnotations{Title: title, ReadOnlyHint: true, OpenWorldHint: new(false)},
			}, func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, any, error) {
				return s.run(ctx, req, name, true, in, func(ctx context.Context) (any, string, error) {
					return fn(ctx, s, in)
				})
			})
		},
	}
}

// run applies rate limiting, result post-processing, the leak check and
// auditing around a tool body.
func (s *Server) run(ctx context.Context, req *mcp.CallToolRequest, name string, readOnly bool, in any,
	body func(context.Context) (any, string, error)) (*mcp.CallToolResult, any, error) {
	tok := tokenFromRequest(req)
	if tok == nil {
		return nil, nil, errors.New("未通过身份认证")
	}
	args := string(mustJSON(in))
	if !s.limiter.allow(tok.ID) {
		s.audit.record(auditEntry{token: tok, tool: name, readOnly: readOnly, outcome: "denied", detail: "调用过于频繁"})
		return nil, nil, errors.New("调用过于频繁，请稍后再试")
	}
	out, target, err := body(ctx)
	if err != nil {
		s.audit.record(auditEntry{token: tok, tool: name, readOnly: readOnly, target: target, outcome: "error", detail: args + " → " + err.Error()})
		return nil, nil, err
	}
	out = humanizeTimes(out)
	if what := leakCheck(mustJSON(out), s.knownSecrets()); what != "" {
		log.Printf("MCP 工具 %s 的结果中检测到%s，已拒绝返回", name, what)
		s.audit.record(auditEntry{token: tok, tool: name, readOnly: readOnly, target: target, outcome: "error", detail: "结果中检测到" + what + "，已拒绝返回"})
		return nil, nil, fmt.Errorf("结果中检测到疑似%s，已拒绝返回；这是面板的缺陷，请反馈", what)
	}
	s.audit.record(auditEntry{token: tok, tool: name, readOnly: readOnly, target: target, outcome: "ok", detail: args})
	return nil, out, nil
}

func (s *Server) tools() []toolDef { return readTools() }

func (s *Server) registerTools(srv *mcp.Server, tok *store.APIToken) {
	for _, t := range s.tools() {
		if tok.HasScope(t.scope) {
			t.register(s, srv)
		}
	}
}

// --- backend helpers ---

// apiError carries the REST handler's message, which is already user-facing
// Chinese text.
type apiError struct {
	status int
	msg    string
}

func (e *apiError) Error() string { return e.msg }

func (s *Server) getJSON(ctx context.Context, path string, q url.Values, out any) error {
	status, body, err := s.cfg.Backend.API(ctx, http.MethodGet, "/api/v1"+path, q)
	if err != nil {
		return err
	}
	if status != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		msg := strings.TrimSpace(string(body))
		if json.Unmarshal(body, &e) == nil && e.Error != "" {
			msg = e.Error
		}
		if msg == "" {
			msg = http.StatusText(status)
		}
		return &apiError{status: status, msg: msg}
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	return dec.Decode(out)
}

func (s *Server) getList(ctx context.Context, path string, q url.Values) ([]obj, error) {
	var out []obj
	if err := s.getJSON(ctx, path, q, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Server) getObj(ctx context.Context, path string, q url.Values) (obj, error) {
	var out obj
	if err := s.getJSON(ctx, path, q, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// knownSecrets lists credential values stored by the panel, for the leak
// check. Cached briefly: a tool call should not cost a full table scan.
func (s *Server) knownSecrets() []string {
	s.secretsMu.Lock()
	defer s.secretsMu.Unlock()
	if time.Since(s.secretsAt) < 30*time.Second {
		return s.secrets
	}
	var out []string
	st := s.cfg.Store
	if st == nil {
		return nil
	}
	if nodes, err := st.ListNodes(); err == nil {
		for _, n := range nodes {
			out = append(out, n.Token)
		}
	}
	if subs, err := st.ListSubscriptions(); err == nil {
		for _, sub := range subs {
			out = append(out, sub.Token)
		}
	}
	if inbounds, err := st.ListInbounds(); err == nil {
		for _, in := range inbounds {
			for _, k := range []string{"password", "uuid", "private_key", "short_id"} {
				if v, ok := in.Params[k].(string); ok {
					out = append(out, v)
				}
			}
		}
	}
	s.secrets, s.secretsAt = out, time.Now()
	return out
}

type secretCache struct {
	secretsMu sync.Mutex
	secrets   []string
	secretsAt time.Time
}

func toInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case json.Number:
		i, err := n.Int64()
		return i, err == nil
	case float64:
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	}
	return 0, false
}

func str(m obj, k string) string {
	s, _ := m[k].(string)
	return s
}
