package api

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/ladderairport/panel/internal/releasecache"
	"github.com/ladderairport/panel/internal/store"
	"github.com/ladderairport/panel/internal/version"
)

// defaultReleaseRepo is the only repository the download relay mirrors.
const defaultReleaseRepo = "LadderAirport/LadderAirport"

// releaseRelayPrefix is the public path of the download relay. Below it the
// layout matches GitHub Releases (/download/<tag>/<asset>,
// /latest/download/<asset>), so install-agent.sh can use it as
// LADDER_GITHUB_RELEASES unchanged.
const releaseRelayPrefix = "/dl"

// agentRelease says where install/upgrade commands fetch ladder-agent.
// Base is empty when downloads go straight to GitHub.
type agentRelease struct {
	Base string // e.g. https://panel.example.com/dl
	Tag  string // concrete release tag, required by the relay
}

// agentReleaseFor resolves the download plan for the requested version.
// panelBase overrides the configured Public Base URL when non-empty.
func (s *Server) agentReleaseFor(requested, panelBase string) agentRelease {
	if s.Releases == nil {
		return agentRelease{}
	}
	st, err := s.Store.GetSettings()
	if err != nil || st.AgentDownloadSource != store.AgentDownloadPanel {
		return agentRelease{}
	}
	if panelBase == "" {
		panelBase = panelBaseFromSettings(st.PublicBaseURL)
	}
	if panelBase == "" {
		return agentRelease{}
	}
	tag := resolveRelayTag(requested)
	if tag == "" {
		return agentRelease{}
	}
	return agentRelease{Base: panelBase + releaseRelayPrefix, Tag: tag}
}

// resolveRelayTag turns "", "latest" or a tag into a concrete release tag:
// the latest GitHub release when the Panel can see it, else the Panel's own
// version (the matching agent release) for Panels without GitHub access.
func resolveRelayTag(requested string) string {
	requested = strings.TrimSpace(requested)
	if requested != "" && requested != "latest" {
		if releasecache.ValidTag(requested) {
			return requested
		}
		return ""
	}
	if tag, _, _ := resolveRecommendedAgentVersion(); releasecache.ValidTag(tag) {
		return tag
	}
	if releasecache.ValidTag(version.Version) {
		return version.Version
	}
	return ""
}

// handleReleaseDownload serves a verified GitHub Release asset from the
// Panel cache, fetching it from GitHub on first use. Public: the assets are
// public release files and nodes call it before they have any credentials.
// GET /dl/download/{tag}/{asset}
func (s *Server) handleReleaseDownload(w http.ResponseWriter, r *http.Request) {
	if s.Releases == nil {
		writeError(w, http.StatusNotFound, "Panel 未启用下载中转")
		return
	}
	tag, asset := r.PathValue("tag"), r.PathValue("asset")
	f, err := s.Releases.Get(r.Context(), tag, asset)
	if err != nil {
		if errors.Is(err, releasecache.ErrNotAllowed) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	switch {
	case strings.HasSuffix(asset, ".sh"):
		w.Header().Set("Content-Type", "text/x-shellscript; charset=utf-8")
	case strings.HasSuffix(asset, ".txt"):
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="`+asset+`"`)
	}
	if f.SHA256 != "" {
		w.Header().Set("X-Checksum-Sha256", f.SHA256)
	}
	// Release tags are immutable.
	w.Header().Set("Cache-Control", "public, max-age=86400, immutable")
	http.ServeFile(w, r, f.Path)
}

// handleReleaseLatest redirects to the resolved release tag.
// GET /dl/latest/download/{asset}
func (s *Server) handleReleaseLatest(w http.ResponseWriter, r *http.Request) {
	asset := r.PathValue("asset")
	if !releasecache.AllowedAsset(asset) {
		writeError(w, http.StatusNotFound, releasecache.ErrNotAllowed.Error())
		return
	}
	tag := resolveRelayTag("")
	if tag == "" {
		writeError(w, http.StatusServiceUnavailable, "无法确定最新版本：Panel 访问不到 GitHub，且自身不是正式发布版本")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, releaseRelayPrefix+"/download/"+url.PathEscape(tag)+"/"+url.PathEscape(asset), http.StatusFound)
}
