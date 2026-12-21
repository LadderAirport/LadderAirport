package subscription

import (
	"net/http"
	"testing"
	"time"
)

func TestParseResponseMeta(t *testing.T) {
	h := http.Header{}
	h.Set("Subscription-Userinfo", "upload=1073741824; download=2147483648; total=107374182400; expire=1798761600")
	h.Set("Profile-Web-Page-Url", "https://example.com/dashboard")

	meta := ParseResponseMeta(h)
	if meta.TrafficUsedBytes != 3221225472 {
		t.Fatalf("TrafficUsedBytes = %d, want 3221225472", meta.TrafficUsedBytes)
	}
	if meta.TrafficTotalBytes != 107374182400 {
		t.Fatalf("TrafficTotalBytes = %d, want 107374182400", meta.TrafficTotalBytes)
	}
	if meta.ExpireAtUnix != 1798761600 {
		t.Fatalf("ExpireAtUnix = %d, want 1798761600", meta.ExpireAtUnix)
	}
	if meta.WebsiteURL != "https://example.com/dashboard" {
		t.Fatalf("WebsiteURL = %q, want https://example.com/dashboard", meta.WebsiteURL)
	}

	// Reject non-http(s) website URLs.
	bad := http.Header{}
	bad.Set("Profile-Web-Page-Url", "javascript:alert(1)")
	if got := ParseResponseMeta(bad).WebsiteURL; got != "" {
		t.Fatalf("expected empty WebsiteURL for javascript scheme, got %q", got)
	}
}

func TestEnrichMetaFromEndpointsFallback(t *testing.T) {
	eps := []ProxyEndpoint{
		{Name: "剩余流量：18.81 GB"},
		{Name: "套餐到期：2027-01-15"},
		{Name: "香港-01"},
	}
	meta := EnrichMetaFromEndpoints(ExternalSourceMeta{}, eps)
	loc := time.FixedZone("CST", 8*3600)
	wantExpire := time.Date(2027, 1, 15, 23, 59, 59, 0, loc).Unix()
	if meta.ExpireAtUnix != wantExpire {
		t.Fatalf("ExpireAtUnix = %d, want %d", meta.ExpireAtUnix, wantExpire)
	}
	if meta.TrafficTotalBytes <= 0 {
		t.Fatalf("expected positive TrafficTotalBytes, got %d", meta.TrafficTotalBytes)
	}

	// Header values must take precedence over endpoint names.
	preset := ExternalSourceMeta{
		ExpireAtUnix:      1800000000,
		TrafficTotalBytes: 500 * 1024 * 1024 * 1024,
		TrafficUsedBytes:  100 * 1024 * 1024 * 1024,
	}
	kept := EnrichMetaFromEndpoints(preset, eps)
	if kept != preset {
		t.Fatalf("preset meta was overwritten: got %+v, want %+v", kept, preset)
	}
}
