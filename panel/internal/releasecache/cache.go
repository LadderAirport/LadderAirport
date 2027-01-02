// Package releasecache relays official LadderAirport GitHub Release assets
// through the Panel, so nodes that cannot reach GitHub can still install and
// upgrade ladder-agent. Every asset is verified against the release's
// SHA256SUMS.txt before it is cached or served.
package releasecache

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// DefaultUpstream is the GitHub Releases base of the official repository.
const DefaultUpstream = "https://github.com/LadderAirport/LadderAirport/releases"

// SumsAsset is the checksum manifest published with every release.
const SumsAsset = "SHA256SUMS.txt"

const (
	maxSumsBytes  = 1 << 20
	maxAssetBytes = 256 << 20
	// failureTTL throttles repeated upstream fetches for a tag/asset that
	// just failed, so unauthenticated requests cannot hammer GitHub.
	failureTTL = time.Minute
	// maxFailures bounds the failure memo kept for throttling.
	maxFailures = 1024
)

// tagPattern accepts release tags such as v0.21.1 or v1.0.0-rc.1.
var tagPattern = regexp.MustCompile(`^v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$`)

// allowedAssets are the only files the relay will fetch or serve.
var allowedAssets = map[string]bool{
	"install-agent.sh":         true,
	"ladder-agent-linux-amd64": true,
	"ladder-agent-linux-arm64": true,
	"ladder-agent-linux-armhf": true,
	SumsAsset:                  true,
}

// ErrNotAllowed reports a tag or asset name outside the relay allowlist.
var ErrNotAllowed = errors.New("不支持中转该文件")

// ValidTag reports whether tag is an acceptable release tag.
func ValidTag(tag string) bool { return tagPattern.MatchString(tag) }

// AllowedAsset reports whether name may be relayed.
func AllowedAsset(name string) bool { return allowedAssets[name] }

// Cache stores verified release assets under Dir/<tag>/<asset>.
// Files placed there by hand (with the matching SHA256SUMS.txt) are served
// without contacting GitHub, which covers fully offline Panels.
type Cache struct {
	Dir      string
	Upstream string
	Client   *http.Client

	mu       sync.Mutex
	limiter  *rate.Limiter
	inflight map[string]*call
	failures map[string]failure
	verified map[string]verifiedFile
}

type call struct {
	done chan struct{}
	err  error
}

type failure struct {
	at  time.Time
	err error
}

type verifiedFile struct {
	size    int64
	modTime time.Time
	sha     string
}

// New returns a cache rooted at dir using the official upstream.
func New(dir string) *Cache {
	return &Cache{Dir: dir, Upstream: DefaultUpstream}
}

func (c *Cache) upstream() string {
	if u := strings.TrimRight(strings.TrimSpace(c.Upstream), "/"); u != "" {
		return u
	}
	return DefaultUpstream
}

func (c *Cache) client() *http.Client {
	if c.Client != nil {
		return c.Client
	}
	// Default transport honors HTTPS_PROXY for Panels that need a proxy.
	return &http.Client{Timeout: 5 * time.Minute}
}

// File is a verified asset ready to serve.
type File struct {
	Path   string
	SHA256 string // empty for SHA256SUMS.txt itself
}

// Get returns a verified local copy of tag/asset, downloading it on first use.
func (c *Cache) Get(ctx context.Context, tag, asset string) (File, error) {
	if !ValidTag(tag) || !AllowedAsset(asset) {
		return File{}, ErrNotAllowed
	}
	sums, err := c.sums(ctx, tag)
	if err != nil {
		return File{}, err
	}
	if asset == SumsAsset {
		return File{Path: c.path(tag, SumsAsset)}, nil
	}
	want := sums[asset]
	if want == "" {
		return File{}, fmt.Errorf("%s 的校验文件中没有 %s", tag, asset)
	}
	p := c.path(tag, asset)
	if c.matches(p, want) {
		return File{Path: p, SHA256: want}, nil
	}
	if err := c.fetch(ctx, tag, asset, want); err != nil {
		return File{}, err
	}
	if !c.matches(p, want) {
		return File{}, fmt.Errorf("%s 校验失败", asset)
	}
	return File{Path: p, SHA256: want}, nil
}

// SHA256Of returns the published checksum of tag/asset.
func (c *Cache) SHA256Of(ctx context.Context, tag, asset string) (string, error) {
	f, err := c.Get(ctx, tag, asset)
	if err != nil {
		return "", err
	}
	return f.SHA256, nil
}

func (c *Cache) path(tag, asset string) string {
	return filepath.Join(c.Dir, tag, asset)
}

// sums loads (fetching if needed) and parses the release checksum manifest.
func (c *Cache) sums(ctx context.Context, tag string) (map[string]string, error) {
	p := c.path(tag, SumsAsset)
	if _, err := os.Stat(p); err != nil {
		if err := c.fetch(ctx, tag, SumsAsset, ""); err != nil {
			return nil, err
		}
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, fmt.Errorf("读取校验文件失败：%w", err)
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(io.LimitReader(f, maxSumsBytes))
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 {
			continue
		}
		name := strings.TrimPrefix(fields[len(fields)-1], "*")
		sum := strings.ToLower(fields[0])
		if len(sum) == 64 {
			out[name] = sum
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%s 的校验文件为空或格式不正确", tag)
	}
	return out, nil
}

// matches reports whether the file at p has checksum want. Hashes are
// memoized by size+mtime so large binaries are not rehashed on every request.
func (c *Cache) matches(p, want string) bool {
	st, err := os.Stat(p)
	if err != nil || st.IsDir() {
		return false
	}
	c.mu.Lock()
	v, ok := c.verified[p]
	c.mu.Unlock()
	if ok && v.size == st.Size() && v.modTime.Equal(st.ModTime()) {
		return v.sha == want
	}
	sum, err := fileSHA256(p)
	if err != nil {
		return false
	}
	c.mu.Lock()
	if c.verified == nil {
		c.verified = map[string]verifiedFile{}
	}
	c.verified[p] = verifiedFile{size: st.Size(), modTime: st.ModTime(), sha: sum}
	c.mu.Unlock()
	return sum == want
}

// fetch downloads one asset from upstream, coalescing concurrent requests and
// throttling recent failures. want is the expected checksum ("" for sums).
func (c *Cache) fetch(ctx context.Context, tag, asset, want string) error {
	key := tag + "/" + asset
	c.mu.Lock()
	if f, ok := c.failures[key]; ok && time.Since(f.at) < failureTTL {
		c.mu.Unlock()
		return f.err
	}
	if cl, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		select {
		case <-cl.done:
			return cl.err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	// Global budget for upstream fetches: each unknown tag triggers one.
	if c.limiter == nil {
		c.limiter = rate.NewLimiter(rate.Every(2*time.Second), 10)
	}
	if !c.limiter.Allow() {
		c.mu.Unlock()
		return errors.New("下载中转请求过于频繁，请稍后再试")
	}
	if c.inflight == nil {
		c.inflight = map[string]*call{}
	}
	cl := &call{done: make(chan struct{})}
	c.inflight[key] = cl
	c.mu.Unlock()

	// A previous leader may have finished between our caller's check and
	// now; only download when the file is still missing or wrong.
	if !c.present(tag, asset, want) {
		// Detach from the caller so a client disconnect does not abort a
		// download other waiters rely on.
		cl.err = c.download(context.WithoutCancel(ctx), tag, asset, want)
	}

	c.mu.Lock()
	delete(c.inflight, key)
	if cl.err != nil {
		if c.failures == nil || len(c.failures) >= maxFailures {
			c.failures = map[string]failure{}
		}
		c.failures[key] = failure{at: time.Now(), err: cl.err}
	} else {
		delete(c.failures, key)
	}
	c.mu.Unlock()
	close(cl.done)
	return cl.err
}

// present reports whether tag/asset is already cached (and, for assets with
// a known checksum, verified).
func (c *Cache) present(tag, asset, want string) bool {
	p := c.path(tag, asset)
	if want == "" {
		_, err := os.Stat(p)
		return err == nil
	}
	return c.matches(p, want)
}

func (c *Cache) download(ctx context.Context, tag, asset, want string) error {
	url := c.upstream() + "/download/" + tag + "/" + asset
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "LadderAirport-Panel")
	resp, err := c.client().Do(req)
	if err != nil {
		return fmt.Errorf("Panel 无法从 GitHub 下载 %s：%w", asset, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return fmt.Errorf("Release %s 中没有 %s", tag, asset)
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Panel 从 GitHub 下载 %s 失败：HTTP %d", asset, resp.StatusCode)
	}
	dir := filepath.Join(c.Dir, tag)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("创建下载缓存目录失败：%w", err)
	}
	tmp, err := os.CreateTemp(dir, "."+asset+".partial-*")
	if err != nil {
		return fmt.Errorf("创建下载缓存文件失败：%w", err)
	}
	tmpPath := tmp.Name()
	defer func() { _ = os.Remove(tmpPath) }()

	limit := int64(maxAssetBytes)
	if asset == SumsAsset {
		limit = maxSumsBytes
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(resp.Body, limit+1))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("下载 %s 中断：%w", asset, err)
	}
	if n > limit {
		return fmt.Errorf("%s 超过大小上限", asset)
	}
	if want != "" {
		if got := hex.EncodeToString(h.Sum(nil)); got != want {
			return fmt.Errorf("%s 的 SHA256 与 Release 校验值不一致", asset)
		}
	}
	if err := os.Chmod(tmpPath, 0o644); err != nil {
		return err
	}
	return os.Rename(tmpPath, c.path(tag, asset))
}

func fileSHA256(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
