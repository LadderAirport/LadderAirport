package subscription

import (
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// ExternalSourceMeta holds optional provider metadata extracted from a
// subscription HTTP response (Subscription-Userinfo / profile-web-page-url)
// or informational proxy node names.
type ExternalSourceMeta struct {
	WebsiteURL        string
	ExpireAtUnix      int64
	TrafficTotalBytes int64
	TrafficUsedBytes  int64
}

// ParseResponseMeta extracts traffic, expiry, and website URL from standard
// subscription HTTP response headers.
func ParseResponseMeta(h http.Header) ExternalSourceMeta {
	var meta ExternalSourceMeta
	if h == nil {
		return meta
	}
	if raw := strings.TrimSpace(h.Get("Subscription-Userinfo")); raw != "" {
		var upload, download, total, expire int64
		for _, part := range strings.Split(raw, ";") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			idx := strings.IndexByte(part, '=')
			if idx <= 0 {
				continue
			}
			k := strings.ToLower(strings.TrimSpace(part[:idx]))
			v := strings.TrimSpace(part[idx+1:])
			num, ok := parseNonNegInt64(v)
			if !ok {
				continue
			}
			switch k {
			case "upload":
				upload = num
			case "download":
				download = num
			case "total":
				total = num
			case "expire":
				expire = num
			}
		}
		if total > 0 {
			meta.TrafficTotalBytes = total
		}
		if upload > 0 || download > 0 {
			meta.TrafficUsedBytes = upload + download
		}
		if expire > 0 {
			meta.ExpireAtUnix = expire
		}
	}
	if web := strings.TrimSpace(h.Get("Profile-Web-Page-Url")); web != "" {
		if normalized := normalizeWebsiteURL(web); normalized != "" {
			meta.WebsiteURL = normalized
		}
	}
	return meta
}

var (
	reExpireKeyword = regexp.MustCompile(`(?i)(到期|过期|有效期|expire|expired)`)
	reDateYMD       = regexp.MustCompile(`(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})`)
	reTotalTraffic  = regexp.MustCompile(`(?i)(总流量|套餐流量|每月流量|套餐量|流量总额|total)[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB|KB|KiB|T|G|M)\b`)
	reUsedTraffic   = regexp.MustCompile(`(?i)(已用流量|已用|used)[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB|KB|KiB|T|G|M)\b`)
	reRemainTraffic = regexp.MustCompile(`(?i)(剩余流量|剩余|remaining)[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB|KB|KiB|T|G|M)\b`)
)

// EnrichMetaFromEndpoints fills missing expiry or traffic fields from
// informational node names (e.g. "剩余流量：18.81 GB", "套餐到期：2026-12-31").
// Values already extracted from HTTP headers always take precedence.
func EnrichMetaFromEndpoints(meta ExternalSourceMeta, eps []ProxyEndpoint) ExternalSourceMeta {
	var parsedTotal, parsedUsed, parsedRemain int64
	for _, ep := range eps {
		name := strings.TrimSpace(ep.Name)
		if name == "" {
			continue
		}
		if meta.ExpireAtUnix == 0 && reExpireKeyword.MatchString(name) {
			if m := reDateYMD.FindStringSubmatch(name); len(m) == 4 {
				year, _ := strconv.Atoi(m[1])
				month, _ := strconv.Atoi(m[2])
				day, _ := strconv.Atoi(m[3])
				if month >= 1 && month <= 12 && day >= 1 && day <= 31 {
					// Treat date-only expiry as end of day (23:59:59 UTC+8).
					loc := time.FixedZone("CST", 8*3600)
					meta.ExpireAtUnix = time.Date(year, time.Month(month), day, 23, 59, 59, 0, loc).Unix()
				}
			}
		}
		if meta.TrafficTotalBytes == 0 && meta.TrafficUsedBytes == 0 {
			if parsedTotal == 0 {
				if m := reTotalTraffic.FindStringSubmatch(name); len(m) == 4 {
					parsedTotal = parseByteSize(m[2], m[3])
				}
			}
			if parsedUsed == 0 {
				if m := reUsedTraffic.FindStringSubmatch(name); len(m) == 4 {
					parsedUsed = parseByteSize(m[2], m[3])
				}
			}
			if parsedRemain == 0 {
				if m := reRemainTraffic.FindStringSubmatch(name); len(m) == 4 {
					parsedRemain = parseByteSize(m[2], m[3])
				}
			}
		}
	}
	if meta.TrafficTotalBytes == 0 && meta.TrafficUsedBytes == 0 {
		switch {
		case parsedTotal > 0:
			meta.TrafficTotalBytes = parsedTotal
			if parsedUsed > 0 {
				meta.TrafficUsedBytes = parsedUsed
			} else if parsedRemain > 0 && parsedTotal >= parsedRemain {
				meta.TrafficUsedBytes = parsedTotal - parsedRemain
			}
		case parsedRemain > 0:
			meta.TrafficTotalBytes = parsedRemain
		case parsedUsed > 0:
			meta.TrafficUsedBytes = parsedUsed
		}
	}
	return meta
}

func parseNonNegInt64(raw string) (int64, bool) {
	if raw == "" {
		return 0, false
	}
	if n, err := strconv.ParseInt(raw, 10, 64); err == nil {
		if n < 0 {
			return 0, false
		}
		return n, true
	}
	if f, err := strconv.ParseFloat(raw, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && f >= 0 {
		return int64(f), true
	}
	return 0, false
}

func parseByteSize(numStr, unit string) int64 {
	val, err := strconv.ParseFloat(numStr, 64)
	if err != nil || val <= 0 || math.IsNaN(val) || math.IsInf(val, 0) {
		return 0
	}
	var mult float64
	switch strings.ToUpper(strings.TrimSpace(unit)) {
	case "TB", "TIB", "T":
		mult = 1024 * 1024 * 1024 * 1024
	case "GB", "GIB", "G":
		mult = 1024 * 1024 * 1024
	case "MB", "MIB", "M":
		mult = 1024 * 1024
	case "KB", "KIB", "K":
		mult = 1024
	default:
		return 0
	}
	return int64(math.Round(val * mult))
}

func normalizeWebsiteURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	return u.String()
}
