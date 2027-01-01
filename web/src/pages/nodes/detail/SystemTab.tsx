import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Chip,
  EmptyState,
  Label,
  Meter,
  Skeleton,
  Switch,
  Table,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react'
import { ArrowDown, ArrowUp, ArrowsRotateRight, ChartLine, PlugConnection } from '@gravity-ui/icons'
import {
  ApiError,
  getNodeBBR,
  getNodeMetricsHistory,
  getNodeSysmetrics,
  setNodeBBR,
  updateNode,
  type MetricsHistoryRange,
  type NetworkInterface,
  type Node,
  type NodeBBRStatus,
  type NodeMetricsPoint,
  type NodeSysmetrics,
} from '../../../api/client'
import { IconAction, errorText, formatRate, relativeTime } from '../../../components/common'
import { formatBytes, formatTime } from '../../../lib/nodeDisplay'
import { MetricChart } from './MetricChart'
import { InterfaceSelect, Section } from './shared'

const POLL_MS = 15_000
const RANGES: MetricsHistoryRange[] = ['1h', '6h', '24h', '7d']

function pct(used?: number, total?: number): number {
  if (!total || !used) return 0
  return Math.min(100, (used / total) * 100)
}

function tone(p: number): 'danger' | 'warning' | 'accent' {
  return p > 90 ? 'danger' : p > 75 ? 'warning' : 'accent'
}

export function SystemTab({
  node,
  ifaces,
  ifacesError,
  onReloadIfaces,
  onNodeSaved,
}: {
  node: Node
  ifaces: NetworkInterface[]
  ifacesError: string
  onReloadIfaces: () => void
  onNodeSaved: (node: Node) => void
}) {
  const nodeId = node.id
  const [sys, setSys] = useState<NodeSysmetrics | null>(null)
  const [sysError, setSysError] = useState('')
  const [unsupported, setUnsupported] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [range, setRange] = useState<MetricsHistoryRange>('1h')
  const [points, setPoints] = useState<NodeMetricsPoint[] | null>(null)
  const [bbr, setBBR] = useState<NodeBBRStatus | null>(null)
  const [bbrError, setBBRError] = useState('')
  const [bbrPending, setBBRPending] = useState(false)
  const [egressPending, setEgressPending] = useState(false)
  const inFlight = useRef(false)
  const unsupportedRef = useRef(false)

  const loadSys = useCallback(
    async (live = false) => {
      if (inFlight.current || unsupportedRef.current) return
      inFlight.current = true
      try {
        setSys(await getNodeSysmetrics(nodeId, live ? { live: true } : undefined))
        setSysError('')
      } catch (err) {
        setSysError(errorText(err, '系统状态获取失败'))
        if (err instanceof ApiError && err.status === 400) {
          unsupportedRef.current = true
          setUnsupported(true)
        }
      } finally {
        inFlight.current = false
      }
    },
    [nodeId],
  )

  const loadBBR = useCallback(async () => {
    try {
      setBBR(await getNodeBBR(nodeId))
      setBBRError('')
    } catch (err) {
      setBBRError(errorText(err, 'BBR 状态获取失败'))
    }
  }, [nodeId])

  useEffect(() => {
    void loadSys()
    void loadBBR()
    const timer = window.setInterval(() => void loadSys(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [loadSys, loadBBR])

  useEffect(() => {
    let stale = false
    getNodeMetricsHistory(nodeId, range)
      .then((res) => !stale && setPoints(res.points ?? []))
      .catch(() => !stale && setPoints((cur) => cur ?? []))
    return () => {
      stale = true
    }
  }, [nodeId, range])

  async function refreshLive() {
    setRefreshing(true)
    await loadSys(true)
    setRefreshing(false)
  }

  async function toggleBBR(enabled: boolean) {
    if (!bbr || bbrPending) return
    const prev = bbr
    setBBR({ ...bbr, bbr_enabled: enabled })
    setBBRPending(true)
    try {
      const res = await setNodeBBR(nodeId, enabled)
      toast.success(res.message || (enabled ? 'BBR 已开启' : 'BBR 已关闭'))
      await loadBBR()
    } catch (err) {
      setBBR(prev)
      toast.danger(errorText(err, 'BBR 设置失败'))
    } finally {
      setBBRPending(false)
    }
  }

  async function setEgress(value: string) {
    if (value === (node.egress_interface || '')) return
    setEgressPending(true)
    try {
      onNodeSaved(await updateNode(nodeId, { egress_interface: value }))
      toast.success(value ? `出口网卡已设为 ${value}，下发后生效` : '出口网卡已恢复系统默认，下发后生效')
    } catch (err) {
      toast.danger(errorText(err, '出口网卡保存失败'))
    } finally {
      setEgressPending(false)
    }
  }

  const memPct = pct(sys?.memory_used_bytes, sys?.memory_total_bytes)
  const diskPct = pct(sys?.disk_used_bytes, sys?.disk_total_bytes)
  const times = (points ?? []).map((p) => p.collected_at_unix)
  const longTime = range === '24h' || range === '7d'

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="主机"
        actions={
          <>
            {sys?.collected_at_unix ? (
              <span className="text-xs text-muted" title={formatTime(sys.collected_at_unix)}>
                {relativeTime(sys.collected_at_unix)}
              </span>
            ) : null}
            <IconAction
              icon={ArrowsRotateRight}
              label="实时采集"
              isPending={refreshing}
              isDisabled={unsupported}
              onPress={() => void refreshLive()}
            />
          </>
        }
      >
        {unsupported ? (
          <Alert status="warning">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>Agent 不支持系统状态</Alert.Title>
              <Alert.Description>{sysError}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : sysError && !sys ? (
          <Alert status="danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{sysError}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : !sys ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
            <UsageMeter label="CPU" value={sys.cpu_percent} detail={`${sys.cpu_percent.toFixed(1)}%`} />
            <UsageMeter
              label="内存"
              value={memPct}
              detail={`${formatBytes(sys.memory_used_bytes)} / ${formatBytes(sys.memory_total_bytes)}`}
            />
            <UsageMeter
              label="磁盘"
              value={diskPct}
              detail={`${formatBytes(sys.disk_used_bytes)} / ${formatBytes(sys.disk_total_bytes)}`}
            />
            <Rate icon={ArrowUp} label="上行" value={formatRate(sys.uplink_bps)} />
            <Rate icon={ArrowDown} label="下行" value={formatRate(sys.downlink_bps)} />
          </div>
        )}
        <dl className="grid grid-cols-2 gap-3 border-t border-separator pt-4 text-sm sm:grid-cols-4">
          <Stat label="sing-box 连接" value={String(node.connections ?? 0)} />
          <Stat label="进程 CPU / 内存" value={`${(node.cpu_percent ?? 0).toFixed(1)}% · ${formatBytes(node.memory_rss_bytes ?? 0)}`} />
          <Stat label="累计上行" value={formatBytes(node.uplink_bytes ?? 0)} />
          <Stat label="累计下行" value={formatBytes(node.downlink_bytes ?? 0)} />
        </dl>
      </Section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">趋势</h2>
          <ToggleButtonGroup
            aria-label="时间范围"
            size="sm"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[range]}
            onSelectionChange={(keys) => {
              const k = [...keys][0] as MetricsHistoryRange | undefined
              if (k) setRange(k)
            }}
          >
            {RANGES.map((r, i) => (
              <ToggleButton key={r} id={r}>
                {i > 0 && <ToggleButtonGroup.Separator />}
                {r}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </div>
        {points === null ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-44 rounded-xl" />
            <Skeleton className="h-44 rounded-xl" />
          </div>
        ) : points.length === 0 ? (
          <EmptyState className="flex flex-col items-center gap-2 rounded-xl bg-surface py-10 text-center">
            <ChartLine className="size-6 text-muted" />
            <span className="text-sm text-muted">这段时间没有样本</span>
          </EmptyState>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <MetricChart
              title="CPU"
              times={times}
              max={100}
              longTime={longTime}
              format={(v) => `${v.toFixed(1)}%`}
              series={[{ label: 'CPU', className: 'text-accent', values: points.map((p) => p.sys_cpu_percent ?? 0) }]}
            />
            <MetricChart
              title="内存"
              times={times}
              max={100}
              longTime={longTime}
              format={(v) => `${v.toFixed(0)}%`}
              series={[
                {
                  label: '内存',
                  className: 'text-warning',
                  values: points.map((p) => pct(p.sys_memory_used_bytes, p.sys_memory_total_bytes)),
                },
              ]}
            />
            <MetricChart
              title="网络"
              times={times}
              longTime={longTime}
              format={formatRate}
              series={[
                { label: '上行', className: 'text-accent', values: points.map((p) => p.sys_uplink_bps ?? 0) },
                { label: '下行', className: 'text-success', values: points.map((p) => p.sys_downlink_bps ?? 0) },
              ]}
            />
            <MetricChart
              title="连接数"
              times={times}
              longTime={longTime}
              format={(v) => String(Math.round(v))}
              series={[{ label: '连接', className: 'text-success', values: points.map((p) => p.connections ?? 0) }]}
            />
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Section title="BBR">
          {bbrError ? (
            <span className="text-sm text-muted">{bbrError}</span>
          ) : !bbr ? (
            <Skeleton className="h-16 rounded-lg" />
          ) : (
            <>
              <Switch isSelected={bbr.bbr_enabled} isDisabled={bbrPending || !bbr.bbr_available} onChange={(v) => void toggleBBR(v)}>
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  {bbr.bbr_available ? '启用 BBR' : '内核不支持 BBR'}
                </Switch.Content>
              </Switch>
              <dl className="grid grid-cols-2 gap-3">
                <Stat label="拥塞控制" value={bbr.current_congestion_control || '—'} mono />
                <Stat label="队列" value={bbr.current_qdisc || '—'} mono />
              </dl>
              {(bbr.supported_controls?.length ?? 0) > 0 && (
                <div className="flex flex-wrap gap-1">
                  {bbr.supported_controls.map((c) => (
                    <Chip key={c} size="sm" variant="soft" color={c === bbr.current_congestion_control ? 'accent' : 'default'}>
                      {c}
                    </Chip>
                  ))}
                </div>
              )}
            </>
          )}
        </Section>

        <Section
          title="网卡"
          actions={<IconAction icon={ArrowsRotateRight} label="刷新网卡" onPress={onReloadIfaces} />}
        >
          <InterfaceSelect
            className="max-w-sm"
            label="出口网卡"
            defaultLabel="系统默认"
            ifaces={ifaces}
            value={node.egress_interface || ''}
            isDisabled={egressPending}
            onChange={(v) => void setEgress(v)}
          />
          {ifacesError && <span className="text-sm text-danger">{ifacesError}</span>}
          <Table>
            <Table.ScrollContainer>
              <Table.Content aria-label="网卡" className="min-w-[520px]">
                <Table.Header>
                  <Table.Column isRowHeader>名称</Table.Column>
                  <Table.Column>地址</Table.Column>
                  <Table.Column>MTU</Table.Column>
                  <Table.Column>状态</Table.Column>
                </Table.Header>
                <Table.Body
                  items={ifaces}
                  renderEmptyState={() => (
                    <EmptyState className="flex flex-col items-center gap-2 py-6 text-center">
                      <PlugConnection className="size-5 text-muted" />
                      <span className="text-sm text-muted">没有网卡数据</span>
                    </EmptyState>
                  )}
                >
                  {(iface) => (
                    <Table.Row id={iface.name}>
                      <Table.Cell>
                        <span className="flex items-center gap-2 font-mono text-sm">
                          {iface.name}
                          {iface.name === node.egress_interface && (
                            <Chip size="sm" color="accent" variant="soft">
                              出口
                            </Chip>
                          )}
                        </span>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-xs">{iface.addresses?.join(', ') || '—'}</span>
                      </Table.Cell>
                      <Table.Cell className="text-sm tabular-nums">{iface.mtu || '—'}</Table.Cell>
                      <Table.Cell>
                        {iface.loopback ? (
                          <Chip size="sm">回环</Chip>
                        ) : (
                          <Chip size="sm" variant="soft" color={iface.up ? 'success' : 'default'}>
                            {iface.up ? 'UP' : 'DOWN'}
                          </Chip>
                        )}
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </Section>
      </div>
    </div>
  )
}

function UsageMeter({ label, value, detail }: { label: string; value: number; detail: string }) {
  return (
    <Meter aria-label={label} value={value} color={tone(value)} className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label>{label}</Label>
        <span className="text-xs tabular-nums text-muted">{detail}</span>
      </div>
      <Meter.Track>
        <Meter.Fill />
      </Meter.Track>
    </Meter>
  )
}

function Rate({ icon: Icon, label, value }: { icon: typeof ArrowUp; label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-1 text-sm text-muted">
        <Icon className="size-3.5" />
        {label}
      </span>
      <span className="text-lg font-semibold tabular-nums">{value}</span>
    </div>
  )
}

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`tabular-nums ${mono ? 'font-mono text-sm' : ''}`}>{value}</dd>
    </div>
  )
}
