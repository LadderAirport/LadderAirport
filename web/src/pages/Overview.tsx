import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Card, Chip, Disclosure, EmptyState, Link, Meter, Skeleton, Table, toast } from '@heroui/react'
import { ArrowDown, ArrowUp, ArrowsRotateRight, CircleCheck, Server, TriangleExclamation } from '@gravity-ui/icons'
import {
  fleetOverview,
  fleetRefresh,
  getMeta,
  getPKIStatus,
  listExternalSources,
  listManagedDomains,
  listProtocolCertificates,
  listSubscriptions,
  type ExternalSource,
  type FleetOverview,
  type ManagedDomain,
  type MetaInfo,
  type PKIStatus,
  type ProtocolCertificate,
  type Subscription,
} from '../api/client'
import { PageHeader, StatusChip, errorText, formatRate, relativeTime, LoadError, Stat } from '../components/common'
import { coreVersion, isAgentOutdated, isOnlineStatus, nodeEndpointLabel, statusLabel } from '../lib/nodeDisplay'
import { nodeTone } from '../lib/status'

type Attention = { key: string; tone: 'danger' | 'warning'; title: string; detail?: string; href: string }

const DAY = 86400

const ATTENTION_KEY = 'la-overview-attention-open'

function useStoredFlag(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(() => {
    const stored = localStorage.getItem(key)
    return stored === null ? fallback : stored === '1'
  })
  const update = useCallback(
    (next: boolean) => {
      setValue(next)
      localStorage.setItem(key, next ? '1' : '0')
    },
    [key],
  )
  return [value, update]
}

export default function Overview() {
  const [attentionOpen, setAttentionOpen] = useStoredFlag(ATTENTION_KEY, true)
  const [fleet, setFleet] = useState<FleetOverview | null>(null)
  const [meta, setMeta] = useState<MetaInfo | null>(null)
  const [subs, setSubs] = useState<Subscription[]>([])
  const [sources, setSources] = useState<ExternalSource[]>([])
  const [certs, setCerts] = useState<ProtocolCertificate[]>([])
  const [domains, setDomains] = useState<ManagedDomain[]>([])
  const [pki, setPki] = useState<PKIStatus | null>(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    setError('')
    const [f, m, s, src, c, d, p] = await Promise.allSettled([
      fleetOverview(),
      getMeta(),
      listSubscriptions(),
      listExternalSources(),
      listProtocolCertificates(),
      listManagedDomains(),
      getPKIStatus(),
    ])
    if (f.status === 'fulfilled') setFleet(f.value)
    else setError(errorText(f.reason, '机群状态加载失败'))
    if (m.status === 'fulfilled') setMeta(m.value)
    if (s.status === 'fulfilled') setSubs(s.value ?? [])
    if (src.status === 'fulfilled') setSources(src.value ?? [])
    if (c.status === 'fulfilled') setCerts(c.value ?? [])
    if (d.status === 'fulfilled') setDomains(d.value ?? [])
    if (p.status === 'fulfilled') setPki(p.value)
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 30_000)
    return () => window.clearInterval(timer)
  }, [load])

  async function probeAll() {
    setRefreshing(true)
    try {
      setFleet(await fleetRefresh())
      toast.success('已探测全部节点')
    } catch (err) {
      toast.danger(errorText(err, '探测失败'))
    } finally {
      setRefreshing(false)
    }
  }

  const nodes = useMemo(() => fleet?.nodes ?? [], [fleet])
  const now = Math.floor(Date.now() / 1000)

  const attention = useMemo<Attention[]>(() => {
    const out: Attention[] = []
    for (const node of nodes) {
      if (node.status === 'unreachable' || node.status === 'unauthorized') {
        out.push({
          key: `node-${node.id}`,
          tone: 'danger',
          title: `${node.name} ${statusLabel(node.status)}`,
          detail: node.last_error || `最后上报 ${relativeTime(node.report_last_seen_unix || node.last_seen_unix)}`,
          href: `/nodes/${node.id}`,
        })
      } else if (isOnlineStatus(node.status) && isAgentOutdated(coreVersion(node), meta?.recommended_agent_version)) {
        out.push({
          key: `agent-${node.id}`,
          tone: 'warning',
          title: `${node.name} 的 Agent 可升级`,
          detail: `${coreVersion(node) || '未知'} → ${meta?.recommended_agent_version}`,
          href: `/nodes/${node.id}`,
        })
      }
    }
    for (const cert of certs) {
      const left = cert.not_after_unix - now
      if (cert.last_error) {
        out.push({ key: `cert-${cert.id}`, tone: 'danger', title: `${cert.domains[0]} 证书签发失败`, detail: cert.last_error, href: '/certificates' })
      } else if (cert.not_after_unix > 0 && left < 14 * DAY) {
        out.push({
          key: `cert-${cert.id}`,
          tone: left < 0 ? 'danger' : 'warning',
          title: `${cert.domains[0]} 证书${left < 0 ? '已过期' : `${Math.ceil(left / DAY)} 天后过期`}`,
          href: '/certificates',
        })
      }
    }
    for (const domain of domains) {
      if (domain.last_error) {
        out.push({ key: `dns-${domain.id}`, tone: 'danger', title: `${domain.fqdn} 解析同步失败`, detail: domain.last_error, href: '/certificates' })
      }
    }
    if (pki?.expiring_certificates) {
      out.push({ key: 'pki', tone: 'warning', title: `${pki.expiring_certificates} 张管理面证书即将过期`, href: '/certificates' })
    }
    for (const src of sources) {
      if (!src.enabled) continue
      const total = src.traffic_total_bytes
      if (src.last_error) {
        out.push({ key: `src-${src.id}`, tone: 'danger', title: `外部源 ${src.name} 抓取失败`, detail: src.last_error, href: '/subscriptions?tab=sources' })
      } else if (total > 0 && src.traffic_used_bytes / total >= 0.9) {
        out.push({ key: `src-q-${src.id}`, tone: 'warning', title: `外部源 ${src.name} 流量已用 ${Math.round((src.traffic_used_bytes / total) * 100)}%`, href: '/subscriptions?tab=sources' })
      } else if (src.expire_at_unix > 0 && src.expire_at_unix - now < 7 * DAY) {
        out.push({ key: `src-e-${src.id}`, tone: 'warning', title: `外部源 ${src.name} ${src.expire_at_unix < now ? '已到期' : '即将到期'}`, href: '/subscriptions?tab=sources' })
      }
    }
    return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'danger' ? -1 : 1))
  }, [nodes, certs, domains, pki, sources, meta, now])

  const totalUp = nodes.reduce((sum, n) => sum + (isOnlineStatus(n.status) ? n.sys_uplink_bps ?? 0 : 0), 0)
  const totalDown = nodes.reduce((sum, n) => sum + (isOnlineStatus(n.status) ? n.sys_downlink_bps ?? 0 : 0), 0)
  const activeSubs = subs.filter((s) => s.enabled && !s.disabled).length

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="总览"
        actions={
          <Button variant="secondary" isPending={refreshing} onPress={() => void probeAll()}>
            {!refreshing && <ArrowsRotateRight />}
            探测全部节点
          </Button>
        }
      />
      <LoadError message={error} onRetry={() => void load()} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="在线节点" loading={!fleet}>
          <span className={fleet && fleet.online_nodes < fleet.total_nodes ? 'text-warning' : undefined}>{fleet?.online_nodes ?? 0}</span>
          <span className="text-lg text-muted"> / {fleet?.total_nodes ?? 0}</span>
        </Stat>
        <Stat label="实时上行" loading={!fleet}>
          <ArrowUp className="mr-1 inline size-5 text-muted" />
          {formatRate(totalUp)}
        </Stat>
        <Stat label="实时下行" loading={!fleet}>
          <ArrowDown className="mr-1 inline size-5 text-muted" />
          {formatRate(totalDown)}
        </Stat>
        <Stat label="分发中的订阅" loading={!fleet}>
          {activeSubs}
          <span className="text-lg text-muted"> / {subs.length}</span>
        </Stat>
      </div>

      <Card>
        <Disclosure isExpanded={attentionOpen} onExpandedChange={setAttentionOpen}>
          <Disclosure.Heading>
            <Button slot="trigger" variant="ghost" fullWidth className="justify-between px-2">
              <span className="flex items-center gap-2">
                <Card.Title>需要处理</Card.Title>
                {attention.length > 0 && (
                  <Chip size="sm" variant="soft" color={attention.some((a) => a.tone === 'danger') ? 'danger' : 'warning'}>
                    {attention.length}
                  </Chip>
                )}
              </span>
              <Disclosure.Indicator />
            </Button>
          </Disclosure.Heading>
          <Disclosure.Content>
            <Disclosure.Body className="px-2 pt-3">
              {!fleet ? (
                <Skeleton className="h-12 rounded-lg" />
              ) : attention.length === 0 ? (
                <div className="flex items-center gap-2 py-2 text-success">
                  <CircleCheck />
                  <span className="text-sm">一切正常</span>
                </div>
              ) : (
                <ul className="flex flex-col divide-y divide-separator">
                  {attention.map((item) => (
                    <li key={item.key} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <TriangleExclamation
                        className={`mt-0.5 size-4 shrink-0 ${item.tone === 'danger' ? 'text-danger' : 'text-warning'}`}
                      />
                      <div className="min-w-0 flex-1">
                        <Link href={item.href} className="font-medium">
                          {item.title}
                        </Link>
                        {item.detail && (
                          <p className="truncate text-sm text-muted" title={item.detail}>
                            {item.detail}
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Disclosure.Body>
          </Disclosure.Content>
        </Disclosure>
      </Card>

      <Table>
        <Table.ScrollContainer>
          <Table.Content aria-label="节点" className="min-w-[760px]">
            <Table.Header>
              <Table.Column isRowHeader>节点</Table.Column>
              <Table.Column>状态</Table.Column>
              <Table.Column>入站</Table.Column>
              <Table.Column>CPU</Table.Column>
              <Table.Column>上行 / 下行</Table.Column>
              <Table.Column>最后上报</Table.Column>
            </Table.Header>
            <Table.Body
              items={nodes}
              renderEmptyState={() => (
                <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                  <Server className="size-6 text-muted" />
                  <span className="text-sm text-muted">{fleet ? '还没有节点' : '加载中…'}</span>
                  {fleet && (
                    <Link href="/nodes?add=1" className="text-sm">
                      接入第一台节点
                    </Link>
                  )}
                </EmptyState>
              )}
            >
              {(node) => {
                const online = isOnlineStatus(node.status)
                const cpu = node.sys_cpu_percent
                return (
                  <Table.Row id={node.id} href={`/nodes/${node.id}`}>
                    <Table.Cell>
                      <div className="font-medium">{node.name}</div>
                      <div className="font-mono text-xs text-muted">{nodeEndpointLabel(node)}</div>
                    </Table.Cell>
                    <Table.Cell>
                      <StatusChip tone={nodeTone(node.status)}>{statusLabel(node.status)}</StatusChip>
                    </Table.Cell>
                    <Table.Cell>{node.inbound_count ?? 0}</Table.Cell>
                    <Table.Cell>
                      {online && cpu !== undefined ? (
                        <Meter aria-label="CPU" value={cpu} className="w-24" color={cpu > 85 ? 'danger' : cpu > 60 ? 'warning' : 'default'} size="sm">
                          <Meter.Track>
                            <Meter.Fill />
                          </Meter.Track>
                        </Meter>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm">
                      {online ? `${formatRate(node.sys_uplink_bps)} / ${formatRate(node.sys_downlink_bps)}` : <span className="text-muted">—</span>}
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm text-muted">
                      {relativeTime(node.report_last_seen_unix || node.last_seen_unix)}
                    </Table.Cell>
                  </Table.Row>
                )
              }}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </div>
  )
}

