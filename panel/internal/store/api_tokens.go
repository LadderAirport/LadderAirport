package store

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"time"
)

// API token scopes. Higher scopes imply the lower ones except ScopeDanger,
// which must be granted explicitly.
const (
	ScopeRead    = "read"
	ScopeOperate = "operate"
	ScopeWrite   = "write"
	ScopeDanger  = "danger"
)

// APITokenPrefix starts every API token so scanners and humans can spot one.
const APITokenPrefix = "la_"

const (
	apiTokenRandomLen = 43 // base62 chars, ~256 bits
	apiTokenAlphabet  = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
	// apiTokenTouchInterval bounds how often last_used is written per token.
	apiTokenTouchInterval = 60
)

// ErrAPITokenInvalid covers unknown, revoked and expired tokens alike so
// callers cannot tell them apart.
var ErrAPITokenInvalid = errors.New("API 令牌无效或已失效")

// APIToken is a bearer credential for the MCP endpoint.
type APIToken struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Prefix         string   `json:"prefix"`
	Scopes         []string `json:"scopes"`
	ExpiresAtUnix  int64    `json:"expires_at_unix"`
	LastUsedAtUnix int64    `json:"last_used_at_unix"`
	LastUsedIP     string   `json:"last_used_ip"`
	RevokedAtUnix  int64    `json:"revoked_at_unix"`
	CreatedAtUnix  int64    `json:"created_at_unix"`
}

// Active reports whether the token can still authenticate at now.
func (t *APIToken) Active(now time.Time) bool {
	if t.RevokedAtUnix != 0 {
		return false
	}
	return t.ExpiresAtUnix == 0 || now.Unix() < t.ExpiresAtUnix
}

// HasScope reports whether the token grants scope, honoring the implication
// order read < operate < write. danger is never implied.
func (t *APIToken) HasScope(scope string) bool {
	rank := map[string]int{ScopeRead: 1, ScopeOperate: 2, ScopeWrite: 3}
	if scope == ScopeDanger {
		return slices.Contains(t.Scopes, ScopeDanger)
	}
	want, ok := rank[scope]
	if !ok {
		return false
	}
	for _, s := range t.Scopes {
		if rank[s] >= want {
			return true
		}
	}
	return false
}

// NormalizeAPITokenScopes validates and de-duplicates scopes. An empty list
// means read-only.
func NormalizeAPITokenScopes(scopes []string) ([]string, error) {
	if len(scopes) == 0 {
		return []string{ScopeRead}, nil
	}
	out := []string{}
	for _, raw := range scopes {
		s := strings.TrimSpace(raw)
		switch s {
		case ScopeRead, ScopeOperate, ScopeWrite, ScopeDanger:
		default:
			return nil, fmt.Errorf("未知的令牌权限：%q", raw)
		}
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out, nil
}

// HashAPIToken returns the stored digest of a plaintext token. Tokens are
// high-entropy random strings, so a plain SHA-256 is sufficient.
func HashAPIToken(plaintext string) string {
	sum := sha256.Sum256([]byte(plaintext))
	return hex.EncodeToString(sum[:])
}

func newAPITokenPlaintext() (string, error) {
	var b strings.Builder
	b.WriteString(APITokenPrefix)
	max := big.NewInt(int64(len(apiTokenAlphabet)))
	for range apiTokenRandomLen {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		b.WriteByte(apiTokenAlphabet[n.Int64()])
	}
	return b.String(), nil
}

const apiTokenSelectCols = `id, name, prefix, scopes_json, expires_at_unix,
	last_used_at_unix, last_used_ip, revoked_at_unix, created_at_unix`

func scanAPIToken(row interface{ Scan(...any) error }) (*APIToken, error) {
	var t APIToken
	var scopes string
	if err := row.Scan(&t.ID, &t.Name, &t.Prefix, &scopes, &t.ExpiresAtUnix,
		&t.LastUsedAtUnix, &t.LastUsedIP, &t.RevokedAtUnix, &t.CreatedAtUnix); err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(scopes), &t.Scopes); err != nil {
		return nil, fmt.Errorf("解析令牌权限失败：%w", err)
	}
	return &t, nil
}

// CreateAPIToken stores a new token and returns it with its plaintext. The
// plaintext is not recoverable afterwards.
func (s *Store) CreateAPIToken(name string, scopes []string, expiresAtUnix int64) (*APIToken, string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, "", fmt.Errorf("必须填写令牌名称")
	}
	if len([]rune(name)) > 64 {
		return nil, "", fmt.Errorf("令牌名称不能超过 64 个字符")
	}
	scopes, err := NormalizeAPITokenScopes(scopes)
	if err != nil {
		return nil, "", err
	}
	now := nowUnix()
	if expiresAtUnix != 0 && expiresAtUnix <= now {
		return nil, "", fmt.Errorf("过期时间必须晚于当前时间")
	}
	plaintext, err := newAPITokenPlaintext()
	if err != nil {
		return nil, "", fmt.Errorf("生成令牌失败：%w", err)
	}
	scopesJSON, _ := json.Marshal(scopes)
	t := &APIToken{
		ID:            newID(),
		Name:          name,
		Prefix:        plaintext[:len(APITokenPrefix)+6],
		Scopes:        scopes,
		ExpiresAtUnix: expiresAtUnix,
		CreatedAtUnix: now,
	}
	if _, err := s.db.Exec(`INSERT INTO api_tokens (id, name, prefix, hash, scopes_json,
		expires_at_unix, created_at_unix) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		t.ID, t.Name, t.Prefix, HashAPIToken(plaintext), string(scopesJSON),
		t.ExpiresAtUnix, t.CreatedAtUnix); err != nil {
		return nil, "", fmt.Errorf("保存令牌失败：%w", err)
	}
	return t, plaintext, nil
}

// ListAPITokens returns all tokens, newest first, including revoked ones.
func (s *Store) ListAPITokens() ([]APIToken, error) {
	rows, err := s.db.Query(`SELECT ` + apiTokenSelectCols + ` FROM api_tokens
		ORDER BY created_at_unix DESC, rowid DESC`)
	if err != nil {
		return nil, fmt.Errorf("查询令牌失败：%w", err)
	}
	defer rows.Close()
	out := []APIToken{}
	for rows.Next() {
		t, err := scanAPIToken(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *t)
	}
	return out, rows.Err()
}

// AuthenticateAPIToken resolves a plaintext token to an active record and
// records its use (at most once per minute per token).
func (s *Store) AuthenticateAPIToken(plaintext, ip string) (*APIToken, error) {
	if !strings.HasPrefix(plaintext, APITokenPrefix) {
		return nil, ErrAPITokenInvalid
	}
	t, err := scanAPIToken(s.db.QueryRow(`SELECT `+apiTokenSelectCols+` FROM api_tokens
		WHERE hash = ?`, HashAPIToken(plaintext)))
	if err == sql.ErrNoRows {
		return nil, ErrAPITokenInvalid
	}
	if err != nil {
		return nil, fmt.Errorf("读取令牌失败：%w", err)
	}
	now := time.Now()
	if !t.Active(now) {
		return nil, ErrAPITokenInvalid
	}
	if now.Unix()-t.LastUsedAtUnix >= apiTokenTouchInterval || t.LastUsedIP != ip {
		if _, err := s.db.Exec(`UPDATE api_tokens SET last_used_at_unix = ?, last_used_ip = ?
			WHERE id = ?`, now.Unix(), ip, t.ID); err == nil {
			t.LastUsedAtUnix, t.LastUsedIP = now.Unix(), ip
		}
	}
	return t, nil
}

// RevokeAPIToken marks a token revoked. Revoking twice is a no-op.
func (s *Store) RevokeAPIToken(id string) error {
	res, err := s.db.Exec(`UPDATE api_tokens SET revoked_at_unix = ?
		WHERE id = ? AND revoked_at_unix = 0`, nowUnix(), id)
	if err != nil {
		return fmt.Errorf("吊销令牌失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var exists int
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM api_tokens WHERE id = ?`, id).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return fmt.Errorf("令牌不存在：%s", id)
		}
	}
	return nil
}
