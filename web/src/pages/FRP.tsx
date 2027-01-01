import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Chip, Link, Tabs } from '@heroui/react'
import { ArrowsRotateRight, Plus } from '@gravity-ui/icons'
import {
  getFRPLatestRelease,
  getFRPObservations,
  getSettings,
  listFRPClients,
  listFRPNodes,
  listFRPTunnels,
  type FRPLatestRelease,
  type FRPNodeSummary,
  type FRPObservations,
  type ManagedFRPClient,
  type ManagedFRPTunnel,
} from '../api/client'
import { IconAction, LoadError, PageHeader, errorText, Stat } from '../components/common'
import { formatBytes, isAgentOutdated } from '../lib/nodeDisplay'
import { ClientsTab } from './frp/ClientsTab'
import { TunnelsTab } from './frp/TunnelsTab'
import { LiveTab } from './frp/LiveTab'
import { configDrift } from './frp/helpers'

const TABS = ['clients', 'tunnels', 'live'] as const
type Tab = (typeof TABS)[number]

const EMPTY_OBS: FRPObservations = { clients: [], proxies: [], node_errors: [] }

export default function FRPPage() {
  const [params, setParams] = useSearchParams()
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'clients'
  const clientFilter = params.get('client') ?? ''

  const [nodes, setNodes] = useState<FRPNodeSummary[]>([])
  const [clients, setClients] = useState<ManagedFRPClient[]>([])
  const [tunnels, setTunnels] = useState<ManagedFRPTunnel[]>([])
  const [obs, setObs] = useState<FRPObservations>(EMPTY_OBS)
  const [latest, setLatest] = useState<FRPLatestRelease | null>(null)
  const [panelURL, setPanelURL] = useState(window.location.origin)
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState<'client' | 'tunnel' | null>(null)

  const loadObservations = useCallback(async () => {
    try {
      const o = await getFRPObservations()
      setObs({ clients: o.clients ?? [], proxies: o.proxies ?? [], node_errors: o.node_errors ?? [] })
    } catch {
      // Live data is best effort; the node_errors list covers per-node failures.
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [ns, cs, ts] = await Promise.all([listFRPNodes(), listFRPClients(), listFRPTunnels()])
      setNodes(ns ?? [])
      setClients(cs ?? [])
      setTunnels(ts ?? [])
      setError('')
    } catch (err) {
      setError(errorText(err, 'FRP 数据加载失败'))
    } finally {
      setLoaded(true)
      setLoading(false)
    }
    void loadObservations()
  }, [loadObservations])

  useEffect(() => {
    void load()
    getFRPLatestRelease()
      .then((r) => setLatest(r?.version ? r : null))
      .catch(() => undefined)
    getSettings()
      .then((s) => s.public_base_url && setPanelURL(s.public_base_url.replace(/\/+$/, '')))
      .catch(() => undefined)
    const timer = window.setInterval(() => void load(), 20_000)
    return () => window.clearInterval(timer)
  }, [load])

  function update(next: Partial<Record<'tab' | 'client', string>>) {
    const merged = { tab, client: clientFilter, ...next }
    const out: Record<string, string> = {}
    if (merged.tab && merged.tab !== 'clients') out.tab = merged.tab
    if (merged.client) out.client = merged.client
    setParams(out, { replace: true })
  }

  const frpsNodes = nodes.filter((n) => n.enabled)
  const online = clients.filter((c) => c.status === 'online').length
  const enabledTunnels = tunnels.filter((t) => t.enabled).length
  const conns = obs.proxies.reduce((s, p) => s + (p.current_connections || 0), 0)
  const trafficIn = obs.proxies.reduce((s, p) => s + (p.traffic_in_bytes || 0), 0)
  const trafficOut = obs.proxies.reduce((s, p) => s + (p.traffic_out_bytes || 0), 0)
  const clientWarnings = useMemo(
    () =>
      clients.filter(
        (c) => c.last_error || configDrift(c) || (c.status === 'online' && latest?.version && c.version && isAgentOutdated(c.version, latest.version)),
      ).length,
    [clients, latest],
  )

  const primary =
    tab === 'tunnels' ? (
      <Button onPress={() => setCreating('tunnel')} isDisabled={!loaded || clients.length === 0 || frpsNodes.length === 0}>
        <Plus />
        新建隧道
      </Button>
    ) : tab === 'clients' ? (
      <Button onPress={() => setCreating('client')} isDisabled={!loaded}>
        <Plus />
        新建客户端
      </Button>
    ) : null

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="FRP 穿透"
        actions={
          <>
            <IconAction icon={ArrowsRotateRight} label="刷新" variant="tertiary" size="md" isPending={loading} onPress={() => void load()} />
            {primary}
          </>
        }
      />
      <LoadError message={error} onRetry={() => void load()} />

      {loaded && !error && frpsNodes.length === 0 && (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>还没有节点启用 FRPS</Alert.Title>
            <Alert.Description>
              在节点详情的 FRPS 页启用后才能创建隧道。<Link href="/nodes">前往节点</Link>
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="在线客户端" loading={!loaded}>
          {online}
          <span className="text-lg text-muted"> / {clients.length}</span>
        </Stat>
        <Stat label="启用的隧道" loading={!loaded}>
          {enabledTunnels}
          <span className="text-lg text-muted"> / {tunnels.length}</span>
        </Stat>
        <Stat label="当前连接" loading={!loaded}>
          {conns}
        </Stat>
        <Stat label="今日流量 ↓/↑" loading={!loaded}>
          <span className="text-lg">
            {formatBytes(trafficIn)} / {formatBytes(trafficOut)}
          </span>
        </Stat>
      </div>

      <Tabs selectedKey={tab} onSelectionChange={(k) => update({ tab: String(k) })}>
        <Tabs.ListContainer>
          <Tabs.List aria-label="FRP">
            <Tabs.Tab id="clients">
              <span className="flex items-center gap-1.5">
                客户端
                {clientWarnings > 0 && (
                  <Chip size="sm" color="warning" variant="soft">
                    {clientWarnings}
                  </Chip>
                )}
              </span>
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="tunnels">
              隧道
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="live">
              <span className="flex items-center gap-1.5">
                实时
                {obs.node_errors.length > 0 && (
                  <Chip size="sm" color="warning" variant="soft">
                    {obs.node_errors.length}
                  </Chip>
                )}
              </span>
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="clients" className="pt-4">
          <ClientsTab
            clients={clients}
            nodes={nodes}
            latest={latest}
            panelURL={panelURL}
            loaded={loaded}
            creating={creating === 'client'}
            onCreatingChange={(open) => setCreating(open ? 'client' : null)}
            onClientSaved={(saved) =>
              setClients((cur) => (cur.some((c) => c.id === saved.id) ? cur.map((c) => (c.id === saved.id ? saved : c)) : [...cur, saved]))
            }
            onClientDeleted={(id) => {
              setClients((cur) => cur.filter((c) => c.id !== id))
              setTunnels((cur) => cur.filter((t) => t.client_id !== id))
              if (clientFilter === id) update({ client: '' })
            }}
            onShowTunnels={(id) => update({ tab: 'tunnels', client: id })}
            onChanged={() => void load()}
          />
        </Tabs.Panel>
        <Tabs.Panel id="tunnels" className="pt-4">
          <TunnelsTab
            tunnels={tunnels}
            clients={clients}
            nodes={nodes}
            proxies={obs.proxies}
            loaded={loaded}
            clientFilter={clientFilter}
            onClientFilterChange={(id) => update({ client: id })}
            creating={creating === 'tunnel'}
            onCreatingChange={(open) => setCreating(open ? 'tunnel' : null)}
            onTunnelSaved={(saved) => {
              setTunnels((cur) => (cur.some((t) => t.id === saved.id) ? cur.map((t) => (t.id === saved.id ? saved : t)) : [...cur, saved]))
              // Tunnel counts and expected config hashes live on the client rows.
              void listFRPClients().then((cs) => setClients(cs ?? []), () => undefined)
            }}
            onTunnelDeleted={(id) => {
              setTunnels((cur) => cur.filter((t) => t.id !== id))
              void listFRPClients().then((cs) => setClients(cs ?? []), () => undefined)
            }}
          />
        </Tabs.Panel>
        <Tabs.Panel id="live" className="pt-4">
          <LiveTab observations={obs} clients={clients} loaded={loaded} />
        </Tabs.Panel>
      </Tabs>
    </div>
  )
}

