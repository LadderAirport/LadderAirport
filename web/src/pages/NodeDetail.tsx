import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Breadcrumbs, Button, Chip, Dropdown, EmptyState, Label, Link, Skeleton, Tabs, toast, type Key } from '@heroui/react'
import {
  ArrowUpFromLine,
  ArrowsRotateRight,
  CloudArrowUpIn,
  Ellipsis,
  Play,
  Server,
  Stop,
  TrashBin,
} from '@gravity-ui/icons'
import {
  ApiError,
  applyNode,
  deleteNode,
  getMeta,
  listNodeInterfaces,
  listNodes,
  probeNode,
  startNode,
  stopNode,
  upgradeNode,
  type MetaInfo,
  type NetworkInterface,
  type Node,
  type Task,
} from '../api/client'
import { IconAction, LoadError, StatusChip, errorText } from '../components/common'
import { confirm } from '../components/confirm'
import {
  coreVersion,
  isAgentOutdated,
  isOnlineStatus,
  linuxReleaseUpgradeAllowed,
  nodeEndpointLabel,
  runtimeLabel,
  statusLabel,
  taskStatusLabel,
} from '../lib/nodeDisplay'
import { nodeTone } from '../lib/status'
import { useUnsavedNavigation } from '../lib/useUnsavedNavigation'
import { OverviewTab } from './nodes/detail/OverviewTab'
import { InboundsTab } from './nodes/detail/InboundsTab'
import { SystemTab } from './nodes/detail/SystemTab'
import { DNSTab } from './nodes/detail/DNSTab'
import { FRPSTab } from './nodes/detail/FRPSTab'
import { OpsTab } from './nodes/detail/OpsTab'

const TABS = [
  { id: 'overview', label: '概况' },
  { id: 'inbounds', label: '入站' },
  { id: 'system', label: '系统' },
  { id: 'dns', label: 'DNS' },
  { id: 'frps', label: 'FRPS' },
  { id: 'ops', label: '运维' },
] as const

type TabId = (typeof TABS)[number]['id']
type EditableTab = 'overview' | 'inbounds' | 'dns' | 'frps'

const POLL_MS = 20_000

export default function NodeDetailPage() {
  const { id = '' } = useParams()
  // Remount per node so in-flight requests of the previous node cannot leak in.
  return <NodeDetail key={id} id={id} />
}

function NodeDetail({ id }: { id: string }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const rawTab = params.get('tab')
  const tab: TabId = TABS.some((t) => t.id === rawTab) ? (rawTab as TabId) : 'overview'

  const [node, setNode] = useState<Node | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState('')
  const [meta, setMeta] = useState<MetaInfo | null>(null)
  const [ifaces, setIfaces] = useState<NetworkInterface[]>([])
  const [ifacesError, setIfacesError] = useState('')
  const [busy, setBusy] = useState<'' | 'apply' | 'start' | 'stop' | 'probe' | 'upgrade' | 'delete'>('')
  const [dirty, setDirty] = useState<Record<EditableTab, boolean>>({ overview: false, inbounds: false, dns: false, frps: false })

  const anyDirty = Object.values(dirty).some(Boolean)
  const allowNext = useUnsavedNavigation({ active: anyDirty })

  const reporters = useMemo(() => {
    const make = (key: EditableTab) => (d: boolean) => setDirty((m) => (m[key] === d ? m : { ...m, [key]: d }))
    return { overview: make('overview'), inbounds: make('inbounds'), dns: make('dns'), frps: make('frps') }
  }, [])

  const loadNode = useCallback(async () => {
    try {
      const nodes = await listNodes()
      const found = (nodes ?? []).find((n) => n.id === id)
      if (!found) {
        setMissing(true)
        return
      }
      setNode(found)
      setError('')
    } catch (err) {
      setError(errorText(err, '节点加载失败'))
    }
  }, [id])

  const loadIfaces = useCallback(async () => {
    try {
      const res = await listNodeInterfaces(id)
      setIfaces(res.interfaces ?? [])
      setIfacesError('')
    } catch (err) {
      setIfacesError(errorText(err, '网卡获取失败'))
    }
  }, [id])

  useEffect(() => {
    void loadNode()
    void loadIfaces()
    getMeta()
      .then(setMeta)
      .catch(() => undefined)
    const timer = window.setInterval(() => void loadNode(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [loadNode, loadIfaces])

  useEffect(() => {
    if (!anyDirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [anyDirty])

  function selectTab(key: Key) {
    // Tabs keep their drafts mounted, so switching tabs never loses edits.
    allowNext()
    setParams(
      (p) => {
        const next = new URLSearchParams(p)
        if (key === 'overview') next.delete('tab')
        else next.set('tab', String(key))
        return next
      },
      { replace: true },
    )
  }

  function reportTask(action: string, task: Task) {
    const result = task.results?.[0]
    const text = `${action}${result?.ok ? '成功' : '失败'}${result?.message ? `：${result.message}` : task.status ? `：${taskStatusLabel(task.status)}` : ''}`
    if (result?.ok) toast.success(text)
    else toast.danger(text)
  }

  async function lifecycle(action: 'apply' | 'start' | 'stop') {
    if (busy || !node) return
    if (action === 'stop') {
      const ok = await confirm({ title: `停止 ${node.name} 的代理服务`, body: '连接到此节点的客户端会断开。', action: '停止' })
      if (!ok) return
    }
    setBusy(action)
    try {
      const fn = action === 'apply' ? applyNode : action === 'start' ? startNode : stopNode
      reportTask(action === 'apply' ? '下发' : action === 'start' ? '启动' : '停止', await fn(id))
      void loadNode()
    } catch (err) {
      toast.danger(errorText(err, '操作失败'))
    } finally {
      setBusy('')
    }
  }

  async function probe() {
    if (busy) return
    setBusy('probe')
    try {
      const res = await probeNode(id)
      if (res.node) setNode(res.node)
      if (isOnlineStatus(res.node?.status)) toast.success(`在线${res.singbox_version ? ` · sing-box ${res.singbox_version}` : ''}`)
      else toast.danger(`${statusLabel(res.node?.status)}${res.node?.last_error ? `：${res.node.last_error}` : ''}`)
    } catch (err) {
      toast.danger(errorText(err, '探测失败'))
    } finally {
      setBusy('')
    }
  }

  async function upgrade() {
    if (busy || !node) return
    const target = meta?.recommended_agent_version
    const ok = await confirm({
      title: '升级 Agent',
      body: `${coreVersion(node) || '未知'} → ${target || '最新'}，Agent 会重启，代理短暂中断。`,
      action: '升级',
    })
    if (!ok) return
    setBusy('upgrade')
    try {
      const res = await upgradeNode(id)
      if (res.ok) toast.success(res.message || '升级已开始')
      else toast.danger(res.message || '升级失败')
      void loadNode()
    } catch (err) {
      toast.danger(errorText(err, '升级失败'))
    } finally {
      setBusy('')
    }
  }

  async function remove() {
    if (busy || !node) return
    const ok = await confirm({
      title: `删除节点 ${node.name}`,
      body: '节点配置、入站关联和 FRPS 设置会一起删除，Agent 不会被卸载。',
      action: '删除',
      danger: true,
    })
    if (!ok) return
    setBusy('delete')
    try {
      await deleteNode(id)
      toast.success('节点已删除')
      allowNext()
      navigate('/nodes')
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        allowNext()
        navigate('/nodes')
        return
      }
      toast.danger(errorText(err, '删除失败'))
      setBusy('')
    }
  }

  if (missing) {
    return (
      <div className="flex flex-col gap-6">
        <Back />
        <EmptyState className="flex flex-col items-center gap-3 py-16 text-center">
          <Server className="size-8 text-muted" />
          <span className="text-sm text-muted">节点不存在或已删除</span>
          <Link href="/nodes" className="text-sm">
            返回节点列表
          </Link>
        </EmptyState>
      </div>
    )
  }

  if (!node) {
    return (
      <div className="flex flex-col gap-6">
        <Back />
        {error ? (
          <LoadError message={error} onRetry={() => void loadNode()} />
        ) : (
          <>
            <Skeleton className="h-10 w-64 rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-64 w-full rounded-xl" />
          </>
        )}
      </div>
    )
  }

  const online = isOnlineStatus(node.status)
  const running = node.runtime_state === 'running'
  const version = coreVersion(node)
  const installed = Boolean(node.agent_version || node.last_seen_unix || node.uplink_last_seen_unix || node.pki_cert_serial)
  const canUpgrade = linuxReleaseUpgradeAllowed(node.client_type)
  const outdated = installed && canUpgrade && isAgentOutdated(version, meta?.recommended_agent_version)
  const uplink = node.control_mode === 'uplink'

  const panel = (tid: TabId, content: ReactNode, forceMount = false) => (
    <Tabs.Panel id={tid} shouldForceMount={forceMount} className="data-[inert=true]:hidden">
      {content}
    </Tabs.Panel>
  )

  return (
    <div className="flex flex-col gap-6">
      <Back name={node.name} />

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{node.name}</h1>
            <StatusChip tone={nodeTone(node.status)}>{statusLabel(node.status)}</StatusChip>
            {node.runtime_state && (
              <StatusChip tone={running ? 'success' : node.runtime_state === 'error' ? 'danger' : 'default'}>
                sing-box {runtimeLabel(node.runtime_state)}
              </StatusChip>
            )}
            <Chip size="sm" variant="soft">
              {uplink ? `uplink · ${node.uplink_ws_connected ? '实时' : 'HTTP'}` : 'push'}
            </Chip>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span className="font-mono">{nodeEndpointLabel(node)}</span>
            {node.labels?.map((l) => (
              <Chip key={l} size="sm">
                {l}
              </Chip>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <IconAction
            icon={ArrowsRotateRight}
            label="探测"
            variant="secondary"
            size="md"
            isPending={busy === 'probe'}
            isDisabled={!!busy && busy !== 'probe'}
            onPress={() => void probe()}
          />
          {outdated && (
            <Button variant="secondary" isPending={busy === 'upgrade'} isDisabled={!!busy} onPress={() => void upgrade()}>
              {busy !== 'upgrade' && <ArrowUpFromLine />}
              升级到 {meta?.recommended_agent_version}
            </Button>
          )}
          {running ? (
            <Button variant="secondary" isPending={busy === 'stop'} isDisabled={!!busy} onPress={() => void lifecycle('stop')}>
              {busy !== 'stop' && <Stop />}
              停止
            </Button>
          ) : (
            <Button variant="secondary" isPending={busy === 'start'} isDisabled={!!busy} onPress={() => void lifecycle('start')}>
              {busy !== 'start' && <Play />}
              启动
            </Button>
          )}
          <Button isPending={busy === 'apply'} isDisabled={!!busy} onPress={() => void lifecycle('apply')}>
            {busy !== 'apply' && <CloudArrowUpIn />}
            下发配置
          </Button>
          <Dropdown>
            <Button isIconOnly variant="ghost" aria-label="更多操作" isDisabled={!!busy}>
              <Ellipsis />
            </Button>
            <Dropdown.Popover placement="bottom end">
              <Dropdown.Menu
                disabledKeys={installed && canUpgrade && online ? [] : ['upgrade']}
                onAction={(key) => {
                  if (key === 'upgrade') void upgrade()
                  if (key === 'delete') void remove()
                }}
              >
                {!outdated ? (
                  <Dropdown.Item id="upgrade" textValue="重新升级 Agent">
                    <ArrowUpFromLine className="size-4 shrink-0 text-muted" />
                    <Label>重新升级 Agent</Label>
                  </Dropdown.Item>
                ) : null}
                <Dropdown.Item id="delete" textValue="删除节点" variant="danger">
                  <TrashBin className="size-4 shrink-0 text-danger" />
                  <Label>删除节点</Label>
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </div>
      </header>

      {error && <LoadError message={error} onRetry={() => void loadNode()} />}

      <Tabs selectedKey={tab} onSelectionChange={selectTab}>
        <Tabs.ListContainer>
          <Tabs.List aria-label="节点分区">
            {TABS.map((t) => (
              <Tabs.Tab key={t.id} id={t.id}>
                <span className="flex items-center gap-1.5">
                  {t.label}
                  {t.id === 'inbounds' && (node.inbound_count ?? 0) > 0 && <span className="text-xs text-muted">{node.inbound_count}</span>}
                  {t.id in dirty && dirty[t.id as EditableTab] && <span aria-label="未保存" className="size-1.5 rounded-full bg-warning" />}
                </span>
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
        {panel('overview', <OverviewTab node={node} meta={meta} onSaved={setNode} onDirty={reporters.overview} />, true)}
        {panel('inbounds', <InboundsTab node={node} ifaces={ifaces} onDirty={reporters.inbounds} onSaved={() => void loadNode()} />, true)}
        {panel(
          'system',
          <SystemTab node={node} ifaces={ifaces} ifacesError={ifacesError} onReloadIfaces={() => void loadIfaces()} onNodeSaved={setNode} />,
        )}
        {panel('dns', <DNSTab node={node} onSaved={setNode} onDirty={reporters.dns} />, true)}
        {panel('frps', <FRPSTab node={node} active={tab === 'frps'} onDirty={reporters.frps} />, true)}
        {panel('ops', <OpsTab node={node} meta={meta} />)}
      </Tabs>
    </div>
  )
}

function Back({ name }: { name?: string }) {
  return (
    <Breadcrumbs>
      <Breadcrumbs.Item href="/nodes">节点</Breadcrumbs.Item>
      <Breadcrumbs.Item>{name ?? '…'}</Breadcrumbs.Item>
    </Breadcrumbs>
  )
}
