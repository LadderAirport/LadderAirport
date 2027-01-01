package api

import (
	"net/http/httptest"
	"testing"

	"github.com/ladderairport/panel/internal/store"
)

func TestSubFilenameUsesSubscriptionName(t *testing.T) {
	cases := []struct {
		name, format, want string
	}{
		{"香港主力", "clash", "香港主力"},
		{"My Sub", "singbox", "My-Sub.json"},
		{"V2Ray Sub", "v2ray", "V2Ray-Sub.txt"},
		{"a/b:c", "clash", "abc"},
		{"", "clash", "subscription"},
		{"  spaced  name  ", "singbox", "spaced-name.json"},
	}
	for _, tc := range cases {
		got := subFilename(&store.Subscription{Name: tc.name}, tc.format)
		if got != tc.want {
			t.Fatalf("name=%q format=%q got %q want %q", tc.name, tc.format, got, tc.want)
		}
	}
}

func TestDetectFormat(t *testing.T) {
	cases := []struct {
		urlStr string
		ua     string
		want   string
	}{
		{"http://example.com/sub/token?flag=clash", "", "clash"},
		{"http://example.com/sub/token?flag=singbox", "", "singbox"},
		{"http://example.com/sub/token?format=v2ray", "", "v2ray"},
		{"http://example.com/sub/token?clash=1", "", "clash"},
		{"http://example.com/sub/token", "ClashMeta/v1.18.0", "clash"},
		{"http://example.com/sub/token", "sing-box 1.9.0", "singbox"},
		{"http://example.com/sub/token", "v2rayN/6.23", "v2ray"},
		{"http://example.com/sub/token", "Shadowrocket/2.2.0", "v2ray"},
		{"http://example.com/sub/token", "Mozilla/5.0", "v2ray"},
	}

	for _, tc := range cases {
		req := httptest.NewRequest("GET", tc.urlStr, nil)
		if tc.ua != "" {
			req.Header.Set("User-Agent", tc.ua)
		}
		got := subscriptionFormat(req, nil)
		if got != tc.want {
			t.Errorf("url=%q ua=%q got %q want %q", tc.urlStr, tc.ua, got, tc.want)
		}
	}
}

// A stored legacy format is honoured when the request carries no signal, but
// never overrides an explicit query parameter or a recognised User-Agent.
func TestSubscriptionFormatFallsBackToStoredFormat(t *testing.T) {
	cases := []struct {
		urlStr, ua, stored, want string
	}{
		{"http://example.com/sub/t", "curl/8.0", "clash", "clash"},
		{"http://example.com/sub/t", "", "singbox", "singbox"},
		{"http://example.com/sub/t", "Mozilla/5.0", "", "v2ray"},
		{"http://example.com/sub/t", "Mozilla/5.0", "unknown", "v2ray"},
		{"http://example.com/sub/t?format=v2ray", "", "clash", "v2ray"},
		{"http://example.com/sub/t", "sing-box 1.14.4", "clash", "singbox"},
	}
	for _, tc := range cases {
		req := httptest.NewRequest("GET", tc.urlStr, nil)
		if tc.ua != "" {
			req.Header.Set("User-Agent", tc.ua)
		}
		got := subscriptionFormat(req, &store.Subscription{Format: tc.stored})
		if got != tc.want {
			t.Errorf("url=%q ua=%q stored=%q got %q want %q", tc.urlStr, tc.ua, tc.stored, got, tc.want)
		}
	}
}

func TestSanitizeFilename(t *testing.T) {
	if got := sanitizeFilename(`evil/../x`); got != "evil..x" && got != "evilx" {
		// path seps stripped: "evil../x" -> seps removed -> "evil..x"
		if got != "evil..x" {
			t.Fatalf("got %q", got)
		}
	}
	if got := sanitizeFilename(""); got != "" {
		t.Fatalf("empty = %q", got)
	}
}

func TestParseUseDomain(t *testing.T) {
	cases := []struct {
		urlStr string
		want   bool
	}{
		{"http://example.com/sub/token", true},
		{"http://example.com/sub/token?use_domain=true", true},
		{"http://example.com/sub/token?use_domain=1", true},
		{"http://example.com/sub/token?domain=true", true},
		{"http://example.com/sub/token?domain=1", true},
		{"http://example.com/sub/token?use_domain=false", false},
		{"http://example.com/sub/token?use_domain=0", false},
		{"http://example.com/sub/token?domain=false", false},
		{"http://example.com/sub/token?domain=0", false},
		{"http://example.com/sub/token?no_domain=1", false},
	}
	for _, tc := range cases {
		req := httptest.NewRequest("GET", tc.urlStr, nil)
		got := parseUseDomain(req)
		if got != tc.want {
			t.Errorf("url=%q got %v want %v", tc.urlStr, got, tc.want)
		}
	}
}
