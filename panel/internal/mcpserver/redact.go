package mcpserver

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

const hiddenValue = "<已隐藏>"

// secretConfigKeys are sing-box / agent config keys whose values are
// credentials or key material.
var secretConfigKeys = map[string]bool{
	"password": true, "uuid": true, "private_key": true, "key": true, "key_path": false,
	"short_id": true, "token": true, "auth_token": true, "secret": true, "psk": true,
	"pre_shared_key": true, "auth": true, "auth_str": true, "obfs_password": true,
	"ech_key": true, "secret_key": true, "http_password": true,
}

// redactConfig replaces credentials in a generated node config. Inbound user
// lists become a count; certificates are elided because they are long and
// useless to a model.
func redactConfig(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, val := range t {
			switch {
			case k == "users":
				if list, ok := val.([]any); ok {
					out[k] = fmt.Sprintf("<已隐藏 %d 个用户凭据>", len(list))
					continue
				}
				out[k] = hiddenValue
			case secretConfigKeys[k]:
				out[k] = hiddenValue
			case k == "certificate":
				out[k] = "<证书内容已省略>"
			case k == "obfs":
				if m, ok := val.(map[string]any); ok {
					c := map[string]any{}
					for ok2, ov := range m {
						if ok2 == "password" {
							c[ok2] = hiddenValue
						} else {
							c[ok2] = redactConfig(ov)
						}
					}
					out[k] = c
					continue
				}
				out[k] = redactConfig(val)
			default:
				out[k] = redactConfig(val)
			}
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, val := range t {
			out[i] = redactConfig(val)
		}
		return out
	case string:
		if privateKeyRE.MatchString(t) {
			return hiddenValue
		}
		return t
	default:
		return v
	}
}

// leakPatterns are last-line checks on every tool result. A hit is a bug in
// a projection, so the whole result is refused rather than patched.
var (
	privateKeyRE = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)
	apiTokenRE   = regexp.MustCompile(`\bla_[0-9A-Za-z]{43}\b`)
	subPathRE    = regexp.MustCompile(`/sub/[0-9A-Za-z_-]{16,}`)
)

// leakCheck returns a description of the first credential-looking value in
// a serialized result, or "".
func leakCheck(raw []byte, extra []string) string {
	switch {
	case privateKeyRE.Match(raw):
		return "私钥"
	case apiTokenRE.Match(raw):
		return "API 令牌"
	case subPathRE.Match(raw):
		return "订阅地址"
	}
	s := string(raw)
	for _, secret := range extra {
		if len(secret) >= 8 && strings.Contains(s, secret) {
			return "凭据"
		}
	}
	return ""
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}
