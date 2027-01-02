package mcpserver

import (
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/ladderairport/panel/internal/store"
	"golang.org/x/time/rate"
)

const (
	auditActorPrefix = "mcp:"
	auditWindow      = time.Minute
	auditDetailMax   = 512
)

// auditor writes one automation audit row per tool call, except that
// successful read calls are coalesced to one row per token and tool per
// minute; the next row carries the count of calls it absorbed.
type auditor struct {
	store *store.Store
	mu    sync.Mutex
	// windows tracks coalesced reads by token ID + tool.
	windows map[string]*auditWindowState
}

type auditWindowState struct {
	start   time.Time
	skipped int
}

func newAuditor(st *store.Store) *auditor {
	return &auditor{store: st, windows: map[string]*auditWindowState{}}
}

type auditEntry struct {
	token    *store.APIToken
	tool     string
	readOnly bool
	target   string
	outcome  string // ok | error | denied
	detail   string
}

func (a *auditor) record(e auditEntry) {
	if a.store == nil || e.token == nil {
		return
	}
	detail := e.detail
	if e.readOnly && e.outcome == "ok" {
		key := e.token.ID + "\x00" + e.tool
		now := time.Now()
		a.mu.Lock()
		w := a.windows[key]
		if w != nil && now.Sub(w.start) < auditWindow {
			w.skipped++
			a.mu.Unlock()
			return
		}
		if w != nil && w.skipped > 0 {
			detail = fmt.Sprintf("（上一分钟内另有 %d 次相同调用）%s", w.skipped, detail)
		}
		a.windows[key] = &auditWindowState{start: now}
		a.mu.Unlock()
	}
	if r := []rune(detail); len(r) > auditDetailMax {
		detail = string(r[:auditDetailMax]) + "…"
	}
	if err := a.store.AddAutomationAudit(&store.AutomationAuditLog{
		Action:     "mcp." + e.tool,
		TargetType: "mcp",
		TargetID:   e.target,
		Actor:      auditActorPrefix + e.token.Name,
		Outcome:    e.outcome,
		Detail:     detail,
	}); err != nil {
		log.Printf("记录 MCP 审计失败：%v", err)
	}
}

// limiter is a per-token token bucket.
type limiter struct {
	mu      sync.Mutex
	buckets map[string]*rate.Limiter
}

const (
	rateReadPerMinute = 120
	rateBurst         = 30
)

func newLimiter() *limiter { return &limiter{buckets: map[string]*rate.Limiter{}} }

func (l *limiter) allow(tokenID string) bool {
	l.mu.Lock()
	b := l.buckets[tokenID]
	if b == nil {
		b = rate.NewLimiter(rate.Limit(float64(rateReadPerMinute)/60), rateBurst)
		l.buckets[tokenID] = b
	}
	l.mu.Unlock()
	return b.Allow()
}
