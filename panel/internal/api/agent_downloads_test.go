package api_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ladderairport/panel/internal/api"
	"github.com/ladderairport/panel/internal/releasecache"
	"github.com/ladderairport/panel/internal/store"
)

func fakeGitHubRelease(t *testing.T, tag string, assets map[string]string) *httptest.Server {
	t.Helper()
	var sums strings.Builder
	for name, body := range assets {
		h := sha256.Sum256([]byte(body))
		sums.WriteString(hex.EncodeToString(h[:]) + "  " + name + "\n")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		prefix := "/download/" + tag + "/"
		name, ok := strings.CutPrefix(r.URL.Path, prefix)
		if !ok {
			http.NotFound(w, r)
			return
		}
		if name == releasecache.SumsAsset {
			_, _ = io.WriteString(w, sums.String())
			return
		}
		body, ok := assets[name]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestAgentDownloadRelay(t *testing.T) {
	const tag = "v0.99.0"
	up := fakeGitHubRelease(t, tag, map[string]string{
		"install-agent.sh":         "#!/usr/bin/env bash\necho relay\n",
		"ladder-agent-linux-amd64": "\x7fELF relay agent",
	})
	ts, client, st := newTestServerWith(t, nil, nil, func(s *api.Server) {
		s.Releases = &releasecache.Cache{Dir: t.TempDir(), Upstream: up.URL}
	})

	// The relay is public: nodes fetch it before they hold any credential.
	resp, err := http.Get(ts.URL + "/dl/download/" + tag + "/ladder-agent-linux-amd64")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "\x7fELF relay agent" {
		t.Fatalf("relay binary status=%d body=%q", resp.StatusCode, body)
	}
	if resp.Header.Get("X-Checksum-Sha256") == "" {
		t.Fatal("missing checksum header")
	}
	for _, p := range []string{
		"/dl/download/" + tag + "/install-panel.sh",
		"/dl/download/latest/install-agent.sh",
		"/dl/latest/download/panel.db",
	} {
		resp, err := http.Get(ts.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%s status = %d, want 404", p, resp.StatusCode)
		}
	}

	resp = login(t, client, ts.URL, "admin")
	resp.Body.Close()
	resp, settings := doJSON(t, client, http.MethodGet, ts.URL+"/api/v1/settings", nil)
	if resp.StatusCode != http.StatusOK || settings["agent_download_source"] != "panel" {
		t.Fatalf("default download source = %v", settings["agent_download_source"])
	}
	resp, _ = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/settings", map[string]any{"public_base_url": ts.URL})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("put settings status = %d", resp.StatusCode)
	}

	resp, boot := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/nodes/bootstrap", map[string]any{
		"name": "isolated", "control_mode": "uplink", "agent_version": tag,
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("bootstrap status = %d body=%v", resp.StatusCode, boot)
	}
	relayBase := ts.URL + "/dl"
	install, _ := boot["install_command"].(string)
	for _, want := range []string{
		"curl -fsSL '" + relayBase + "/download/" + tag + "/install-agent.sh'",
		"LADDER_GITHUB_RELEASES='" + relayBase + "'",
		"LADDER_VERSION='" + tag + "'",
	} {
		if !strings.Contains(install, want) {
			t.Fatalf("install command missing %q:\n%s", want, install)
		}
	}
	if strings.Contains(install, "github.com") {
		t.Fatalf("relay install command still points at GitHub:\n%s", install)
	}
	if up, _ := boot["upgrade_command"].(string); !strings.Contains(up, "LADDER_GITHUB_RELEASES='"+relayBase+"'") {
		t.Fatalf("upgrade command not relayed: %s", up)
	}
	if un, _ := boot["uninstall_command"].(string); !strings.Contains(un, relayBase+"/download/"+tag+"/install-agent.sh") {
		t.Fatalf("uninstall command not relayed: %s", un)
	}

	// The script served by the relay is the verified release file.
	scriptURL := relayBase + "/download/" + tag + "/install-agent.sh"
	resp, err = http.Get(scriptURL)
	if err != nil {
		t.Fatal(err)
	}
	script, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(script), "echo relay") {
		t.Fatalf("relay script = %q", script)
	}

	// Remote upgrade of an offline uplink node queues the relay base.
	node, _ := boot["node"].(map[string]any)
	nodeID, _ := node["id"].(string)
	resp, up2 := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/nodes/"+nodeID+"/upgrade", map[string]any{"version": tag})
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("upgrade status = %d body=%v", resp.StatusCode, up2)
	}
	cmds, err := st.LeaseAgentCommands(nodeID, 10, 60)
	if err != nil || len(cmds) != 1 {
		t.Fatalf("queued commands = %v, %v", cmds, err)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(cmds[0].Payload), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["release_base_url"] != relayBase || payload["version"] != tag {
		t.Fatalf("upgrade payload = %v", payload)
	}

	// A custom download URL bypasses the relay.
	resp, _ = doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/nodes/"+nodeID+"/upgrade", map[string]any{
		"version": tag, "download_url": "https://mirror.example/agent", "sha256": strings.Repeat("a", 64),
	})
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("custom upgrade status = %d", resp.StatusCode)
	}
	cmds, _ = st.LeaseAgentCommands(nodeID, 10, 60)
	if len(cmds) != 1 || strings.Contains(cmds[0].Payload, "release_base_url") {
		t.Fatalf("custom upgrade payload = %v", cmds)
	}

	// Switching to GitHub restores direct download commands.
	resp, _ = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/settings", map[string]any{"agent_download_source": "bogus"})
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid source status = %d", resp.StatusCode)
	}
	resp, _ = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/settings", map[string]any{"agent_download_source": store.AgentDownloadGitHub})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("github source status = %d", resp.StatusCode)
	}
	resp, inst := doJSON(t, client, http.MethodPost, ts.URL+"/api/v1/nodes/"+nodeID+"/install-command?version="+tag, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("install-command status = %d body=%v", resp.StatusCode, inst)
	}
	direct, _ := inst["install_command"].(string)
	if !strings.Contains(direct, "https://github.com/LadderAirport/LadderAirport/releases/download/"+tag+"/install-agent.sh") ||
		strings.Contains(direct, "LADDER_GITHUB_RELEASES") {
		t.Fatalf("github install command = %s", direct)
	}
}
