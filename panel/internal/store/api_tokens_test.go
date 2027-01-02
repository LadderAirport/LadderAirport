package store

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestAPITokenLifecycle(t *testing.T) {
	s := openTestStore(t)
	tok, plain, err := s.CreateAPIToken("claude", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(plain, APITokenPrefix) || len(plain) != len(APITokenPrefix)+apiTokenRandomLen {
		t.Fatalf("plaintext = %q", plain)
	}
	if !strings.HasPrefix(plain, tok.Prefix) || len(tok.Scopes) != 1 || tok.Scopes[0] != ScopeRead {
		t.Fatalf("token = %+v", tok)
	}
	got, err := s.AuthenticateAPIToken(plain, "10.0.0.1")
	if err != nil || got.ID != tok.ID || got.LastUsedIP != "10.0.0.1" {
		t.Fatalf("authenticate = %+v, %v", got, err)
	}
	if _, err := s.AuthenticateAPIToken(plain+"x", ""); !errors.Is(err, ErrAPITokenInvalid) {
		t.Fatalf("wrong token err = %v", err)
	}
	if err := s.RevokeAPIToken(tok.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.RevokeAPIToken(tok.ID); err != nil {
		t.Fatalf("second revoke: %v", err)
	}
	if _, err := s.AuthenticateAPIToken(plain, ""); !errors.Is(err, ErrAPITokenInvalid) {
		t.Fatalf("revoked token err = %v", err)
	}
	if err := s.RevokeAPIToken("missing"); err == nil {
		t.Fatal("revoking unknown token should fail")
	}
}

func TestAPITokenExpiryAndScopes(t *testing.T) {
	s := openTestStore(t)
	if _, _, err := s.CreateAPIToken("old", nil, time.Now().Add(-time.Hour).Unix()); err == nil {
		t.Fatal("past expiry should be rejected")
	}
	if _, _, err := s.CreateAPIToken("bad", []string{"root"}, 0); err == nil {
		t.Fatal("unknown scope should be rejected")
	}
	tok, plain, err := s.CreateAPIToken("w", []string{ScopeWrite, ScopeWrite}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}
	if len(tok.Scopes) != 1 || !tok.HasScope(ScopeRead) || !tok.HasScope(ScopeOperate) || tok.HasScope(ScopeDanger) {
		t.Fatalf("scopes = %v", tok.Scopes)
	}
	if _, err := s.db.Exec(`UPDATE api_tokens SET expires_at_unix = ? WHERE id = ?`, time.Now().Unix()-1, tok.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AuthenticateAPIToken(plain, ""); !errors.Is(err, ErrAPITokenInvalid) {
		t.Fatalf("expired token err = %v", err)
	}
}
