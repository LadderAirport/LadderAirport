package telemetry

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	agentv1 "github.com/ladderairport/proto/gen/go/agent/v1"
)

type fakeSource struct {
	sysErr error
}

func (f *fakeSource) GetStatus(context.Context, *agentv1.GetStatusRequest) (*agentv1.GetStatusResponse, error) {
	return &agentv1.GetStatusResponse{State: "running", ConfigHash: "hash-1"}, nil
}

func (f *fakeSource) GetMetrics(context.Context, *agentv1.GetMetricsRequest) (*agentv1.GetMetricsResponse, error) {
	return &agentv1.GetMetricsResponse{
		Connections:    7,
		UplinkBytes:    1234,
		DownlinkBytes:  5678,
		CpuPercent:     1.8,
		MemoryRssBytes: 42 * 1024 * 1024,
	}, nil
}

func (f *fakeSource) Ping(context.Context, *agentv1.PingRequest) (*agentv1.PingResponse, error) {
	return &agentv1.PingResponse{
		AgentVersion:   "v0.16.0",
		SingboxVersion: "1.11.0",
		CoreVersion:    "v0.16.0",
		Capabilities:   []string{"node-metrics-v1"},
	}, nil
}

func (f *fakeSource) GetNodeMetrics(context.Context, *agentv1.GetNodeMetricsRequest) (*agentv1.GetNodeMetricsResponse, error) {
	if f.sysErr != nil {
		return nil, f.sysErr
	}
	return &agentv1.GetNodeMetricsResponse{
		CpuPercent:       22.5,
		MemoryTotalBytes: 2048,
		MemoryUsedBytes:  1024,
		DiskTotalBytes:   8192,
		DiskUsedBytes:    4096,
		UplinkBps:        3000,
		DownlinkBps:      9000,
	}, nil
}

func TestReportOnceSendsProcessAndSysMetrics(t *testing.T) {
	var mu sync.Mutex
	var gotAuth string
	var gotBody reportPayload

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		gotAuth = r.Header.Get("Authorization")
		if r.URL.Path != "/api/v1/agent/report" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true,"applied":true}`))
	}))
	defer ts.Close()

	rep, err := New(Config{
		PanelURL:          ts.URL,
		NodeID:            "node-1",
		Token:             "secret-tok",
		Interval:          time.Second,
		HTTPClient:        ts.Client(),
		Source:            &fakeSource{},
		ExtraCapabilities: []string{"uplink-ws-v1"},
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := rep.ReportOnce(context.Background()); err != nil {
		t.Fatalf("ReportOnce: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if gotAuth != "Bearer secret-tok" {
		t.Fatalf("auth=%q, want Bearer secret-tok", gotAuth)
	}
	if gotBody.NodeID != "node-1" || gotBody.RuntimeState != "running" || gotBody.Connections != 7 {
		t.Fatalf("unexpected report body: %+v", gotBody)
	}
	if !slices.Contains(gotBody.Capabilities, Capability) || !slices.Contains(gotBody.Capabilities, "uplink-ws-v1") {
		t.Fatalf("missing expected capabilities: %v", gotBody.Capabilities)
	}
	if gotBody.SysMetrics == nil || gotBody.SysMetrics.CPUPercent != 22.5 || gotBody.SysMetrics.DownlinkBps != 9000 {
		t.Fatalf("missing or wrong sys_metrics: %+v", gotBody.SysMetrics)
	}
}

func TestReportOnceOmitsSysMetricsWhenUnsupported(t *testing.T) {
	var gotBody reportPayload
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.WriteHeader(http.StatusOK)
	}))
	defer ts.Close()

	rep, err := New(Config{
		PanelURL:   ts.URL,
		NodeID:     "node-2",
		Token:      "tok",
		HTTPClient: ts.Client(),
		Source:     &fakeSource{sysErr: errors.New("unsupported")},
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := rep.ReportOnce(context.Background()); err != nil {
		t.Fatalf("ReportOnce: %v", err)
	}
	if gotBody.SysMetrics != nil {
		t.Fatalf("expected nil sys_metrics on error, got %+v", gotBody.SysMetrics)
	}
}
