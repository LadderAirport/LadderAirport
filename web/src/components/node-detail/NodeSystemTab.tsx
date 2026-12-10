import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Cpu,
  HardDrive,
  MemoryStick,
  RefreshCw,
} from 'lucide-react'
import {
  ApiError,
  getNodeBBR,
  getNodeMetricsHistory,
  getNodeSysmetrics,
  setNodeBBR,
  type MetricsHistoryRange,
  type NodeBBRStatus,
  type NodeMetricsPoint,
  type NodeSysmetrics,
} from '@/api/client'
import { formatBytes, formatTime } from '@/lib/nodeDisplay'
import { toast } from '@/lib/toast'

const POLL_INTERVAL_MS = 15000
const HISTORY_RANGES: MetricsHistoryRange[] = ['1h', '6h', '24h', '7d']

function SparkChart({
  title,
  latestLabel,
  values,
  color,
  maxValue,
}: {
  title: string
  latestLabel: string
  values: number[]
  color: string
  maxValue?: number
}) {
  const width = 320
  const height = 84
  const pad = 6
  const max = maxValue ?? Math.max(...values, 1) * 1.15
  const step = (width - pad * 2) / Math.max(values.length - 1, 1)
  const pts = values.map((v, i) => [
    pad + i * step,
    height - pad - (Math.min(max, Math.max(0, v)) / max) * (height - pad * 2),
  ])
  const line = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`)
    .join(' ')
  const area =
    pts.length > 0
      ? `${line} L${pts[pts.length - 1][0].toFixed(1)},${height - pad} L${pts[0][0].toFixed(1)},${height - pad} Z`
      : ''
  const gradId = `hist-${title.replace(/[^a-zA-Z0-9]/g, '')}-${color.replace('#', '')}`
  return (
    <div className="bg-background p-3 rounded-lg border border-border space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{title}</span>
        <span className="font-mono font-semibold text-foreground">{latestLabel}</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-20 block">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line
          x1={pad}
          y1={height / 2}
          x2={width - pad}
          y2={height / 2}
          stroke="currentColor"
          className="text-border"
          strokeDasharray="3 3"
        />
        {area ? <path d={area} fill={`url(#${gradId})`} /> : null}
        {line ? <path d={line} fill="none" stroke={color} strokeWidth="2" /> : null}
        {pts.length > 0 ? (
          <circle
            cx={pts[pts.length - 1][0]}
            cy={pts[pts.length - 1][1]}
            r="3"
            fill={color}
          />
        ) : null}
      </svg>
    </div>
  )
}

export interface NodeSystemTabProps {
  nodeId: string
}

/** 系统状态：主机 CPU/内存/磁盘/实时速率 + BBR 拥塞控制开关。挂载时加载一次并每 5s 轮询。 */
export function NodeSystemTab({ nodeId }: NodeSystemTabProps) {
  const [sysmetrics, setSysmetrics] = useState<NodeSysmetrics | null>(null)
  const [sysmetricsError, setSysmetricsError] = useState('')
  const [sysmetricsUnsupported, setSysmetricsUnsupported] = useState(false)
  const [bbr, setBBR] = useState<NodeBBRStatus | null>(null)
  const [bbrError, setBBRError] = useState('')
  const [bbrBusy, setBBRBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [historyRange, setHistoryRange] = useState<MetricsHistoryRange>('1h')
  const [historyPoints, setHistoryPoints] = useState<NodeMetricsPoint[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)

  const inFlightRef = useRef(false)
  const unsupportedRef = useRef(false)

  const loadSysmetrics = useCallback(async (live = false) => {
    if (inFlightRef.current || unsupportedRef.current) return
    inFlightRef.current = true
    try {
      const res = await getNodeSysmetrics(nodeId, live ? { live: true } : undefined)
      setSysmetrics(res)
      setSysmetricsError('')
    } catch (err) {
      const message = err instanceof Error ? err.message : '系统状态拉取失败'
      setSysmetricsError(message)
      if (err instanceof ApiError && err.status === 400) {
        // 旧版本 agent 不支持该功能，停止轮询并灰化展示。
        unsupportedRef.current = true
        setSysmetricsUnsupported(true)
      }
    } finally {
      inFlightRef.current = false
    }
  }, [nodeId])

  const loadHistory = useCallback(async (range: MetricsHistoryRange) => {
    setHistoryLoading(true)
    try {
      const res = await getNodeMetricsHistory(nodeId, range)
      setHistoryPoints(res.points ?? [])
    } catch {
      /* keep previous history points on transient failure */
    } finally {
      setHistoryLoading(false)
    }
  }, [nodeId])

  const loadBBR = useCallback(async () => {
    try {
      const res = await getNodeBBR(nodeId)
      setBBR(res)
      setBBRError('')
    } catch (err) {
      setBBRError(err instanceof Error ? err.message : 'BBR 状态拉取失败')
    }
  }, [nodeId])

  useEffect(() => {
    void loadHistory(historyRange)
  }, [historyRange, loadHistory])

  useEffect(() => {
    let cancelled = false
    void Promise.all([loadSysmetrics(false), loadBBR()]).finally(() => {
      if (!cancelled) setLoading(false)
    })
    const timer = window.setInterval(() => void loadSysmetrics(false), POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [loadSysmetrics, loadBBR])

  async function toggleBBR(enabled: boolean) {
    if (!bbr || bbrBusy) return
    const previous = bbr
    setBBR({ ...bbr, bbr_enabled: enabled })
    setBBRBusy(true)
    try {
      const res = await setNodeBBR(nodeId, enabled)
      toast.success(res.message || (enabled ? 'BBR 已启用' : 'BBR 已关闭'))
      await loadBBR()
    } catch (err) {
      setBBR(previous)
      toast.error(err instanceof Error ? err.message : 'BBR 设置失败')
    } finally {
      setBBRBusy(false)
    }
  }

  const memoryPercent = sysmetrics && sysmetrics.memory_total_bytes > 0
    ? Math.min(100, (sysmetrics.memory_used_bytes / sysmetrics.memory_total_bytes) * 100)
    : 0
  const diskPercent = sysmetrics && sysmetrics.disk_total_bytes > 0
    ? Math.min(100, (sysmetrics.disk_used_bytes / sysmetrics.disk_total_bytes) * 100)
    : 0

  return (
    <div className="space-y-6">
      {/* System metrics */}
      <div className="space-y-4 rounded-lg border border-border bg-card/40 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
              <Activity className="h-4 w-4 text-muted-foreground" />
              系统状态
            </h3>
            <p className="text-xs text-muted-foreground">
              优先读取节点定时上报缓存，每 15 秒同步
              {sysmetrics?.collected_at_unix
                ? ` · 采集于 ${formatTime(sysmetrics.collected_at_unix)}`
                : ''}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={sysmetricsUnsupported}
            onClick={() => void loadSysmetrics(true)}
            className="h-8 border-border text-foreground hover:bg-muted gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" /> 实时刷新
          </Button>
        </div>

        {sysmetricsUnsupported ? (
          <div className="opacity-60">
            <Alert variant="warning">
              <AlertDescription className="text-xs">{sysmetricsError}</AlertDescription>
            </Alert>
          </div>
        ) : sysmetricsError && !sysmetrics ? (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">{sysmetricsError}</AlertDescription>
          </Alert>
        ) : loading && !sysmetrics ? (
          <div className="flex items-center justify-center py-10 gap-2 text-sm text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" /> 正在加载系统状态…
          </div>
        ) : sysmetrics ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="bg-background p-3 rounded-lg border border-border space-y-2">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                <Cpu className="h-3 w-3" /> CPU 使用率
              </span>
              <span className="text-lg font-bold text-foreground block">
                {sysmetrics.cpu_percent.toFixed(1)}%
              </span>
              <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, sysmetrics.cpu_percent))}%` }}
                />
              </div>
            </div>

            <div className="bg-background p-3 rounded-lg border border-border space-y-2">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                <MemoryStick className="h-3 w-3" /> 内存
              </span>
              <span className="text-lg font-bold text-foreground block">
                {formatBytes(sysmetrics.memory_used_bytes)}
                <span className="text-xs font-normal text-muted-foreground">
                  {' '}/ {formatBytes(sysmetrics.memory_total_bytes)} ({memoryPercent.toFixed(0)}%)
                </span>
              </span>
              <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${memoryPercent}%` }}
                />
              </div>
            </div>

            <div className="bg-background p-3 rounded-lg border border-border space-y-2">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                <HardDrive className="h-3 w-3" /> 磁盘
              </span>
              <span className="text-lg font-bold text-foreground block">
                {formatBytes(sysmetrics.disk_used_bytes)}
                <span className="text-xs font-normal text-muted-foreground">
                  {' '}/ {formatBytes(sysmetrics.disk_total_bytes)} ({diskPercent.toFixed(0)}%)
                </span>
              </span>
              <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${diskPercent}%` }}
                />
              </div>
            </div>

            <div className="bg-background p-3 rounded-lg border border-border">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                <ArrowUp className="h-3 w-3" /> 上行速率
              </span>
              <span className="text-lg font-bold text-foreground mt-1 block">
                {formatBytes(sysmetrics.uplink_bps)}/s
              </span>
            </div>

            <div className="bg-background p-3 rounded-lg border border-border">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                <ArrowDown className="h-3 w-3" /> 下行速率
              </span>
              <span className="text-lg font-bold text-foreground mt-1 block">
                {formatBytes(sysmetrics.downlink_bps)}/s
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Metrics history charts */}
      <div className="space-y-4 rounded-lg border border-border bg-card/40 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">历史趋势</h3>
            <p className="text-xs text-muted-foreground">
              节点主动上报按 60 秒节流落盘，自动留存最近 7 天样本
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
            {HISTORY_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setHistoryRange(r)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                  historyRange === r
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        {historyLoading && historyPoints.length === 0 ? (
          <div className="flex items-center justify-center py-8 gap-2 text-xs text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" /> 正在加载历史趋势…
          </div>
        ) : historyPoints.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4 text-center">
            该时间范围内暂无历史样本（升级到新版 Agent 后将自动留存）。
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <SparkChart
              title="整机 CPU"
              latestLabel={`${(historyPoints[historyPoints.length - 1]?.sys_cpu_percent ?? 0).toFixed(1)}%`}
              values={historyPoints.map((p) => p.sys_cpu_percent ?? 0)}
              color="#10b981"
              maxValue={100}
            />
            <SparkChart
              title="整机内存"
              latestLabel={`${(
                historyPoints[historyPoints.length - 1]?.sys_memory_total_bytes
                  ? (historyPoints[historyPoints.length - 1].sys_memory_used_bytes /
                      historyPoints[historyPoints.length - 1].sys_memory_total_bytes) *
                    100
                  : 0
              ).toFixed(0)}%`}
              values={historyPoints.map((p) =>
                p.sys_memory_total_bytes > 0
                  ? (p.sys_memory_used_bytes / p.sys_memory_total_bytes) * 100
                  : 0,
              )}
              color="#38bdf8"
              maxValue={100}
            />
            <SparkChart
              title="实时下行速率"
              latestLabel={`${formatBytes(historyPoints[historyPoints.length - 1]?.sys_downlink_bps ?? 0)}/s`}
              values={historyPoints.map((p) => p.sys_downlink_bps ?? 0)}
              color="#a78bfa"
            />
            <SparkChart
              title="活跃连接数"
              latestLabel={`${historyPoints[historyPoints.length - 1]?.connections ?? 0}`}
              values={historyPoints.map((p) => p.connections ?? 0)}
              color="#f59e0b"
            />
          </div>
        )}
      </div>

      {/* BBR congestion control */}
      <div className="space-y-4 rounded-lg border border-border bg-card/40 p-5">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">BBR 拥塞控制</h3>
          <p className="text-xs text-muted-foreground">
            开启 BBR 可提升高延迟链路吞吐；修改后即时生效，无需重启节点。
          </p>
        </div>

        {bbrError ? (
          <div className="opacity-60 space-y-3">
            <Alert variant="warning">
              <AlertDescription className="text-xs">{bbrError}</AlertDescription>
            </Alert>
            <div className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2 pointer-events-none">
              <span className="text-xs text-foreground">启用 BBR</span>
              <Switch checked={false} disabled />
            </div>
          </div>
        ) : loading && !bbr ? (
          <div className="flex items-center justify-center py-6 gap-2 text-sm text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" /> 正在加载 BBR 状态…
          </div>
        ) : bbr ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={bbr.bbr_available ? 'success' : 'secondary'}>
                {bbr.bbr_available ? '内核支持 BBR' : '内核不支持 BBR'}
              </Badge>
              <Badge variant={bbr.bbr_enabled ? 'success' : 'outline'}>
                {bbr.bbr_enabled ? '已启用' : '未启用'}
              </Badge>
              <span className="text-xs text-muted-foreground font-mono">
                拥塞算法 {bbr.current_congestion_control || '—'} · 队列 {bbr.current_qdisc || '—'}
              </span>
            </div>

            {(bbr.supported_controls?.length ?? 0) > 0 && (
              <p className="text-[11px] text-muted-foreground font-mono">
                支持的算法：{bbr.supported_controls.join(', ')}
              </p>
            )}

            <div className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2">
              <div>
                <span className="text-xs text-foreground block">启用 BBR</span>
                {!bbr.bbr_available && (
                  <span className="text-[10px] text-muted-foreground">当前内核不支持 BBR，无法开启</span>
                )}
              </div>
              <Switch
                checked={bbr.bbr_enabled}
                disabled={bbrBusy || !bbr.bbr_available}
                onCheckedChange={(value) => void toggleBBR(value)}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
