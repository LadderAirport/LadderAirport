// Package telemetry implements the standalone Agent→Panel reporting plane.
// Both push and uplink nodes run this reporter over HTTP POST /api/v1/agent/report,
// completely decoupled from the control plane (mTLS gRPC or WebSocket).
package telemetry

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/ladderairport/agent/internal/panelhttp"
	agentv1 "github.com/ladderairport/proto/gen/go/agent/v1"
)

const (
	// Capability advertises standalone HTTP telemetry reporting in Ping/report capabilities.
	Capability = "telemetry-v1"
	// DefaultInterval is the default interval between status/metrics reports.
	DefaultInterval = 15 * time.Second
	maxBackoff      = 60 * time.Second
)

// Source is the local Agent control surface queried for telemetry snapshots.
// It is satisfied by *control.Server.
type Source interface {
	GetStatus(context.Context, *agentv1.GetStatusRequest) (*agentv1.GetStatusResponse, error)
	GetMetrics(context.Context, *agentv1.GetMetricsRequest) (*agentv1.GetMetricsResponse, error)
	Ping(context.Context, *agentv1.PingRequest) (*agentv1.PingResponse, error)
	GetNodeMetrics(context.Context, *agentv1.GetNodeMetricsRequest) (*agentv1.GetNodeMetricsResponse, error)
}

// Config configures a standalone telemetry Reporter.
type Config struct {
	PanelURL          string
	NodeID            string
	Token             string
	Interval          time.Duration
	HTTPClient        *http.Client
	Source            Source
	ExtraCapabilities []string
}

type sysMetricsPayload struct {
	CPUPercent       float64 `json:"cpu_percent"`
	MemoryTotalBytes uint64  `json:"memory_total_bytes"`
	MemoryUsedBytes  uint64  `json:"memory_used_bytes"`
	DiskTotalBytes   uint64  `json:"disk_total_bytes"`
	DiskUsedBytes    uint64  `json:"disk_used_bytes"`
	UplinkBps        uint64  `json:"uplink_bps"`
	DownlinkBps      uint64  `json:"downlink_bps"`
}

type reportPayload struct {
	NodeID          string             `json:"node_id"`
	CollectedAtUnix int64              `json:"collected_at_unix"`
	RuntimeState    string             `json:"runtime_state"`
	ConfigHash      string             `json:"config_hash"`
	LastError       string             `json:"last_error"`
	AgentVersion    string             `json:"agent_version"`
	SingboxVersion  string             `json:"singbox_version"`
	CoreVersion     string             `json:"core_version,omitempty"`
	CoreCommit      string             `json:"core_commit,omitempty"`
	ClientType      string             `json:"client_type,omitempty"`
	ClientVersion   string             `json:"client_version,omitempty"`
	LuciVersion     string             `json:"luci_version,omitempty"`
	Capabilities    []string           `json:"capabilities"`
	Connections     int64              `json:"connections"`
	UplinkBytes     int64              `json:"uplink_bytes"`
	DownlinkBytes   int64              `json:"downlink_bytes"`
	CPUPercent      float64            `json:"cpu_percent"`
	MemoryRSSBytes  int64              `json:"memory_rss_bytes"`
	SysMetrics      *sysMetricsPayload `json:"sys_metrics,omitempty"`
}

// Reporter periodically pushes node status, process metrics, and host
// sysmetrics to Panel over HTTP.
type Reporter struct {
	cfg       Config
	endpoint  string
	triggerCh chan struct{}
}

// New validates cfg and creates a Reporter.
func New(cfg Config) (*Reporter, error) {
	if strings.TrimSpace(cfg.PanelURL) == "" || strings.TrimSpace(cfg.NodeID) == "" || strings.TrimSpace(cfg.Token) == "" {
		return nil, fmt.Errorf("必须提供 Panel URL、节点 ID 和令牌")
	}
	if cfg.Source == nil {
		return nil, fmt.Errorf("必须提供本地指标采集源")
	}
	if cfg.Interval <= 0 {
		cfg.Interval = DefaultInterval
	}
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = panelhttp.NewClient()
	}
	return &Reporter{
		cfg:       cfg,
		endpoint:  strings.TrimRight(cfg.PanelURL, "/") + "/api/v1/agent/report",
		triggerCh: make(chan struct{}, 1),
	}, nil
}

// TriggerNow requests an immediate out-of-band report (non-blocking).
func (r *Reporter) TriggerNow() {
	if r == nil {
		return
	}
	select {
	case r.triggerCh <- struct{}{}:
	default:
	}
}

// Run pushes an initial report immediately, then loops until ctx is cancelled,
// applying capped exponential backoff when Panel is unreachable.
func (r *Reporter) Run(ctx context.Context) {
	wait := r.nextDelay(r.ReportOnce(ctx), 0)
	failStreak := 0
	if wait > r.cfg.Interval {
		failStreak = 1
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-r.triggerCh:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			err := r.ReportOnce(ctx)
			if err != nil {
				failStreak++
			} else {
				failStreak = 0
			}
			timer.Reset(r.nextDelay(err, failStreak))
		case <-timer.C:
			err := r.ReportOnce(ctx)
			if err != nil {
				failStreak++
			} else {
				failStreak = 0
			}
			timer.Reset(r.nextDelay(err, failStreak))
		}
	}
}

func (r *Reporter) nextDelay(err error, failStreak int) time.Duration {
	if err == nil {
		return r.cfg.Interval
	}
	delay := r.cfg.Interval
	for i := 0; i < failStreak && delay < maxBackoff; i++ {
		delay *= 2
	}
	if delay > maxBackoff {
		delay = maxBackoff
	}
	return delay
}

// ReportOnce collects a single telemetry snapshot and POSTs it to Panel.
func (r *Reporter) ReportOnce(ctx context.Context) error {
	st, err := r.cfg.Source.GetStatus(ctx, &agentv1.GetStatusRequest{})
	if err != nil {
		log.Printf("数据上报读取节点状态失败：%v", err)
		return err
	}
	metrics, _ := r.cfg.Source.GetMetrics(ctx, &agentv1.GetMetricsRequest{})
	ping, _ := r.cfg.Source.Ping(ctx, &agentv1.PingRequest{})
	sysMetrics, sysErr := r.cfg.Source.GetNodeMetrics(ctx, &agentv1.GetNodeMetricsRequest{})

	body := reportPayload{
		NodeID:          r.cfg.NodeID,
		CollectedAtUnix: time.Now().Unix(),
		RuntimeState:    st.GetState(),
		ConfigHash:      st.GetConfigHash(),
		LastError:       st.GetLastError(),
	}
	caps := make([]string, 0, 8)
	if ping != nil {
		body.AgentVersion = ping.GetAgentVersion()
		body.SingboxVersion = ping.GetSingboxVersion()
		body.CoreVersion = ping.GetCoreVersion()
		body.CoreCommit = ping.GetCoreCommit()
		body.ClientType = ping.GetClientType()
		body.ClientVersion = ping.GetClientVersion()
		body.LuciVersion = ping.GetLuciVersion()
		caps = append(caps, ping.GetCapabilities()...)
	}
	if !slices.Contains(caps, Capability) {
		caps = append(caps, Capability)
	}
	for _, extra := range r.cfg.ExtraCapabilities {
		if extra != "" && !slices.Contains(caps, extra) {
			caps = append(caps, extra)
		}
	}
	body.Capabilities = caps

	if metrics != nil {
		body.Connections = metrics.GetConnections()
		body.UplinkBytes = metrics.GetUplinkBytes()
		body.DownlinkBytes = metrics.GetDownlinkBytes()
		body.CPUPercent = metrics.GetCpuPercent()
		body.MemoryRSSBytes = metrics.GetMemoryRssBytes()
	}
	if sysErr == nil && sysMetrics != nil {
		body.SysMetrics = &sysMetricsPayload{
			CPUPercent:       sysMetrics.GetCpuPercent(),
			MemoryTotalBytes: sysMetrics.GetMemoryTotalBytes(),
			MemoryUsedBytes:  sysMetrics.GetMemoryUsedBytes(),
			DiskTotalBytes:   sysMetrics.GetDiskTotalBytes(),
			DiskUsedBytes:    sysMetrics.GetDiskUsedBytes(),
			UplinkBps:        sysMetrics.GetUplinkBps(),
			DownlinkBps:      sysMetrics.GetDownlinkBps(),
		}
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+r.cfg.Token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := r.cfg.HTTPClient.Do(req)
	if err != nil {
		log.Printf("数据上报请求失败：%v", err)
		return err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
	if resp.StatusCode >= 300 {
		err = fmt.Errorf("Panel 返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
		log.Printf("数据上报被拒绝：%v", err)
		return err
	}
	return nil
}
