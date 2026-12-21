package subscription

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ladderairport/panel/internal/store"
)

type memSourceStore struct {
	sources map[string]*store.ExternalSource
}

func (m *memSourceStore) GetExternalSource(id string) (*store.ExternalSource, error) {
	s, ok := m.sources[id]
	if !ok {
		return nil, context.DeadlineExceeded
	}
	cp := *s
	return &cp, nil
}

func (m *memSourceStore) ListExternalSources() ([]store.ExternalSource, error) {
	out := make([]store.ExternalSource, 0, len(m.sources))
	for _, s := range m.sources {
		cp := *s
		cp.CachedBody = ""
		out = append(out, cp)
	}
	return out, nil
}

func (m *memSourceStore) SaveExternalSourceCache(id, body, contentType string, proxyCount int, fetchUnix, successUnix int64, lastErr string) error {
	s, ok := m.sources[id]
	if !ok {
		return nil
	}
	s.CachedBody = body
	s.ContentType = contentType
	s.CachedProxyCount = proxyCount
	s.LastFetchUnix = fetchUnix
	s.LastSuccessUnix = successUnix
	s.LastError = lastErr
	return nil
}

func TestExternalSourceManualRefreshOnly(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		_, _ = w.Write([]byte("ss://YWVzLTI1Ni1nY206cGFzcw@1.2.3.4:8388#NewNode"))
	}))
	defer srv.Close()

	cachedBody := "ss://YWVzLTI1Ni1nY206cGFzcw@5.6.7.8:8388#CachedNode"
	st := &memSourceStore{
		sources: map[string]*store.ExternalSource{
			"manual-cached": {
				ID:                 "manual-cached",
				Name:               "AirportA",
				URL:                srv.URL,
				Enabled:            true,
				RefreshIntervalSec: 0,
				CachedBody:         cachedBody,
				ContentType:        "share_links",
				CachedProxyCount:   1,
				LastSuccessUnix:    1, // very old, would be stale if auto-refresh were on
			},
			"manual-empty": {
				ID:                 "manual-empty",
				Name:               "AirportB",
				URL:                srv.URL,
				Enabled:            true,
				RefreshIntervalSec: 0,
			},
			"disabled-auto": {
				ID:                 "disabled-auto",
				Name:               "AirportC",
				URL:                srv.URL,
				Enabled:            false,
				RefreshIntervalSec: 60,
				CachedBody:         cachedBody,
				LastSuccessUnix:    time.Now().Unix(),
			},
		},
	}

	agg := NewAggregator(st)

	// Background refreshDue must not attempt a fetch for refresh_interval_sec=0 or disabled sources.
	agg.refreshDue(context.Background())
	if st.sources["manual-cached"].LastFetchUnix != 0 || st.sources["manual-empty"].LastFetchUnix != 0 || st.sources["disabled-auto"].LastFetchUnix != 0 {
		t.Fatalf("expected no background fetches, got LastFetchUnix: cached=%d empty=%d disabled=%d",
			st.sources["manual-cached"].LastFetchUnix,
			st.sources["manual-empty"].LastFetchUnix,
			st.sources["disabled-auto"].LastFetchUnix)
	}

	// EndpointsForSources serves cached body for manual-cached, warns for manual-empty, skips disabled-auto.
	eps, warnings := agg.EndpointsForSources(context.Background(), []store.ExternalSource{
		*st.sources["manual-cached"],
		*st.sources["manual-empty"],
		*st.sources["disabled-auto"],
	})
	if hits.Load() != 0 || st.sources["manual-cached"].LastFetchUnix != 0 || st.sources["manual-empty"].LastFetchUnix != 0 {
		t.Fatalf("expected no fetches during EndpointsForSources")
	}
	if len(eps) != 1 || eps[0].Name != "AirportA-CachedNode" {
		t.Fatalf("unexpected endpoints: %+v", eps)
	}
	if len(warnings) != 1 {
		t.Fatalf("expected 1 warning for manual-empty, got %v", warnings)
	}

	// Manual RefreshSource still attempts fetch on demand (updating LastFetchUnix even if SSRF-blocked).
	_ = agg.RefreshSource(context.Background(), "manual-cached")
	if st.sources["manual-cached"].LastFetchUnix == 0 {
		t.Fatalf("expected manual RefreshSource to attempt fetch and record LastFetchUnix")
	}
}
