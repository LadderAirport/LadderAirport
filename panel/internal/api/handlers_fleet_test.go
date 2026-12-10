package api_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ladderairport/panel/internal/api"
	"github.com/ladderairport/panel/internal/store"
)

func TestRunNodeLivenessLoopMarksStaleReportedNodesWithoutDialing(t *testing.T) {
	st := openTestStore(t)
	now := time.Now().Unix()

	reportedPush := &store.Node{
		Name:        "push-reported",
		Address:     "198.51.100.10",
		GRPCPort:    50051,
		Token:       "tok-push",
		Status:      "online",
		ControlMode: store.ControlModePush,
	}
	legacyPush := &store.Node{
		Name:        "push-legacy",
		Address:     "198.51.100.11",
		GRPCPort:    50051,
		Token:       "tok-legacy",
		Status:      "online",
		ControlMode: store.ControlModePush,
	}
	staleUplink := &store.Node{
		Name:               "uplink-stale",
		Token:              "tok-uplink",
		Status:             "online",
		ControlMode:        store.ControlModeUplink,
		UplinkLastSeenUnix: now - 120,
	}
	for _, n := range []*store.Node{reportedPush, legacyPush, staleUplink} {
		if err := st.CreateNode(n); err != nil {
			t.Fatalf("CreateNode %s: %v", n.Name, err)
		}
	}
	if _, err := st.ApplyNodeReport(reportedPush.ID, store.NodeReport{
		CollectedAtUnix: now - 120,
		Status:          "online",
	}); err != nil {
		t.Fatalf("ApplyNodeReport: %v", err)
	}

	var dialCount atomic.Int32
	srv := &api.Server{
		Store: st,
		Dial: func(_ context.Context, _ store.Node, _ string) (api.NodeLive, error) {
			dialCount.Add(1)
			return &mockLive{pingOK: true, metricsOK: true}, nil
		},
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		srv.RunNodeLivenessLoop(ctx, 20*time.Millisecond)
	}()

	time.Sleep(60 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("RunNodeLivenessLoop did not exit after cancel")
	}

	if got := dialCount.Load(); got != 0 {
		t.Fatalf("expected 0 gRPC dials from local liveness loop, got %d", got)
	}

	gotReported, _ := st.GetNode(reportedPush.ID)
	if gotReported.Status != "unreachable" {
		t.Fatalf("reported push node status=%q, want unreachable", gotReported.Status)
	}
	gotLegacy, _ := st.GetNode(legacyPush.ID)
	if gotLegacy.Status != "online" {
		t.Fatalf("legacy push node status=%q, want online", gotLegacy.Status)
	}
	gotUplink, _ := st.GetNode(staleUplink.ID)
	if gotUplink.Status != "unreachable" {
		t.Fatalf("stale uplink node status=%q, want unreachable", gotUplink.Status)
	}
}

func TestFleetRefreshSkipsReportedPushAndCoalescesLegacyPush(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var dialCount atomic.Int32

	ts, client, st := newTestServer(t, nil, func(_ context.Context, n store.Node, _ string) (api.NodeLive, error) {
		if n.Name != "legacy-sg" {
			t.Errorf("unexpected gRPC dial for node %s", n.Name)
		}
		if dialCount.Add(1) == 1 {
			close(started)
		}
		<-release
		return &mockLive{pingOK: true, metricsOK: true}, nil
	})
	resp := login(t, client, ts.URL, "admin")
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status=%d", resp.StatusCode)
	}

	legacyNode := &store.Node{
		Name:        "legacy-sg",
		Address:     "198.51.100.20",
		GRPCPort:    50051,
		Token:       "tok-sg",
		Status:      "unknown",
		ControlMode: store.ControlModePush,
	}
	reportedNode := &store.Node{
		Name:        "reported-hk",
		Address:     "198.51.100.21",
		GRPCPort:    50051,
		Token:       "tok-hk",
		Status:      "online",
		ControlMode: store.ControlModePush,
	}
	for _, n := range []*store.Node{legacyNode, reportedNode} {
		if err := st.CreateNode(n); err != nil {
			t.Fatalf("CreateNode: %v", err)
		}
	}
	if _, err := st.ApplyNodeReport(reportedNode.ID, store.NodeReport{
		CollectedAtUnix: time.Now().Unix(),
		Status:          "online",
		HasMetrics:      true,
		Connections:     9,
	}); err != nil {
		t.Fatalf("ApplyNodeReport: %v", err)
	}

	type callResult struct {
		status int
		body   []byte
		err    error
	}
	var wg sync.WaitGroup
	results := make([]callResult, 2)
	for i := range results {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if idx == 1 {
				<-started
			}
			r, err := client.Post(ts.URL+"/api/v1/fleet/refresh", "application/json", nil)
			if err != nil {
				results[idx] = callResult{err: err}
				return
			}
			defer func() { _ = r.Body.Close() }()
			body, err := io.ReadAll(r.Body)
			results[idx] = callResult{status: r.StatusCode, body: body, err: err}
		}(i)
	}

	<-started
	time.Sleep(30 * time.Millisecond)
	close(release)
	wg.Wait()

	if got := dialCount.Load(); got != 1 {
		t.Fatalf("expected concurrent refresh calls to coalesce into 1 dial for legacy node only, got %d", got)
	}
	for i, res := range results {
		if res.err != nil {
			t.Fatalf("request %d error: %v", i, res.err)
		}
		if res.status != http.StatusOK {
			t.Fatalf("request %d status=%d body=%s", i, res.status, string(res.body))
		}
		var ov api.FleetOverview
		if err := json.Unmarshal(res.body, &ov); err != nil {
			t.Fatalf("request %d decode: %v", i, err)
		}
		if ov.OnlineNodes != 2 || len(ov.Nodes) != 2 {
			t.Fatalf("request %d unexpected overview: %+v", i, ov)
		}
	}
}

func TestFleetEventsSSEAndMetricsHistoryAndCachedSysMetrics(t *testing.T) {
	var dialCount atomic.Int32
	ts, client, st := newTestServer(t, nil, func(_ context.Context, _ store.Node, _ string) (api.NodeLive, error) {
		dialCount.Add(1)
		return &mockLive{pingOK: true, metricsOK: true}, nil
	})
	resp := login(t, client, ts.URL, "admin")
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status=%d", resp.StatusCode)
	}

	node := &store.Node{
		Name:        "push-sse",
		Address:     "198.51.100.30",
		GRPCPort:    50051,
		Token:       "tok-sse",
		Status:      "unknown",
		ControlMode: store.ControlModePush,
	}
	if err := st.CreateNode(node); err != nil {
		t.Fatalf("CreateNode: %v", err)
	}

	sseCtx, cancelSSE := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelSSE()
	sseReq, err := http.NewRequestWithContext(sseCtx, http.MethodGet, ts.URL+"/api/v1/fleet/events", nil)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	sseResp, err := client.Do(sseReq)
	if err != nil {
		t.Fatalf("GET /fleet/events: %v", err)
	}
	defer func() { _ = sseResp.Body.Close() }()
	if sseResp.StatusCode != http.StatusOK {
		t.Fatalf("SSE status=%d", sseResp.StatusCode)
	}

	reader := bufio.NewReader(sseResp.Body)
	readEvent := func() (string, string) {
		var name, data string
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("read SSE: %v", err)
			}
			line = strings.TrimRight(line, "\r\n")
			if line == "" {
				if name != "" || data != "" {
					return name, data
				}
				continue
			}
			if strings.HasPrefix(line, "event: ") {
				name = strings.TrimPrefix(line, "event: ")
			} else if strings.HasPrefix(line, "data: ") {
				data = strings.TrimPrefix(line, "data: ")
			}
		}
	}

	evName, evData := readEvent()
	if evName != "snapshot" {
		t.Fatalf("first SSE event=%q, want snapshot", evName)
	}
	var snap api.FleetOverview
	if err := json.Unmarshal([]byte(evData), &snap); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if snap.TotalNodes != 1 {
		t.Fatalf("snapshot total_nodes=%d, want 1", snap.TotalNodes)
	}

	// Push an HTTP report with sys_metrics for the push node.
	reportPayload := map[string]any{
		"node_id":           node.ID,
		"collected_at_unix": time.Now().Unix(),
		"runtime_state":     "running",
		"connections":       17,
		"uplink_bytes":      1024,
		"downlink_bytes":    4096,
		"cpu_percent":       1.5,
		"memory_rss_bytes":  65536,
		"sys_metrics": map[string]any{
			"cpu_percent":        33.5,
			"memory_total_bytes": 2048,
			"memory_used_bytes":  1024,
			"disk_total_bytes":   8192,
			"disk_used_bytes":    2048,
			"uplink_bps":         1200,
			"downlink_bps":       8400,
		},
	}
	raw, _ := json.Marshal(reportPayload)
	repReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/agent/report", bytes.NewReader(raw))
	repReq.Header.Set("Authorization", "Bearer tok-sse")
	repReq.Header.Set("Content-Type", "application/json")
	repResp, err := http.DefaultClient.Do(repReq)
	if err != nil {
		t.Fatalf("POST /agent/report: %v", err)
	}
	_ = repResp.Body.Close()
	if repResp.StatusCode != http.StatusOK {
		t.Fatalf("report status=%d", repResp.StatusCode)
	}

	evName, evData = readEvent()
	if evName != "node_upsert" {
		t.Fatalf("second SSE event=%q, want node_upsert", evName)
	}
	var upsert struct {
		Node store.Node `json:"node"`
	}
	if err := json.Unmarshal([]byte(evData), &upsert); err != nil {
		t.Fatalf("decode node_upsert: %v", err)
	}
	if upsert.Node.ID != node.ID || upsert.Node.Connections != 17 || upsert.Node.SysCPUPercent != 33.5 {
		t.Fatalf("unexpected node_upsert payload: %+v", upsert.Node)
	}

	// Cached sysmetrics should respond without dialing gRPC.
	sysResp, err := client.Get(ts.URL + "/api/v1/nodes/" + node.ID + "/sysmetrics")
	if err != nil {
		t.Fatalf("GET /sysmetrics: %v", err)
	}
	defer func() { _ = sysResp.Body.Close() }()
	if sysResp.StatusCode != http.StatusOK {
		t.Fatalf("sysmetrics status=%d", sysResp.StatusCode)
	}
	if dialCount.Load() != 0 {
		t.Fatalf("expected cached sysmetrics to avoid gRPC dial, got %d dials", dialCount.Load())
	}

	// History endpoint should return the persisted point.
	histResp, err := client.Get(ts.URL + "/api/v1/nodes/" + node.ID + "/metrics/history?range=1h")
	if err != nil {
		t.Fatalf("GET /metrics/history: %v", err)
	}
	defer func() { _ = histResp.Body.Close() }()
	if histResp.StatusCode != http.StatusOK {
		t.Fatalf("history status=%d", histResp.StatusCode)
	}
	var hist struct {
		Range  string                   `json:"range"`
		Points []store.NodeMetricsPoint `json:"points"`
	}
	if err := json.NewDecoder(histResp.Body).Decode(&hist); err != nil {
		t.Fatalf("decode history: %v", err)
	}
	if hist.Range != "1h" || len(hist.Points) != 1 || hist.Points[0].SysCPUPercent != 33.5 {
		t.Fatalf("unexpected history response: %+v", hist)
	}
}
