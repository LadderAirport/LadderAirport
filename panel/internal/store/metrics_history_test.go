package store

import (
	"path/filepath"
	"testing"
	"time"
)

func openMetricsTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestMetricsHistoryPersistenceThrottlingAndPruning(t *testing.T) {
	st := openMetricsTestStore(t)

	pushNode := &Node{
		Name:        "push-node",
		Address:     "198.51.100.10",
		GRPCPort:    50051,
		Token:       "tok-push",
		Status:      "unknown",
		ControlMode: ControlModePush,
	}
	if err := st.CreateNode(pushNode); err != nil {
		t.Fatalf("CreateNode: %v", err)
	}

	now := time.Now().Unix()
	t0 := now - 600

	// First report persists snapshot + first history point.
	applied, err := st.ApplyNodeReport(pushNode.ID, NodeReport{
		CollectedAtUnix: t0,
		Status:          "online",
		RuntimeState:    "running",
		HasMetrics:      true,
		Connections:     10,
		UplinkBytes:     1000,
		DownlinkBytes:   2000,
		CPUPercent:      2.5,
		MemoryRSSBytes:  64 * 1024 * 1024,
		SysMetrics: &NodeSysMetricsReport{
			CPUPercent:       21.5,
			MemoryTotalBytes: 2048,
			MemoryUsedBytes:  1024,
			DiskTotalBytes:   4096,
			DiskUsedBytes:    2048,
			UplinkBps:        500,
			DownlinkBps:      1500,
		},
	})
	if err != nil || !applied {
		t.Fatalf("ApplyNodeReport t0: applied=%v err=%v", applied, err)
	}

	// 15s later: updates latest snapshot on nodes, throttled out of node_metrics_history.
	applied, err = st.ApplyNodeReport(pushNode.ID, NodeReport{
		CollectedAtUnix: t0 + 15,
		Status:          "online",
		HasMetrics:      true,
		Connections:     12,
		SysMetrics: &NodeSysMetricsReport{
			CPUPercent:  25.0,
			DownlinkBps: 2500,
		},
	})
	if err != nil || !applied {
		t.Fatalf("ApplyNodeReport t0+15: applied=%v err=%v", applied, err)
	}

	got, err := st.GetNode(pushNode.ID)
	if err != nil {
		t.Fatalf("GetNode: %v", err)
	}
	if got.Connections != 12 || got.SysCPUPercent != 25.0 || got.ReportLastSeenUnix != t0+15 {
		t.Fatalf("latest snapshot mismatch: %+v", got)
	}
	if got.UplinkLastSeenUnix != 0 {
		t.Fatalf("push node should not overwrite uplink_last_seen_unix, got %d", got.UplinkLastSeenUnix)
	}

	pts, err := st.ListNodeMetricsHistory(pushNode.ID, t0-10, 100)
	if err != nil {
		t.Fatalf("ListNodeMetricsHistory: %v", err)
	}
	if len(pts) != 1 {
		t.Fatalf("expected 1 throttled history point, got %d", len(pts))
	}

	// Add 4 more points 60s apart.
	for i := int64(1); i <= 4; i++ {
		ts := t0 + i*MetricsHistorySampleInterval
		applied, err = st.ApplyNodeReport(pushNode.ID, NodeReport{
			CollectedAtUnix: ts,
			Status:          "online",
			HasMetrics:      true,
			Connections:     10 + i,
			SysMetrics: &NodeSysMetricsReport{
				CPUPercent: float64(20 + i),
			},
		})
		if err != nil || !applied {
			t.Fatalf("ApplyNodeReport +%d: applied=%v err=%v", i, applied, err)
		}
	}

	pts, err = st.ListNodeMetricsHistory(pushNode.ID, t0-10, 100)
	if err != nil {
		t.Fatalf("ListNodeMetricsHistory: %v", err)
	}
	if len(pts) != 5 {
		t.Fatalf("expected 5 history points, got %d", len(pts))
	}

	// Downsample to 3 points keeping first and last.
	sampled, err := st.ListNodeMetricsHistory(pushNode.ID, t0-10, 3)
	if err != nil {
		t.Fatalf("ListNodeMetricsHistory downsample: %v", err)
	}
	if len(sampled) != 3 || sampled[0].CollectedAtUnix != pts[0].CollectedAtUnix || sampled[2].CollectedAtUnix != pts[4].CollectedAtUnix {
		t.Fatalf("unexpected downsampled points: %+v", sampled)
	}

	// Pruning 8 days in the future deletes all 5 points.
	summary, err := st.PruneExpiredData(time.Unix(now, 0).AddDate(0, 0, MetricsHistoryRetentionDays+1))
	if err != nil {
		t.Fatalf("PruneExpiredData: %v", err)
	}
	if summary.MetricsHistory != 5 {
		t.Fatalf("expected 5 pruned metrics history rows, got %d", summary.MetricsHistory)
	}
}

func TestMarkStaleReportedNodesUnreachableSkipsLegacyPush(t *testing.T) {
	st := openMetricsTestStore(t)
	now := time.Now().Unix()

	reportedPush := &Node{
		Name: "reported-push", Address: "198.51.100.1", GRPCPort: 50051,
		Token: "t1", Status: "online", ControlMode: ControlModePush,
	}
	legacyPush := &Node{
		Name: "legacy-push", Address: "198.51.100.2", GRPCPort: 50051,
		Token: "t2", Status: "online", ControlMode: ControlModePush,
	}
	staleUplink := &Node{
		Name: "stale-uplink", Token: "t3", Status: "online",
		ControlMode: ControlModeUplink, UplinkLastSeenUnix: now - 120,
	}
	for _, n := range []*Node{reportedPush, legacyPush, staleUplink} {
		if err := st.CreateNode(n); err != nil {
			t.Fatalf("CreateNode %s: %v", n.Name, err)
		}
	}
	if _, err := st.ApplyNodeReport(reportedPush.ID, NodeReport{
		CollectedAtUnix: now - 120,
		Status:          "online",
	}); err != nil {
		t.Fatalf("ApplyNodeReport: %v", err)
	}

	changed, err := st.MarkStaleReportedNodesUnreachable(now-45, "节点超过 45 秒未上报")
	if err != nil {
		t.Fatalf("MarkStaleReportedNodesUnreachable: %v", err)
	}
	if len(changed) != 2 {
		t.Fatalf("expected 2 nodes marked unreachable, got %v", changed)
	}

	gotLegacy, _ := st.GetNode(legacyPush.ID)
	if gotLegacy.Status != "online" {
		t.Fatalf("legacy push node should remain online, got %q", gotLegacy.Status)
	}
	gotReported, _ := st.GetNode(reportedPush.ID)
	if gotReported.Status != "unreachable" {
		t.Fatalf("reported push node should be unreachable, got %q", gotReported.Status)
	}
	gotUplink, _ := st.GetNode(staleUplink.ID)
	if gotUplink.Status != "unreachable" {
		t.Fatalf("stale uplink node should be unreachable, got %q", gotUplink.Status)
	}
}
