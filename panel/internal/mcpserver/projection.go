package mcpserver

import (
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
)

// Every resource reaches a client through one of these allowlists. A field
// added to a REST response stays out of MCP until it is listed here.

type obj = map[string]any

func pick(m obj, keys ...string) obj {
	out := obj{}
	for _, k := range keys {
		if v, ok := m[k]; ok {
			out[k] = v
		}
	}
	return out
}

func pickAll(items []obj, fn func(obj) obj) []obj {
	out := make([]obj, 0, len(items))
	for _, it := range items {
		out = append(out, fn(it))
	}
	return out
}

var nodeSummaryKeys = []string{
	"id", "name", "address", "public_address", "labels", "control_mode", "client_type",
	"status", "runtime_state", "last_seen_unix", "last_error", "agent_version",
	"singbox_version", "inbound_count", "connections", "sys_cpu_percent",
	"sys_uplink_bps", "sys_downlink_bps",
}

func nodeSummary(m obj) obj { return pick(m, nodeSummaryKeys...) }

func nodeDetail(m obj) obj {
	out := nodeDetailFields(m)
	// DoH/DoT URLs may carry an account ID in the path (NextDNS and the
	// like); keep only scheme and host.
	if dns, ok := out["dns"].(obj); ok {
		d := pick(dns, "strategy", "sniff", "sniff_override_destination", "sniff_timeout",
			"independent_cache", "cache_capacity", "reverse_mapping", "disable_expire", "disable_cache")
		if servers, ok := dns["servers"].([]any); ok {
			list := []obj{}
			for _, raw := range servers {
				srv, _ := raw.(obj)
				list = append(list, obj{"name": srv["name"], "url": scrubURLs(str(srv, "url"))})
			}
			d["servers"] = list
		}
		out["dns"] = d
	}
	return out
}

func nodeDetailFields(m obj) obj {
	return pick(m, append(slices.Clone(nodeSummaryKeys),
		"grpc_port", "desired_runtime", "port_mappings", "egress_interface", "dns",
		"ddns_enabled", "config_hash", "core_version", "core_commit", "client_version",
		"luci_version", "capabilities", "uplink_bytes", "downlink_bytes", "cpu_percent",
		"memory_rss_bytes", "metrics_at_unix", "sys_memory_total_bytes",
		"sys_memory_used_bytes", "sys_disk_total_bytes", "sys_disk_used_bytes",
		"sys_metrics_at_unix", "report_last_seen_unix", "created_at_unix", "updated_at_unix",
	)...)
}

// inboundParamKeys are protocol parameters that carry no secret.
var inboundParamKeys = []string{
	"listen", "port", "network", "tls_mode", "server_name", "handshake_server",
	"handshake_server_port", "public_key", "flow", "alter_id", "method",
	"congestion_control", "up_mbps", "down_mbps", "auth_mode", "zero_rtt_handshake",
	"tls_cert_path",
}

func inboundView(m obj) obj {
	out := pick(m, "id", "name", "protocol", "enabled", "public_address", "public_port",
		"frp_enabled", "egress_interface", "created_at_unix", "updated_at_unix")
	if params, ok := m["params"].(obj); ok {
		out["params"] = pick(params, inboundParamKeys...)
		hidden := []string{}
		for k := range params {
			if !slices.Contains(inboundParamKeys, k) {
				hidden = append(hidden, k)
			}
		}
		sort.Strings(hidden)
		if len(hidden) > 0 {
			out["hidden_params"] = hidden
		}
	}
	return out
}

func subscriptionView(m obj) obj {
	return pick(m, "id", "name", "enabled", "disabled", "user_id", "inbound_ids",
		"node_inbounds", "include_all_inbounds", "include_standalone", "chain_ids",
		"include_all_chains", "external_source_ids", "created_at_unix", "updated_at_unix")
}

func externalSourceView(m obj) obj {
	out := pick(m, "id", "name", "enabled", "refresh_interval_sec", "expire_at_unix",
		"traffic_total_bytes", "traffic_used_bytes", "last_fetch_unix", "last_success_unix",
		"last_error", "cached_proxy_count", "created_at_unix", "updated_at_unix")
	// Subscription URLs embed the provider's token; keep only the host.
	if raw, _ := m["url"].(string); raw != "" {
		if u, err := url.Parse(raw); err == nil {
			out["url_host"] = u.Hostname()
		}
	}
	if raw, _ := m["website_url"].(string); raw != "" {
		if u, err := url.Parse(raw); err == nil {
			out["website_host"] = u.Hostname()
		}
	}
	if s, _ := out["last_error"].(string); s != "" {
		out["last_error"] = scrubURLs(s)
	}
	return out
}

var urlRE = regexp.MustCompile(`https?://[^\s"']+`)

// scrubURLs cuts URLs in free text down to scheme and host.
func scrubURLs(s string) string {
	return urlRE.ReplaceAllStringFunc(s, func(raw string) string {
		u, err := url.Parse(strings.TrimRight(raw, ".,;:)"))
		if err != nil || u.Host == "" {
			return "<地址已隐藏>"
		}
		return u.Scheme + "://" + u.Host + "/…"
	})
}

func proxyUserView(m obj) obj {
	return pick(m, "id", "name", "note", "enabled", "subscription_count", "created_at_unix", "updated_at_unix")
}

func frpClientView(m obj) obj {
	return pick(m, "id", "name", "note", "enabled", "status", "hostname", "os", "arch",
		"version", "frp_version", "applied_config_hash", "expected_config_hash",
		"last_error", "last_seen_unix", "last_ip", "node_statuses", "tunnel_count")
}

func frpTunnelView(m obj) obj {
	return pick(m, "id", "name", "type", "node_id", "node_name", "client_id", "client_name",
		"local_ip", "local_port", "remote_port", "custom_domains", "subdomain", "locations",
		"use_encryption", "use_compression", "bandwidth_limit", "enabled")
}

func protocolCertView(m obj) obj {
	return pick(m, "id", "node_id", "managed_domain_id", "acme_account_id", "domains", "status",
		"serial", "fingerprint", "not_before_unix", "not_after_unix", "renew_after_unix",
		"retry_count", "next_retry_unix", "last_error", "updated_at_unix")
}

func managementCertView(m obj) obj {
	return pick(m, "serial", "node_id", "profile", "subject", "dns_sans", "ip_sans",
		"not_before_unix", "not_after_unix", "status", "revoked_at_unix", "revoke_reason")
}

func managedDomainView(m obj) obj {
	return pick(m, "id", "node_id", "zone", "fqdn", "record_mode", "address_source", "ttl",
		"enabled", "state", "desired_ipv4", "desired_ipv6", "desired_cname", "observed_ipv4",
		"observed_ipv6", "observed_cname", "last_reconcile_unix", "next_reconcile_unix",
		"retry_count", "last_error")
}

func pkiStatusView(m obj) obj {
	return pick(m, "enabled", "active_certificates", "expiring_certificates",
		"agent_lifetime_seconds", "root_subject", "root_not_after_unix", "root_key_online",
		"intermediate_subject", "intermediate_not_after_unix")
}

// humanizeTimes rewrites every "<name>_unix" field into "<name>" holding a
// local RFC 3339 time, dropping zero values. Models read timestamps far
// better than epoch seconds.
func humanizeTimes(v any) any {
	switch t := v.(type) {
	case obj:
		out := obj{}
		for k, val := range t {
			if name, ok := strings.CutSuffix(k, "_unix"); ok {
				if sec, ok := toInt64(val); ok {
					if sec > 0 {
						out[name] = time.Unix(sec, 0).Format(time.RFC3339)
					}
					continue
				}
			}
			out[k] = humanizeTimes(val)
		}
		return out
	case []obj:
		out := make([]any, len(t))
		for i, val := range t {
			out[i] = humanizeTimes(val)
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, val := range t {
			out[i] = humanizeTimes(val)
		}
		return out
	default:
		return v
	}
}
