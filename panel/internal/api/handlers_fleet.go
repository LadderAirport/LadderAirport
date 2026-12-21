package api

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/ladderairport/panel/internal/store"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// DefaultNodeLivenessInterval is how often the local DB liveness loop checks
// for stale reporting nodes and marks them unreachable (zero network I/O).
const DefaultNodeLivenessInterval = 15 * time.Second

type fleetRefreshCall struct {
	done chan struct{}
	ov   FleetOverview
	err  error
}

func classifyRPCError(err error) string {
	if err == nil {
		return "online"
	}
	if st, ok := status.FromError(err); ok {
		switch st.Code() {
		case codes.Unauthenticated, codes.PermissionDenied:
			return "unauthorized"
		}
	}
	// string fallback for wrapped errors
	msg := err.Error()
	if strings.Contains(msg, "Unauthenticated") || strings.Contains(msg, "invalid token") || strings.Contains(msg, "令牌无效") {
		return "unauthorized"
	}
	return "unreachable"
}

// FleetOverview is a PPanel-style multi-node summary.
type FleetOverview struct {
	TotalNodes   int          `json:"total_nodes"`
	OnlineNodes  int          `json:"online_nodes"`
	OfflineNodes int          `json:"offline_nodes"`
	RunningNodes int          `json:"running_nodes"`
	Nodes        []store.Node `json:"nodes"`
	RefreshedAt  int64        `json:"refreshed_at"`
}

func (s *Server) handleFleetOverview(w http.ResponseWriter, r *http.Request) {
	nodes, err := s.Store.ListNodes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	counts, err := s.Store.CountInboundsByNode()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	ov := buildOverview(nodes, counts)
	s.annotateUplinkWS(ov.Nodes)
	writeJSON(w, http.StatusOK, ov)
}

// handleFleetRefresh probes all nodes in parallel, pulls status + metrics, persists cache.
func (s *Server) handleFleetRefresh(w http.ResponseWriter, r *http.Request) {
	ov, err := s.refreshFleet(r.Context(), context.WithoutCancel(r.Context()), false)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ov)
}

// RunNodeLivenessLoop periodically inspects locally persisted report timestamps
// and marks stale nodes unreachable without making any network/gRPC calls.
func (s *Server) RunNodeLivenessLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.Store == nil {
		return
	}
	if interval <= 0 {
		interval = DefaultNodeLivenessInterval
	}
	runOnce := func() {
		cutoff := time.Now().Add(-uplinkStaleAfter()).Unix()
		changed, err := s.Store.MarkStaleReportedNodesUnreachable(cutoff, "节点超过 45 秒未上报")
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("本地节点判活失败：%v", err)
			}
			return
		}
		for _, id := range changed {
			s.publishNodeUpsert(id)
		}
		if _, err := s.Store.MarkStaleFRPClientsOffline(cutoff); err != nil && ctx.Err() == nil {
			log.Printf("本地 FRP 客户端判活失败：%v", err)
		}
	}
	runOnce()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			runOnce()
		}
	}
}

func (s *Server) refreshFleet(waitCtx, runCtx context.Context, skipIfRunning bool) (FleetOverview, error) {
	s.fleetRefreshMu.Lock()
	if call := s.fleetRefreshInFlight; call != nil {
		s.fleetRefreshMu.Unlock()
		if skipIfRunning {
			return FleetOverview{}, nil
		}
		select {
		case <-call.done:
			return call.ov, call.err
		case <-waitCtx.Done():
			return FleetOverview{}, waitCtx.Err()
		}
	}
	call := &fleetRefreshCall{done: make(chan struct{})}
	s.fleetRefreshInFlight = call
	s.fleetRefreshMu.Unlock()

	go func() {
		defer func() {
			s.fleetRefreshMu.Lock()
			if s.fleetRefreshInFlight == call {
				s.fleetRefreshInFlight = nil
			}
			close(call.done)
			s.fleetRefreshMu.Unlock()
		}()
		call.ov, call.err = s.refreshFleetOnce(runCtx)
	}()

	select {
	case <-call.done:
		return call.ov, call.err
	case <-waitCtx.Done():
		return FleetOverview{}, waitCtx.Err()
	}
}

func (s *Server) refreshFleetOnce(ctx context.Context) (FleetOverview, error) {
	nodes, err := s.Store.ListNodes()
	if err != nil {
		return FleetOverview{}, err
	}
	if len(nodes) == 0 {
		return buildOverview(nil, nil), nil
	}

	maxConc := 10
	if s.Runner != nil {
		maxConc = s.Runner.ConcurrencyLimit()
	}
	sem := make(chan struct{}, maxConc)
	var wg sync.WaitGroup
	var mu sync.Mutex
	updated := make([]store.Node, len(nodes))

	for i := range nodes {
		i := i
		n := nodes[i]
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				mu.Lock()
				updated[i] = n
				mu.Unlock()
				return
			}
			refreshed := s.refreshOneNode(ctx, n)
			mu.Lock()
			updated[i] = refreshed
			mu.Unlock()
		}()
	}
	wg.Wait()

	counts, _ := s.Store.CountInboundsByNode()
	ov := buildOverview(updated, counts)
	s.annotateUplinkWS(ov.Nodes)
	return ov, nil
}

// annotateUplinkWS fills UplinkWSConnected for uplink nodes in-place so the UI
// can distinguish a live WS control channel (full gRPC parity) from an uplink
// node that is only reachable via the HTTP report/config-sync fallback.
func (s *Server) annotateUplinkWS(nodes []store.Node) {
	for i := range nodes {
		nodes[i].UplinkWSConnected = s.uplinkWSConnected(nodes[i])
	}
}

func (s *Server) refreshOneNode(parent context.Context, n store.Node) store.Node {
	// Nodes using the standalone reporting plane (all uplink nodes and upgraded
	// push nodes with ReportLastSeenUnix > 0) are never polled over gRPC here.
	if n.ControlMode == store.ControlModeUplink || n.ReportLastSeenUnix > 0 {
		lastReport := max(n.ReportLastSeenUnix, n.UplinkLastSeenUnix)
		if lastReport > 0 && time.Since(time.Unix(lastReport, 0)) > uplinkStaleAfter() {
			cutoff := time.Now().Add(-uplinkStaleAfter()).Unix()
			changed, _ := s.Store.MarkStaleReportedNodesUnreachable(cutoff, "节点超过 45 秒未上报")
			for _, id := range changed {
				s.publishNodeUpsert(id)
			}
			if latest, err := s.Store.GetNode(n.ID); err == nil {
				return *latest
			}
			n.Status = "unreachable"
			n.LastError = "节点超过 45 秒未上报"
		}
		return n
	}
	if strings.TrimSpace(n.Address) == "" {
		return n
	}
	ctx, cancel := context.WithTimeout(parent, s.opTimeout())
	defer cancel()

	client, err := s.liveDial(ctx, n, s.nodeToken(&n))
	if err != nil {
		n.Status = "unreachable"
		n.LastError = fmt.Sprintf("连接节点失败：%v", err)
		n.RuntimeState = ""
		_ = s.Store.UpdateNode(&n)
		return n
	}
	defer func() { _ = client.Close() }()

	ping, err := client.Ping(ctx)
	if err != nil {
		n.Status = classifyRPCError(err)
		n.LastError = err.Error()
		_ = s.Store.UpdateNode(&n)
		return n
	}
	n.Status = "online"
	n.LastSeenUnix = time.Now().Unix()
	applyPingIdentity(&n, ping)
	n.Capabilities = append([]string{}, ping.GetCapabilities()...)
	n.LastError = ""

	if st, err := client.GetStatus(ctx); err == nil {
		n.RuntimeState = st.GetState()
		if st.GetConfigHash() != "" {
			n.ConfigHash = st.GetConfigHash()
		}
		if st.GetLastError() != "" {
			n.LastError = st.GetLastError()
		}
	}
	if m, err := client.GetMetrics(ctx); err == nil {
		n.Connections = m.GetConnections()
		n.UplinkBytes = m.GetUplinkBytes()
		n.DownlinkBytes = m.GetDownlinkBytes()
		n.CPUPercent = m.GetCpuPercent()
		n.MemoryRSSBytes = m.GetMemoryRssBytes()
		n.MetricsAtUnix = time.Now().Unix()
	}
	_ = s.Store.UpdateNode(&n)
	return n
}

func buildOverview(nodes []store.Node, counts map[string]int) FleetOverview {
	ov := FleetOverview{
		Nodes:       []store.Node{},
		RefreshedAt: time.Now().Unix(),
	}
	if nodes == nil {
		return ov
	}
	for _, n := range nodes {
		if counts != nil {
			n.InboundCount = counts[n.ID]
		}
		ov.TotalNodes++
		// Treat legacy "running" (mistakenly written to status) as online.
		if n.Status == "online" || n.Status == "running" {
			ov.OnlineNodes++
			if n.Status == "running" && n.RuntimeState == "" {
				n.RuntimeState = "running"
			}
		}
		if n.RuntimeState == "running" || n.Status == "running" {
			ov.RunningNodes++
		}
		ov.Nodes = append(ov.Nodes, n)
	}
	ov.OfflineNodes = ov.TotalNodes - ov.OnlineNodes
	return ov
}
