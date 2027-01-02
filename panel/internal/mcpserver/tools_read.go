package mcpserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ladderairport/pkg/semver"
)

func readTools() []toolDef {
	return []toolDef{
		readTool("fleet_overview", "机群总览",
			"机群整体状态：节点在线数、实时流量，以及需要处理的事项（离线节点、证书将到期或签发失败、DNS 同步失败、外部源抓取失败或流量/到期告警、可升级的 Agent）。回答「现在有什么问题」时先调用它。",
			fleetOverview),
		readTool("list_nodes", "节点列表",
			"列出节点：名称、地址、控制方式（push/uplink）、客户端类型、在线状态、版本、入站数、当前连接数与 CPU。可按状态或标签过滤。",
			listNodes),
		readTool("get_node", "节点详情",
			"单个节点的完整状态：系统资源、版本、DNS 设置、挂载的入站（不含凭据）、该节点的协议证书与托管域名。",
			getNode),
		readTool("node_logs", "节点日志",
			"抓取一个节点的日志（Agent 与 sing-box）。先取缓冲区最近 tail 行，可再等待 follow_seconds 秒收集新日志；支持按级别、来源、关键词过滤。sing-box 日志形如「[连接号 耗时] inbound/类型[入站名]: 内容」，同一连接号属于同一条连接。只对在线节点可用。",
			nodeLogs),
		readTool("search_fleet_logs", "跨节点搜索日志",
			"在多个在线节点上并发执行同样的日志过滤，按节点分组返回命中行与数量。用于回答「哪些节点在报某个错误」。不指定 nodes 时搜索全部在线节点。",
			searchFleetLogs),
		readTool("node_metrics", "节点指标",
			"节点的 CPU、内存、磁盘、带宽与连接数：当前值和一段时间内的历史曲线（1h、6h、24h、7d）。",
			nodeMetrics),
		readTool("list_inbounds", "入站列表",
			"列出入站模板：协议、端口、传输、TLS 方式，以及挂载到了哪些节点。密码、UUID、私钥等只列出字段名（hidden_params），不返回值。",
			listInbounds),
		readTool("list_subscriptions", "订阅列表",
			"列出订阅：启用状态、所属用户、包含的入站/代理链/外部源，以及名下的订阅级路由规则。不返回订阅令牌和地址。",
			listSubscriptions),
		readTool("preview_subscription", "预览订阅内容",
			"按 sing-box 格式渲染一个订阅，返回结构摘要：每个出站的名称、协议、服务器与端口，分组、路由规则条数。用于检查订阅里有哪些节点、去重与改名后的结果。不返回可导入的完整配置。",
			previewSubscription),
		readTool("list_external_sources", "外部源列表",
			"列出外部订阅源：启用状态、节点数、上次抓取与成功时间、错误、流量与到期。源地址只显示主机名。",
			listExternalSources),
		readTool("list_route_rules", "路由规则列表",
			"列出路由规则：作用范围（global 全局 / subscription 订阅级）、生效订阅、规则条目（匹配类型、匹配值、动作、目标代理链）。",
			listRouteRules),
		readTool("list_proxy_chains", "代理链列表",
			"列出代理链：启用状态与每一跳（节点、入站、拨号地址）。",
			listProxyChains),
		readTool("list_proxy_users", "用户列表",
			"列出代理用户：名称、备注、启用状态、订阅数。不返回凭据。",
			listProxyUsers),
		readTool("list_certificates", "证书列表",
			"协议证书（ACME 签发给入站用）的域名、状态、到期时间与错误，以及管理面 PKI 的概况和 Agent 管理证书。",
			listCertificates),
		readTool("list_managed_domains", "托管域名列表",
			"列出托管域名：绑定节点、记录类型、期望值与实际解析值、同步状态与错误。",
			listManagedDomains),
		readTool("list_frp", "FRP 客户端与隧道",
			"列出托管的 FRP 客户端（在线状态、版本、配置是否已同步）和隧道（类型、端口、域名、所在节点）。不返回令牌。",
			listFRP),
		readTool("list_tasks", "任务列表",
			"最近的批量任务（下发、启动、停止等）及每个节点的执行结果。",
			listTasks),
		readTool("list_audit_logs", "审计日志",
			"自动化审计与 PKI 审计记录，包括通过 MCP 的调用（操作者以 mcp: 开头）。可按操作者前缀过滤。",
			listAuditLogs),
		readTool("preview_node_config", "预览节点配置",
			"生成节点当前应运行的 sing-box 配置，凭据与证书已替换为占位符。用于检查入站、路由规则、出站和 DNS 的实际生成结果。",
			previewNodeConfig),
	}
}

// --- inputs ---

type noInput struct{}

type nodeRef struct {
	Node string `json:"node" jsonschema:"节点 ID 或名称"`
}

type listNodesInput struct {
	Status string `json:"status,omitempty" jsonschema:"按状态过滤：online、offline（含 unreachable/unauthorized）或具体状态值"`
	Label  string `json:"label,omitempty" jsonschema:"只返回带此标签的节点"`
}

type logFilter struct {
	Level  string `json:"level,omitempty" jsonschema:"all（默认）、warn（警告及以上）或 error"`
	Source string `json:"source,omitempty" jsonschema:"all（默认）、proxy（sing-box）或 agent"`
	Grep   string `json:"grep,omitempty" jsonschema:"只保留包含此子串的行，不区分大小写"`
}

type nodeLogsInput struct {
	Node          string `json:"node" jsonschema:"节点 ID 或名称"`
	Tail          int    `json:"tail,omitempty" jsonschema:"先取缓冲区最近多少行，默认 300，上限 2000"`
	FollowSeconds int    `json:"follow_seconds,omitempty" jsonschema:"额外等待新日志的秒数，默认 0，上限 15"`
	MaxLines      int    `json:"max_lines,omitempty" jsonschema:"最多返回多少行（取最新的），默认 200，上限 500"`
	logFilter
}

type searchLogsInput struct {
	Nodes           []string `json:"nodes,omitempty" jsonschema:"节点 ID 或名称；省略时搜索全部在线节点"`
	Tail            int      `json:"tail,omitempty" jsonschema:"每个节点扫描缓冲区最近多少行，默认 1000，上限 2000"`
	MaxLinesPerNode int      `json:"max_lines_per_node,omitempty" jsonschema:"每个节点最多返回多少行命中，默认 20，上限 100"`
	logFilter
}

type metricsInput struct {
	Node  string `json:"node" jsonschema:"节点 ID 或名称"`
	Range string `json:"range,omitempty" jsonschema:"历史范围：1h（默认）、6h、24h、7d"`
}

type subscriptionRef struct {
	Subscription string `json:"subscription" jsonschema:"订阅 ID 或名称"`
}

type routeRulesInput struct {
	Scope string `json:"scope,omitempty" jsonschema:"global 或 subscription；省略时全部返回"`
}

type limitInput struct {
	Limit int `json:"limit,omitempty" jsonschema:"最多返回多少条，默认 50，上限 200"`
}

type auditInput struct {
	Limit       int    `json:"limit,omitempty" jsonschema:"最多返回多少条，默认 50，上限 200"`
	ActorPrefix string `json:"actor_prefix,omitempty" jsonschema:"只返回操作者以此开头的记录，例如 mcp:"`
}

func clamp(v, def, lo, hi int) int {
	if v == 0 {
		return def
	}
	return max(lo, min(v, hi))
}

// --- lookups ---

func (s *Server) nodes(ctx context.Context) ([]obj, error) { return s.getList(ctx, "/nodes", nil) }

// resolveNode accepts a node ID or an exact (case-insensitive) name.
func (s *Server) resolveNode(ctx context.Context, ref string) (obj, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil, fmt.Errorf("必须指定节点")
	}
	nodes, err := s.nodes(ctx)
	if err != nil {
		return nil, err
	}
	var byName []obj
	for _, n := range nodes {
		if str(n, "id") == ref {
			return n, nil
		}
		if strings.EqualFold(str(n, "name"), ref) {
			byName = append(byName, n)
		}
	}
	switch len(byName) {
	case 1:
		return byName[0], nil
	case 0:
		names := make([]string, 0, len(nodes))
		for _, n := range nodes {
			names = append(names, str(n, "name"))
		}
		return nil, fmt.Errorf("节点不存在：%s（现有节点：%s）", ref, strings.Join(names, "、"))
	default:
		return nil, fmt.Errorf("有 %d 个节点都叫 %s，请改用节点 ID", len(byName), ref)
	}
}

func (s *Server) resolveSubscription(ctx context.Context, ref string) (obj, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil, fmt.Errorf("必须指定订阅")
	}
	subs, err := s.getList(ctx, "/subscriptions", nil)
	if err != nil {
		return nil, err
	}
	var byName []obj
	for _, sub := range subs {
		if str(sub, "id") == ref {
			return sub, nil
		}
		if strings.EqualFold(str(sub, "name"), ref) {
			byName = append(byName, sub)
		}
	}
	switch len(byName) {
	case 1:
		return byName[0], nil
	case 0:
		return nil, fmt.Errorf("订阅不存在：%s", ref)
	default:
		return nil, fmt.Errorf("有 %d 个订阅都叫 %s，请改用订阅 ID", len(byName), ref)
	}
}

func isOnline(status string) bool { return status == "online" || status == "running" || status == "ok" }

func isOffline(status string) bool { return status == "unreachable" || status == "unauthorized" }

// --- tools ---

type attention struct {
	Severity string `json:"severity"` // danger | warning
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Detail   string `json:"detail,omitempty"`
	TargetID string `json:"target_id,omitempty"`
}

func fleetOverview(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	fleet, err := s.getObj(ctx, "/fleet/overview", nil)
	if err != nil {
		return nil, "", err
	}
	meta, _ := s.getObj(ctx, "/meta", nil)
	recommended := str(meta, "recommended_agent_version")
	now := time.Now().Unix()
	const day = 86400
	items := []attention{}

	nodes, _ := fleet["nodes"].([]any)
	summaries := []obj{}
	var up, down int64
	for _, raw := range nodes {
		n, _ := raw.(obj)
		summaries = append(summaries, nodeSummary(n))
		u, _ := toInt64(n["sys_uplink_bps"])
		d, _ := toInt64(n["sys_downlink_bps"])
		up, down = up+u, down+d
		status := str(n, "status")
		current := str(n, "core_version")
		if current == "" {
			current = str(n, "agent_version")
		}
		switch {
		case isOffline(status):
			items = append(items, attention{"danger", "node_offline", fmt.Sprintf("%s 离线（%s）", str(n, "name"), status), str(n, "last_error"), str(n, "id")})
		case recommended != "" && semver.IsOutdated(current, recommended):
			items = append(items, attention{"warning", "agent_outdated", str(n, "name") + " 的 Agent 可升级", current + " → " + recommended, str(n, "id")})
		}
	}
	if certs, err := s.getList(ctx, "/protocol-certificates", nil); err == nil {
		for _, c := range certs {
			name := firstString(c["domains"])
			notAfter, _ := toInt64(c["not_after_unix"])
			switch {
			case str(c, "last_error") != "":
				items = append(items, attention{"danger", "certificate_error", name + " 证书签发失败", str(c, "last_error"), str(c, "id")})
			case notAfter > 0 && notAfter-now < 14*day:
				sev, title := "warning", fmt.Sprintf("%s 证书 %d 天后过期", name, (notAfter-now+day-1)/day)
				if notAfter < now {
					sev, title = "danger", name+" 证书已过期"
				}
				items = append(items, attention{sev, "certificate_expiring", title, "", str(c, "id")})
			}
		}
	}
	if domains, err := s.getList(ctx, "/managed-domains", nil); err == nil {
		for _, d := range domains {
			if e := str(d, "last_error"); e != "" {
				items = append(items, attention{"danger", "dns_error", str(d, "fqdn") + " 解析同步失败", e, str(d, "id")})
			}
		}
	}
	if pki, err := s.getObj(ctx, "/pki/status", nil); err == nil {
		if n, _ := toInt64(pki["expiring_certificates"]); n > 0 {
			items = append(items, attention{"warning", "pki_expiring", fmt.Sprintf("%d 张管理面证书即将过期", n), "", ""})
		}
	}
	if sources, err := s.getList(ctx, "/external-sources", nil); err == nil {
		for _, src := range sources {
			if enabled, _ := src["enabled"].(bool); !enabled {
				continue
			}
			total, _ := toInt64(src["traffic_total_bytes"])
			used, _ := toInt64(src["traffic_used_bytes"])
			expire, _ := toInt64(src["expire_at_unix"])
			name := str(src, "name")
			switch {
			case str(src, "last_error") != "":
				items = append(items, attention{"danger", "source_error", "外部源 " + name + " 抓取失败", scrubURLs(str(src, "last_error")), str(src, "id")})
			case total > 0 && used*10 >= total*9:
				items = append(items, attention{"warning", "source_quota", fmt.Sprintf("外部源 %s 流量已用 %d%%", name, used*100/total), "", str(src, "id")})
			case expire > 0 && expire-now < 7*day:
				items = append(items, attention{"warning", "source_expiring", "外部源 " + name + " 即将到期或已到期", "", str(src, "id")})
			}
		}
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Severity == "danger" && items[j].Severity != "danger" })
	return obj{
		"total_nodes":       fleet["total_nodes"],
		"online_nodes":      fleet["online_nodes"],
		"offline_nodes":     fleet["offline_nodes"],
		"uplink_bps":        up,
		"downlink_bps":      down,
		"recommended_agent": recommended,
		"needs_attention":   items,
		"nodes":             summaries,
		"panel_version":     str(meta, "panel_version"),
	}, "", nil
}

func firstString(v any) string {
	if list, ok := v.([]any); ok && len(list) > 0 {
		s, _ := list[0].(string)
		return s
	}
	return ""
}

func listNodes(ctx context.Context, s *Server, in listNodesInput) (any, string, error) {
	nodes, err := s.nodes(ctx)
	if err != nil {
		return nil, "", err
	}
	out := []obj{}
	for _, n := range nodes {
		status := str(n, "status")
		switch in.Status {
		case "":
		case "online":
			if !isOnline(status) {
				continue
			}
		case "offline":
			if !isOffline(status) {
				continue
			}
		default:
			if status != in.Status {
				continue
			}
		}
		if in.Label != "" {
			labels, _ := n["labels"].([]any)
			if !slices.ContainsFunc(labels, func(l any) bool { return l == in.Label }) {
				continue
			}
		}
		out = append(out, nodeSummary(n))
	}
	return obj{"nodes": out, "count": len(out)}, "", nil
}

func getNode(ctx context.Context, s *Server, in nodeRef) (any, string, error) {
	n, err := s.resolveNode(ctx, in.Node)
	if err != nil {
		return nil, "", err
	}
	id := str(n, "id")
	out := obj{"node": nodeDetail(n)}
	if inbounds, err := s.getList(ctx, "/nodes/"+id+"/inbounds", nil); err == nil {
		out["inbounds"] = pickAll(inbounds, inboundView)
	}
	if certs, err := s.getList(ctx, "/protocol-certificates", nil); err == nil {
		out["certificates"] = pickAll(filterBy(certs, "node_id", id), protocolCertView)
	}
	if domains, err := s.getList(ctx, "/managed-domains", nil); err == nil {
		out["managed_domains"] = pickAll(filterBy(domains, "node_id", id), managedDomainView)
	}
	return out, id, nil
}

func filterBy(items []obj, key, value string) []obj {
	out := []obj{}
	for _, it := range items {
		if str(it, key) == value {
			out = append(out, it)
		}
	}
	return out
}

type logLineView struct {
	Time    string `json:"time"`
	Level   string `json:"level"`
	Source  string `json:"source"`
	Message string `json:"message"`
}

func severity(level string) int {
	l := strings.ToLower(level)
	switch {
	case strings.HasPrefix(l, "err"), l == "fatal", l == "panic":
		return 2
	case strings.HasPrefix(l, "warn"):
		return 1
	}
	return 0
}

func (f logFilter) validate() error {
	switch f.Level {
	case "", "all", "warn", "error":
	default:
		return fmt.Errorf("level 只能是 all、warn 或 error")
	}
	switch f.Source {
	case "", "all", "proxy", "agent":
	default:
		return fmt.Errorf("source 只能是 all、proxy 或 agent")
	}
	return nil
}

func (f logFilter) match(l LogLine) bool {
	minSev := map[string]int{"warn": 1, "error": 2}[f.Level]
	if severity(l.Level) < minSev {
		return false
	}
	if f.Source != "" && f.Source != "all" && l.Source != f.Source {
		return false
	}
	return f.Grep == "" || strings.Contains(strings.ToLower(l.Message), strings.ToLower(f.Grep))
}

type logStats struct {
	Scanned int `json:"scanned"`
	Matched int `json:"matched"`
	Errors  int `json:"errors"`
	Warns   int `json:"warnings"`
}

func filterLogs(lines []LogLine, f logFilter, maxLines int) ([]logLineView, logStats, bool) {
	stats := logStats{Scanned: len(lines)}
	matched := []logLineView{}
	for _, l := range lines {
		switch severity(l.Level) {
		case 2:
			stats.Errors++
		case 1:
			stats.Warns++
		}
		if !f.match(l) {
			continue
		}
		source := l.Source
		if source == "" {
			source = "agent"
		}
		matched = append(matched, logLineView{
			Time:    time.UnixMilli(l.TsUnixMs).Format("2006-01-02T15:04:05.000Z07:00"),
			Level:   l.Level,
			Source:  source,
			Message: l.Message,
		})
	}
	stats.Matched = len(matched)
	truncated := len(matched) > maxLines
	if truncated {
		matched = matched[len(matched)-maxLines:]
	}
	return matched, stats, truncated
}

func nodeLogs(ctx context.Context, s *Server, in nodeLogsInput) (any, string, error) {
	if err := in.logFilter.validate(); err != nil {
		return nil, "", err
	}
	n, err := s.resolveNode(ctx, in.Node)
	if err != nil {
		return nil, "", err
	}
	id := str(n, "id")
	tail := clamp(in.Tail, 300, 1, 2000)
	follow := time.Duration(clamp(in.FollowSeconds, 0, 0, 15)) * time.Second
	lines, err := s.cfg.Backend.NodeLogs(ctx, id, tail, follow)
	if err != nil {
		return nil, id, fmt.Errorf("读取 %s 的日志失败：%w", str(n, "name"), err)
	}
	matched, stats, truncated := filterLogs(lines, in.logFilter, clamp(in.MaxLines, 200, 1, 500))
	return obj{
		"node":      str(n, "name"),
		"lines":     matched,
		"stats":     stats,
		"truncated": truncated,
	}, id, nil
}

type nodeLogResult struct {
	Node      string        `json:"node"`
	NodeID    string        `json:"node_id"`
	Error     string        `json:"error,omitempty"`
	Stats     *logStats     `json:"stats,omitempty"`
	Lines     []logLineView `json:"lines,omitempty"`
	Truncated bool          `json:"truncated,omitempty"`
}

func searchFleetLogs(ctx context.Context, s *Server, in searchLogsInput) (any, string, error) {
	if err := in.logFilter.validate(); err != nil {
		return nil, "", err
	}
	var targets []obj
	if len(in.Nodes) == 0 {
		nodes, err := s.nodes(ctx)
		if err != nil {
			return nil, "", err
		}
		for _, n := range nodes {
			if !isOffline(str(n, "status")) {
				targets = append(targets, n)
			}
		}
	} else {
		for _, ref := range in.Nodes {
			n, err := s.resolveNode(ctx, ref)
			if err != nil {
				return nil, "", err
			}
			targets = append(targets, n)
		}
	}
	if len(targets) > 50 {
		return nil, "", fmt.Errorf("一次最多搜索 50 个节点，请用 nodes 缩小范围")
	}
	tail := clamp(in.Tail, 1000, 1, 2000)
	maxLines := clamp(in.MaxLinesPerNode, 20, 1, 100)
	results := make([]nodeLogResult, len(targets))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for i, n := range targets {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			res := nodeLogResult{Node: str(n, "name"), NodeID: str(n, "id")}
			lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			lines, err := s.cfg.Backend.NodeLogs(lctx, res.NodeID, tail, 0)
			if err != nil {
				res.Error = err.Error()
			} else {
				matched, stats, truncated := filterLogs(lines, in.logFilter, maxLines)
				res.Stats, res.Lines, res.Truncated = &stats, matched, truncated
			}
			results[i] = res
		}()
	}
	wg.Wait()
	sort.SliceStable(results, func(i, j int) bool {
		mi, mj := 0, 0
		if results[i].Stats != nil {
			mi = results[i].Stats.Matched
		}
		if results[j].Stats != nil {
			mj = results[j].Stats.Matched
		}
		return mi > mj
	})
	hits := 0
	for _, r := range results {
		if r.Stats != nil && r.Stats.Matched > 0 {
			hits++
		}
	}
	return obj{"nodes_searched": len(results), "nodes_with_matches": hits, "results": results}, "", nil
}

func nodeMetrics(ctx context.Context, s *Server, in metricsInput) (any, string, error) {
	n, err := s.resolveNode(ctx, in.Node)
	if err != nil {
		return nil, "", err
	}
	id := str(n, "id")
	q := url.Values{}
	if in.Range != "" {
		q.Set("range", in.Range)
	}
	hist, err := s.getObj(ctx, "/nodes/"+id+"/metrics/history", q)
	if err != nil {
		return nil, id, err
	}
	points, _ := hist["points"].([]any)
	// Cap the series so a 7-day range stays small: keep every k-th point.
	const maxPoints = 120
	if len(points) > maxPoints {
		step := (len(points) + maxPoints - 1) / maxPoints
		sampled := make([]any, 0, maxPoints+1)
		for i := 0; i < len(points); i += step {
			sampled = append(sampled, points[i])
		}
		if last := points[len(points)-1]; sampled[len(sampled)-1] != any(last) {
			sampled = append(sampled, last)
		}
		points = sampled
	}
	current := pick(nodeDetail(n), "status", "connections", "cpu_percent", "memory_rss_bytes",
		"sys_cpu_percent", "sys_memory_total_bytes", "sys_memory_used_bytes", "sys_disk_total_bytes",
		"sys_disk_used_bytes", "sys_uplink_bps", "sys_downlink_bps", "uplink_bytes", "downlink_bytes",
		"sys_metrics_at_unix")
	return obj{"node": str(n, "name"), "range": hist["range"], "current": current, "history": points}, id, nil
}

func listInbounds(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	inbounds, err := s.getList(ctx, "/inbounds", nil)
	if err != nil {
		return nil, "", err
	}
	mounts, _ := s.getList(ctx, "/node-inbounds", nil)
	byInbound := map[string][]string{}
	for _, m := range mounts {
		byInbound[str(m, "inbound_id")] = append(byInbound[str(m, "inbound_id")], str(m, "node_name"))
	}
	out := []obj{}
	for _, in := range inbounds {
		v := inboundView(in)
		v["nodes"] = append([]string{}, byInbound[str(in, "id")]...)
		out = append(out, v)
	}
	return obj{"inbounds": out, "count": len(out)}, "", nil
}

func listSubscriptions(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	subs, err := s.getList(ctx, "/subscriptions", nil)
	if err != nil {
		return nil, "", err
	}
	plans, _ := s.getList(ctx, "/route-plans", nil)
	sources, _ := s.getList(ctx, "/external-sources", nil)
	users, _ := s.getList(ctx, "/proxy-users", nil)
	sourceName := nameIndex(sources)
	userName := nameIndex(users)
	out := []obj{}
	for _, sub := range subs {
		v := subscriptionView(sub)
		id := str(sub, "id")
		owned := []obj{}
		for _, p := range plans {
			if str(p, "scope") == "subscription" && str(p, "subscription_id") == id {
				rules, _ := p["rules"].([]any)
				owned = append(owned, obj{"id": p["id"], "name": p["name"], "enabled": p["enabled"], "rule_count": len(rules)})
			}
		}
		v["route_rules"] = owned
		if ids, ok := sub["external_source_ids"].([]any); ok {
			names := []string{}
			for _, raw := range ids {
				if sid, _ := raw.(string); sid != "" {
					names = append(names, sourceName[sid])
				}
			}
			v["external_sources"] = names
		}
		if uid := str(sub, "user_id"); uid != "" {
			v["user"] = userName[uid]
		}
		out = append(out, v)
	}
	return obj{"subscriptions": out, "count": len(out)}, "", nil
}

func nameIndex(items []obj) map[string]string {
	out := map[string]string{}
	for _, it := range items {
		out[str(it, "id")] = str(it, "name")
	}
	return out
}

func previewSubscription(ctx context.Context, s *Server, in subscriptionRef) (any, string, error) {
	sub, err := s.resolveSubscription(ctx, in.Subscription)
	if err != nil {
		return nil, "", err
	}
	id := str(sub, "id")
	var cfg obj
	if err := s.getJSON(ctx, "/subscriptions/"+id+"/preview", url.Values{"format": {"singbox"}}, &cfg); err != nil {
		return nil, id, err
	}
	outbounds, _ := cfg["outbounds"].([]any)
	proxies := []obj{}
	groups := []obj{}
	for _, raw := range outbounds {
		o, _ := raw.(obj)
		switch str(o, "type") {
		case "selector", "urltest":
			members, _ := o["outbounds"].([]any)
			groups = append(groups, obj{"name": o["tag"], "type": o["type"], "members": len(members)})
		case "direct", "block", "dns":
		default:
			p := obj{"name": o["tag"], "type": o["type"], "server": o["server"], "port": o["server_port"]}
			if d := str(o, "detour"); d != "" {
				p["detour"] = d
			}
			if tls, ok := o["tls"].(obj); ok {
				if r, ok := tls["reality"].(obj); ok && r["enabled"] == true {
					p["tls"] = "reality"
				} else if tls["enabled"] == true {
					p["tls"] = "tls"
				}
			}
			proxies = append(proxies, p)
		}
	}
	rules := 0
	if route, ok := cfg["route"].(obj); ok {
		if list, ok := route["rules"].([]any); ok {
			rules = len(list)
		}
	}
	return obj{
		"subscription": str(sub, "name"),
		"proxy_count":  len(proxies),
		"proxies":      proxies,
		"groups":       groups,
		"route_rules":  rules,
	}, id, nil
}

func listExternalSources(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	sources, err := s.getList(ctx, "/external-sources", nil)
	if err != nil {
		return nil, "", err
	}
	return obj{"external_sources": pickAll(sources, externalSourceView), "count": len(sources)}, "", nil
}

func listRouteRules(ctx context.Context, s *Server, in routeRulesInput) (any, string, error) {
	plans, err := s.getList(ctx, "/route-plans", nil)
	if err != nil {
		return nil, "", err
	}
	subs, _ := s.getList(ctx, "/subscriptions", nil)
	chains, _ := s.getList(ctx, "/proxy-chains", nil)
	subName, chainName := nameIndex(subs), nameIndex(chains)
	out := []obj{}
	for _, p := range plans {
		if in.Scope != "" && str(p, "scope") != in.Scope {
			continue
		}
		v := pick(p, "id", "name", "scope", "enabled", "sort_order", "created_at_unix", "updated_at_unix")
		if sid := str(p, "subscription_id"); sid != "" {
			v["subscription"] = subName[sid]
			v["subscription_id"] = sid
		}
		rules, _ := p["rules"].([]any)
		items := []obj{}
		for _, raw := range rules {
			r, _ := raw.(obj)
			item := pick(r, "position", "match_type", "match_value", "action", "enabled")
			if cid := str(r, "target_chain_id"); cid != "" {
				item["target_chain"] = chainName[cid]
			}
			items = append(items, item)
		}
		v["rules"] = items
		out = append(out, v)
	}
	return obj{"route_rules": out, "count": len(out)}, "", nil
}

func listProxyChains(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	chains, err := s.getList(ctx, "/proxy-chains", nil)
	if err != nil {
		return nil, "", err
	}
	nodes, _ := s.nodes(ctx)
	inbounds, _ := s.getList(ctx, "/inbounds", nil)
	nodeName, inboundName := nameIndex(nodes), nameIndex(inbounds)
	out := []obj{}
	for _, c := range chains {
		v := pick(c, "id", "name", "enabled", "created_at_unix", "updated_at_unix")
		hops, _ := c["hops"].([]any)
		items := []obj{}
		for _, raw := range hops {
			h, _ := raw.(obj)
			item := pick(h, "position", "dial_address", "dial_port", "tls_skip_verify")
			item["node"] = nodeName[str(h, "node_id")]
			item["inbound"] = inboundName[str(h, "inbound_id")]
			items = append(items, item)
		}
		v["hops"] = items
		out = append(out, v)
	}
	return obj{"proxy_chains": out, "count": len(out)}, "", nil
}

func listProxyUsers(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	users, err := s.getList(ctx, "/proxy-users", nil)
	if err != nil {
		return nil, "", err
	}
	return obj{"proxy_users": pickAll(users, proxyUserView), "count": len(users)}, "", nil
}

func listCertificates(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	certs, err := s.getList(ctx, "/protocol-certificates", nil)
	if err != nil {
		return nil, "", err
	}
	out := obj{"protocol_certificates": pickAll(certs, protocolCertView)}
	if pki, err := s.getObj(ctx, "/pki/status", nil); err == nil {
		out["management_pki"] = pkiStatusView(pki)
	}
	if mgmt, err := s.getList(ctx, "/pki/certificates", nil); err == nil {
		out["management_certificates"] = pickAll(mgmt, managementCertView)
	}
	return out, "", nil
}

func listManagedDomains(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	domains, err := s.getList(ctx, "/managed-domains", nil)
	if err != nil {
		return nil, "", err
	}
	return obj{"managed_domains": pickAll(domains, managedDomainView), "count": len(domains)}, "", nil
}

func listFRP(ctx context.Context, s *Server, _ noInput) (any, string, error) {
	clients, err := s.getList(ctx, "/frp/clients", nil)
	if err != nil {
		return nil, "", err
	}
	tunnels, err := s.getList(ctx, "/frp/tunnels", nil)
	if err != nil {
		return nil, "", err
	}
	return obj{"clients": pickAll(clients, frpClientView), "tunnels": pickAll(tunnels, frpTunnelView)}, "", nil
}

func listTasks(ctx context.Context, s *Server, in limitInput) (any, string, error) {
	tasks, err := s.getList(ctx, "/tasks", nil)
	if err != nil {
		return nil, "", err
	}
	limit := clamp(in.Limit, 50, 1, 200)
	if len(tasks) > limit {
		tasks = tasks[:limit]
	}
	return obj{"tasks": tasks}, "", nil
}

func listAuditLogs(ctx context.Context, s *Server, in auditInput) (any, string, error) {
	limit := clamp(in.Limit, 50, 1, 200)
	logs, err := s.getList(ctx, "/automation/audit-logs", url.Values{"limit": {"1000"}})
	if err != nil {
		return nil, "", err
	}
	pkiLogs, _ := s.getList(ctx, "/pki/audit-logs", nil)
	merged := []obj{}
	for _, l := range logs {
		l["kind"] = "automation"
		merged = append(merged, l)
	}
	for _, l := range pkiLogs {
		l["kind"] = "pki"
		merged = append(merged, l)
	}
	filtered := []obj{}
	for _, l := range merged {
		if in.ActorPrefix == "" || strings.HasPrefix(str(l, "actor"), in.ActorPrefix) {
			filtered = append(filtered, pick(l, "kind", "action", "target_type", "target_id", "node_id", "serial", "actor", "outcome", "detail", "created_at_unix"))
		}
	}
	sort.SliceStable(filtered, func(i, j int) bool {
		a, _ := toInt64(filtered[i]["created_at_unix"])
		b, _ := toInt64(filtered[j]["created_at_unix"])
		return a > b
	})
	if len(filtered) > limit {
		filtered = filtered[:limit]
	}
	return obj{"audit_logs": filtered}, "", nil
}

func previewNodeConfig(ctx context.Context, s *Server, in nodeRef) (any, string, error) {
	n, err := s.resolveNode(ctx, in.Node)
	if err != nil {
		return nil, "", err
	}
	id := str(n, "id")
	status, body, err := s.cfg.Backend.API(ctx, http.MethodPost, "/api/v1/nodes/"+id+"/config/preview", nil)
	if err != nil {
		return nil, id, err
	}
	var cfg any
	if status != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(body, &e)
		return nil, id, &apiError{status: status, msg: e.Error}
	}
	if err := json.Unmarshal(body, &cfg); err != nil {
		return nil, id, fmt.Errorf("解析节点配置失败：%w", err)
	}
	return obj{"node": str(n, "name"), "config": redactConfig(cfg)}, id, nil
}
