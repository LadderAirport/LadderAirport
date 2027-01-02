package releasecache

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func sumOf(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

type fakeUpstream struct {
	files map[string][]byte // "tag/asset" -> body
	hits  atomic.Int64
}

func (f *fakeUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.hits.Add(1)
	key := strings.TrimPrefix(r.URL.Path, "/download/")
	b, ok := f.files[key]
	if !ok {
		http.NotFound(w, r)
		return
	}
	_, _ = w.Write(b)
}

func newRelease(tag string, assets map[string][]byte) map[string][]byte {
	out := map[string][]byte{}
	var sums strings.Builder
	for name, b := range assets {
		out[tag+"/"+name] = b
		sums.WriteString(sumOf(b) + "  " + name + "\n")
	}
	out[tag+"/"+SumsAsset] = []byte(sums.String())
	return out
}

func TestGetDownloadsVerifiesAndCaches(t *testing.T) {
	bin := []byte("\x7fELF fake agent")
	up := &fakeUpstream{files: newRelease("v1.2.3", map[string][]byte{
		"ladder-agent-linux-amd64": bin,
		"install-agent.sh":         []byte("#!/bin/sh\n"),
	})}
	srv := httptest.NewServer(up)
	defer srv.Close()

	c := &Cache{Dir: t.TempDir(), Upstream: srv.URL}
	ctx := context.Background()
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			f, err := c.Get(ctx, "v1.2.3", "ladder-agent-linux-amd64")
			if err != nil {
				t.Error(err)
				return
			}
			if f.SHA256 != sumOf(bin) {
				t.Errorf("sha = %s", f.SHA256)
			}
		}()
	}
	wg.Wait()
	hits := up.hits.Load()
	if hits != 2 { // sums + one binary
		t.Fatalf("concurrent gets were not coalesced: %d upstream hits", hits)
	}
	if _, err := c.Get(ctx, "v1.2.3", "ladder-agent-linux-amd64"); err != nil {
		t.Fatal(err)
	}
	if up.hits.Load() != hits {
		t.Fatal("cached asset was fetched again")
	}
	got, _ := os.ReadFile(filepath.Join(c.Dir, "v1.2.3", "ladder-agent-linux-amd64"))
	if string(got) != string(bin) {
		t.Fatal("cached content differs")
	}
}

func TestGetRejectsTamperedAsset(t *testing.T) {
	files := newRelease("v1.0.0", map[string][]byte{"ladder-agent-linux-arm64": []byte("good")})
	files["v1.0.0/ladder-agent-linux-arm64"] = []byte("evil")
	srv := httptest.NewServer(&fakeUpstream{files: files})
	defer srv.Close()

	c := &Cache{Dir: t.TempDir(), Upstream: srv.URL}
	if _, err := c.Get(context.Background(), "v1.0.0", "ladder-agent-linux-arm64"); err == nil {
		t.Fatal("tampered asset accepted")
	}
	if _, err := os.Stat(filepath.Join(c.Dir, "v1.0.0", "ladder-agent-linux-arm64")); err == nil {
		t.Fatal("tampered asset left in cache")
	}
}

func TestGetRejectsUnknownNames(t *testing.T) {
	c := &Cache{Dir: t.TempDir(), Upstream: "http://127.0.0.1:1"}
	for _, tc := range [][2]string{
		{"v1.0.0", "install-panel.sh"},
		{"v1.0.0", "../../etc/passwd"},
		{"latest", "install-agent.sh"},
		{"v1.0.0/../x", "install-agent.sh"},
	} {
		if _, err := c.Get(context.Background(), tc[0], tc[1]); !errors.Is(err, ErrNotAllowed) {
			t.Fatalf("%v: err = %v", tc, err)
		}
	}
}

func TestGetServesHandPlacedFilesOffline(t *testing.T) {
	dir := t.TempDir()
	bin := []byte("offline agent")
	if err := os.MkdirAll(filepath.Join(dir, "v2.0.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(dir, "v2.0.0", "ladder-agent-linux-armhf"), bin, 0o644)
	_ = os.WriteFile(filepath.Join(dir, "v2.0.0", SumsAsset), []byte(sumOf(bin)+" *ladder-agent-linux-armhf\n"), 0o644)

	// Unreachable upstream: must not be needed.
	c := &Cache{Dir: dir, Upstream: "http://127.0.0.1:1"}
	f, err := c.Get(context.Background(), "v2.0.0", "ladder-agent-linux-armhf")
	if err != nil {
		t.Fatal(err)
	}
	if f.SHA256 != sumOf(bin) {
		t.Fatal("wrong checksum")
	}
	// Corrupting the hand-placed file makes it unusable.
	_ = os.WriteFile(filepath.Join(dir, "v2.0.0", "ladder-agent-linux-armhf"), []byte("corrupt!!!!!!"), 0o644)
	if _, err := c.Get(context.Background(), "v2.0.0", "ladder-agent-linux-armhf"); err == nil {
		t.Fatal("corrupt cached file served")
	}
}

func TestFailuresAreThrottled(t *testing.T) {
	up := &fakeUpstream{files: map[string][]byte{}}
	srv := httptest.NewServer(up)
	defer srv.Close()
	c := &Cache{Dir: t.TempDir(), Upstream: srv.URL}
	for range 3 {
		if _, err := c.Get(context.Background(), "v9.9.9", "install-agent.sh"); err == nil {
			t.Fatal("missing release accepted")
		}
	}
	if up.hits.Load() != 1 {
		t.Fatalf("upstream hits = %d, want 1", up.hits.Load())
	}
}
