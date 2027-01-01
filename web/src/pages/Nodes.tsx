import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Button,
  Checkbox,
  Chip,
  Dropdown,
  EmptyState,
  Label,
  SearchField,
  Spinner,
  Table,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  toast,
  type Selection,
} from '@heroui/react'
import {
  ArrowDown,
  ArrowUp,
  ArrowsRotateRight,
  CircleArrowUp,
  ClockArrowRotateLeft,
  CloudArrowUpIn,
  Ellipsis,
  Magnifier,
  Play,
  Plus,
  Server,
  Stop,
  Terminal,
  TrashBin,
} from '@gravity-ui/icons'
import {
  applyNode,
  batchApply,
  batchStart,
  batchStop,
  deleteNode,
  getMeta,
  getNodeInstallCommand,
  probeNode,
  startNode,
  stopNode,
  upgradeNode,
  type MetaInfo,
  type Node,
  type Task,
} from '../api/client'
import { IconAction, LoadError, PageHeader, StatusChip, errorText, formatRate, relativeTime, type StatusTone } from '../components/common'
import { confirm } from '../components/confirm'
import {
  clientVersionLine,
  coreVersion,
  formatTime,
  isAgentOutdated,
  isOnlineStatus,
  linuxReleaseUpgradeAllowed,
  nodeEndpointLabel,
  statusLabel,
  taskKindLabel,
} from '../lib/nodeDisplay'
import { nodeTone } from '../lib/status'
import { AddNodeModal } from './nodes/AddNodeModal'
import { InstallModal, type InstallView } from './nodes/InstallPanel'
import { LastTaskCard, TasksDrawer, taskSummaryTone } from './nodes/Tasks'
import { useFleet } from './nodes/useFleet'

type Filter = 'all' | 'online' | 'offline' | 'pending' | 'outdated'
type RowAction = 'probe' | 'apply' | 'start' | 'stop' | 'install' | 'upgrade' | 'delete'
type TaskKind = 'apply' | 'start' | 'stop'

const TASK_VERB: Record<TaskKind, string> = { apply: '下发配置', start: '启动', stop: '停止' }

/** Connectivity and sing-box runtime folded into one chip. */
function nodeState(node: Node): { tone: StatusTone; label: string } {
  if (!isOnlineStatus(node.status)) return { tone: nodeTone(node.status), label: statusLabel(node.status) }
  if (node.runtime_state === 'stopped') return { tone: 'default', label: '已停止' }
  if (node.runtime_state === 'error') return { tone: 'danger', label: '核心异常' }
  return { tone: 'success', label: node.runtime_state === 'running' ? '运行中' : '在线' }
}

function isOutdated(node: Node, recommended?: string) {
  return node.status !== 'pending' && isAgentOutdated(coreVersion(node), recommended)
}

function matchesFilter(node: Node, filter: Filter, recommended?: string) {
  switch (filter) {
    case 'online':
      return isOnlineStatus(node.status)
    case 'offline':
      return !isOnlineStatus(node.status) && node.status !== 'pending'
    case 'pending':
      return node.status === 'pending'
    case 'outdated':
      return isOutdated(node, recommended)
    default:
      return true
  }
}

export default function NodesPage() {
  const [params, setParams] = useSearchParams()
  const { nodes: fleetNodes, error, live, reload, probeAll, removeLocal } = useFleet()
  const nodes = useMemo(() => fleetNodes ?? [], [fleetNodes])
  const [meta, setMeta] = useState<MetaInfo | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [selection, setSelection] = useState<Selection>(new Set())
  const [busy, setBusy] = useState<Record<string, RowAction>>({})
  const busyRef = useRef<Record<string, RowAction>>({})
  const [batchBusy, setBatchBusy] = useState<TaskKind | null>(null)
  const [probing, setProbing] = useState(false)
  const [lastTask, setLastTask] = useState<Task | null>(null)
  const [tasksOpen, setTasksOpen] = useState(false)
  const [install, setInstall] = useState<InstallView | null>(null)
  const timers = useRef<number[]>([])

  const addOpen = params.get('add') === '1'
  const setAddOpen = (open: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (open) next.set('add', '1')
        else next.delete('add')
        return next
      },
      { replace: !open },
    )

  useEffect(() => {
    getMeta().then(setMeta, () => undefined)
    const pending = timers.current
    return () => pending.forEach((t) => window.clearTimeout(t))
  }, [])

  const recommended = meta?.recommended_agent_version
  const names = useMemo(() => new Map(nodes.map((n) => [n.id, n.name])), [nodes])

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: nodes.length, online: 0, offline: 0, pending: 0, outdated: 0 }
    for (const n of nodes) {
      for (const f of ['online', 'offline', 'pending', 'outdated'] as const) if (matchesFilter(n, f, recommended)) c[f]++
    }
    return c
  }, [nodes, recommended])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return nodes.filter((n) => {
      if (!matchesFilter(n, filter, recommended)) return false
      if (!q) return true
      return [n.name, n.address, n.public_address, n.id, ...(n.labels ?? [])].some((v) => v?.toLowerCase().includes(q))
    })
  }, [nodes, query, filter, recommended])

  // Selection only ever refers to rows currently shown.
  const selectedIds = useMemo(() => {
    if (selection === 'all') return visible.map((n) => n.id)
    return visible.filter((n) => selection.has(n.id)).map((n) => n.id)
  }, [selection, visible])

  function begin(id: string, action: RowAction) {
    if (busyRef.current[id]) return false
    busyRef.current = { ...busyRef.current, [id]: action }
    setBusy(busyRef.current)
    return true
  }

  function finish(id: string) {
    const next = { ...busyRef.current }
    delete next[id]
    busyRef.current = next
    setBusy(next)
  }

  function later(fn: () => void, ms: number) {
    timers.current.push(window.setTimeout(fn, ms))
  }

  function reportTask(task: Task, verb: string) {
    setLastTask(task)
    const results = task.results ?? []
    const ok = results.filter((r) => r.ok).length
    const tone = taskSummaryTone(task)
    if (results.length === 1) {
      const msg = `${names.get(results[0].node_id) ?? ''} ${verb}${results[0].ok ? '成功' : '失败'}`
      if (results[0].ok) toast.success(msg)
      else toast.danger(`${msg}：${results[0].message}`)
      return
    }
    const msg = `${verb}：${ok}/${results.length} 个节点成功`
    if (tone === 'success') toast.success(msg)
    else if (tone === 'warning') toast.warning(msg)
    else toast.danger(msg)
  }

  async function onProbeAll() {
    setProbing(true)
    try {
      await probeAll()
      toast.success('已探测全部节点')
    } catch (err) {
      toast.danger(errorText(err, '探测失败'))
    } finally {
      setProbing(false)
    }
  }

  async function runBatch(kind: TaskKind) {
    if (batchBusy || selectedIds.length === 0) return
    if (
      kind === 'stop' &&
      !(await confirm({ title: `停止 ${selectedIds.length} 个节点的 sing-box`, body: '这些节点上的代理会中断。', action: '停止', danger: true }))
    ) {
      return
    }
    setBatchBusy(kind)
    try {
      const fn = kind === 'apply' ? batchApply : kind === 'start' ? batchStart : batchStop
      reportTask(await fn({ node_ids: selectedIds }), TASK_VERB[kind])
      await reload()
      if (kind !== 'stop') later(() => void reload(), 2500)
    } catch (err) {
      toast.danger(errorText(err, `批量${TASK_VERB[kind]}失败`))
    } finally {
      setBatchBusy(null)
    }
  }

  async function runOne(node: Node, kind: TaskKind) {
    if (kind === 'stop' && !(await confirm({ title: `停止 ${node.name} 的 sing-box`, action: '停止', danger: true }))) return
    if (!begin(node.id, kind)) return
    try {
      const fn = kind === 'apply' ? applyNode : kind === 'start' ? startNode : stopNode
      reportTask(await fn(node.id), TASK_VERB[kind])
      await reload()
    } catch (err) {
      toast.danger(errorText(err, `${TASK_VERB[kind]}失败`))
    } finally {
      finish(node.id)
    }
  }

  async function probe(node: Node, silent = false) {
    if (!begin(node.id, 'probe')) return
    try {
      const r = await probeNode(node.id)
      if (!silent) toast.success(`${node.name} ${statusLabel(r.node.status)} · Agent ${r.agent_version || '—'}`)
    } catch (err) {
      if (!silent) toast.danger(errorText(err, `探测 ${node.name} 失败`))
    } finally {
      finish(node.id)
      void reload()
    }
  }

  async function showInstall(node: Node) {
    if (!begin(node.id, 'install')) return
    try {
      setInstall({ mode: 'install', info: await getNodeInstallCommand(node.id) })
    } catch (err) {
      toast.danger(errorText(err, '生成安装命令失败'))
    } finally {
      finish(node.id)
    }
  }

  async function upgrade(node: Node) {
    if (!begin(node.id, 'upgrade')) return
    const version = recommended || 'latest'
    const fallback = async (reason: string) => {
      try {
        const info = await getNodeInstallCommand(node.id, { version })
        const command = info.upgrade_command || meta?.agent_upgrade_command || ''
        if (command) {
          setInstall({ mode: 'upgrade', info, command })
          return
        }
      } catch {
        // fall through to the plain error
      }
      toast.danger(reason)
    }
    try {
      const res = await upgradeNode(node.id, { version })
      if (!res.ok) {
        await fallback(res.message || '远程升级失败')
        return
      }
      toast.success(`${node.name} 正在升级到 ${res.version || version}`)
      later(() => void probe(node, true), 4000)
      later(() => void probe(node, true), 10000)
    } catch (err) {
      await fallback(errorText(err, '远程升级失败'))
    } finally {
      finish(node.id)
    }
  }

  async function remove(node: Node) {
    const ok = await confirm({
      title: `删除节点 ${node.name}`,
      body: '节点上的 Agent 不会被卸载，但将无法再连接 Panel。',
      action: '删除',
      danger: true,
    })
    if (!ok || !begin(node.id, 'delete')) return
    try {
      await deleteNode(node.id)
      removeLocal(node.id)
      toast.success(`已删除节点 ${node.name}`)
    } catch (err) {
      toast.danger(errorText(err, '删除节点失败'))
    } finally {
      finish(node.id)
    }
  }

  function onMenu(node: Node, key: string) {
    switch (key) {
      case 'apply':
      case 'start':
      case 'stop':
        void runOne(node, key)
        break
      case 'install':
        void showInstall(node)
        break
      case 'upgrade':
        void upgrade(node)
        break
      case 'delete':
        void remove(node)
        break
    }
  }

  const loading = fleetNodes === null && !error

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="节点"
        actions={
          <>
            <IconAction icon={ClockArrowRotateLeft} label="任务记录" variant="tertiary" size="md" onPress={() => setTasksOpen(true)} />
            <Button variant="secondary" isPending={probing} onPress={() => void onProbeAll()}>
              {!probing && <ArrowsRotateRight />}
              探测全部
            </Button>
            <Button onPress={() => setAddOpen(true)}>
              <Plus />
              接入节点
            </Button>
          </>
        }
      />

      {fleetNodes === null ? <LoadError message={error} onRetry={() => void reload()} /> : null}

      <div className="flex flex-wrap items-center gap-3">
        {selectedIds.length > 0 ? (
          <>
            <Chip size="md" variant="soft" color="accent">
              已选 {selectedIds.length}
            </Chip>
            <Button size="sm" variant="secondary" isPending={batchBusy === 'apply'} isDisabled={!!batchBusy} onPress={() => void runBatch('apply')}>
              {batchBusy !== 'apply' && <CloudArrowUpIn />}
              下发配置
            </Button>
            <Button size="sm" variant="secondary" isPending={batchBusy === 'start'} isDisabled={!!batchBusy} onPress={() => void runBatch('start')}>
              {batchBusy !== 'start' && <Play />}
              启动
            </Button>
            <Button size="sm" variant="secondary" isPending={batchBusy === 'stop'} isDisabled={!!batchBusy} onPress={() => void runBatch('stop')}>
              {batchBusy !== 'stop' && <Stop />}
              停止
            </Button>
            <Button size="sm" variant="ghost" isDisabled={!!batchBusy} onPress={() => setSelection(new Set())}>
              取消选择
            </Button>
          </>
        ) : (
          <>
            <SearchField aria-label="搜索节点" value={query} onChange={setQuery} className="w-full sm:w-64">
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder="名称、地址或标签" />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
            <ToggleButtonGroup
              aria-label="按状态筛选"
              size="sm"
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[filter]}
              onSelectionChange={(keys) => {
                const key = Array.from(keys)[0]
                if (key) setFilter(key as Filter)
              }}
            >
              <FilterButton id="all" label="全部" count={counts.all} first />
              <FilterButton id="online" label="在线" count={counts.online} />
              <FilterButton id="offline" label="离线" count={counts.offline} />
              {counts.pending > 0 && <FilterButton id="pending" label="待安装" count={counts.pending} />}
              {counts.outdated > 0 && <FilterButton id="outdated" label="可升级" count={counts.outdated} />}
            </ToggleButtonGroup>
          </>
        )}
        <Tooltip>
          <Tooltip.Trigger>
            <span className="ml-auto flex items-center gap-1.5 text-xs text-muted" tabIndex={0}>
              <span aria-hidden className={`size-1.5 rounded-full ${live ? 'bg-success' : 'bg-current'}`} />
              {live ? '实时' : '轮询'}
            </span>
          </Tooltip.Trigger>
          <Tooltip.Content>{live ? '状态变化实时推送' : '实时推送未连接，每 30 秒刷新'}</Tooltip.Content>
        </Tooltip>
      </div>

      <Table>
        <Table.ScrollContainer>
          <Table.Content
            aria-label="节点"
            className="min-w-[980px]"
            selectionMode="multiple"
            selectedKeys={selection}
            onSelectionChange={setSelection}
          >
            <Table.Header>
              <Table.Column className="pe-0">
                <Checkbox aria-label="全选" slot="selection">
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                  </Checkbox.Content>
                </Checkbox>
              </Table.Column>
              <Table.Column isRowHeader>节点</Table.Column>
              <Table.Column>状态</Table.Column>
              <Table.Column>控制</Table.Column>
              <Table.Column>版本</Table.Column>
              <Table.Column>入站</Table.Column>
              <Table.Column>上行 / 下行</Table.Column>
              <Table.Column>最后上报</Table.Column>
              <Table.Column className="text-end">
                <span className="sr-only">操作</span>
              </Table.Column>
            </Table.Header>
            <Table.Body
              items={visible}
              renderEmptyState={() =>
                loading ? (
                  <div className="flex justify-center py-10">
                    <Spinner />
                  </div>
                ) : nodes.length === 0 ? (
                  <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                    <Server className="size-6 text-muted" />
                    <span className="text-sm text-muted">还没有节点</span>
                    <Button size="sm" onPress={() => setAddOpen(true)}>
                      <Plus />
                      接入节点
                    </Button>
                  </EmptyState>
                ) : (
                  <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                    <Magnifier className="size-6 text-muted" />
                    <span className="text-sm text-muted">没有匹配的节点</span>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={() => {
                        setQuery('')
                        setFilter('all')
                      }}
                    >
                      清除筛选
                    </Button>
                  </EmptyState>
                )
              }
            >
              {(node) => (
                <NodeRow
                  node={node}
                  recommended={recommended}
                  action={busy[node.id]}
                  disabled={!!batchBusy}
                  onProbe={() => void probe(node)}
                  onMenu={(key) => onMenu(node, key)}
                />
              )}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>

      {lastTask && <LastTaskCard task={lastTask} names={names} onClose={() => setLastTask(null)} />}

      <AddNodeModal isOpen={addOpen} onClose={() => setAddOpen(false)} onCreated={() => void reload()} />
      <InstallModal view={install} onClose={() => setInstall(null)} />
      <TasksDrawer isOpen={tasksOpen} onClose={() => setTasksOpen(false)} nodes={nodes} />
    </div>
  )
}

function FilterButton({ id, label, count, first }: { id: Filter; label: string; count: number; first?: boolean }) {
  return (
    <ToggleButton id={id}>
      {!first && <ToggleButtonGroup.Separator />}
      {label}
      <span className="tabular-nums text-muted">{count}</span>
    </ToggleButton>
  )
}

function NodeRow({
  node,
  recommended,
  action,
  disabled,
  onProbe,
  onMenu,
}: {
  node: Node
  recommended?: string
  action?: RowAction
  disabled: boolean
  onProbe: () => void
  onMenu: (key: string) => void
}) {
  const online = isOnlineStatus(node.status)
  const state = nodeState(node)
  const version = coreVersion(node)
  const wrapper = clientVersionLine(node)
  const outdated = isOutdated(node, recommended)
  const uplink = node.control_mode === 'uplink'
  const running = node.runtime_state === 'running'
  const lastSeen = node.report_last_seen_unix || node.last_seen_unix
  const canUpgrade = online && linuxReleaseUpgradeAllowed(node.client_type)
  const rowBusy = disabled || !!action

  return (
    <Table.Row id={node.id} href={`/nodes/${node.id}`}>
      <Table.Cell className="pe-0">
        <Checkbox aria-label={`选择 ${node.name}`} slot="selection" variant="secondary">
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
          </Checkbox.Content>
        </Checkbox>
      </Table.Cell>
      <Table.Cell>
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{node.name}</span>
            {(node.labels ?? []).map((label) => (
              <Chip key={label} size="sm" variant="secondary">
                {label}
              </Chip>
            ))}
          </div>
          <span className="truncate font-mono text-xs text-muted">{nodeEndpointLabel(node)}</span>
        </div>
      </Table.Cell>
      <Table.Cell>
        <span title={node.last_error || undefined}>
          <StatusChip tone={state.tone}>{state.label}</StatusChip>
        </span>
      </Table.Cell>
      <Table.Cell>
        <span title={uplink ? (node.uplink_ws_connected ? 'WebSocket 已连接' : 'WebSocket 未连接，使用 HTTP 回退') : 'Panel 通过 gRPC 连接'}>
          <Chip size="sm" variant="soft" color={uplink && online && !node.uplink_ws_connected ? 'warning' : 'default'}>
            {uplink ? 'uplink' : 'push'}
          </Chip>
        </span>
      </Table.Cell>
      <Table.Cell>
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs">{version || '—'}</span>
            {outdated && recommended && (
              <span title={`推荐 ${recommended}`}>
                <Chip size="sm" variant="soft" color="warning">
                  可升级
                </Chip>
              </span>
            )}
          </div>
          {wrapper && <span className="font-mono text-xs text-muted">{wrapper}</span>}
        </div>
      </Table.Cell>
      <Table.Cell className="tabular-nums">{node.inbound_count ?? 0}</Table.Cell>
      <Table.Cell className="whitespace-nowrap text-sm tabular-nums">
        {online ? (
          <div className="flex flex-col">
            <span className="flex items-center gap-1">
              <ArrowUp className="size-3 text-muted" />
              {formatRate(node.sys_uplink_bps)}
            </span>
            <span className="flex items-center gap-1">
              <ArrowDown className="size-3 text-muted" />
              {formatRate(node.sys_downlink_bps)}
            </span>
          </div>
        ) : (
          <span className="text-muted">—</span>
        )}
      </Table.Cell>
      <Table.Cell className="whitespace-nowrap text-sm text-muted">
        <span title={formatTime(lastSeen)}>{relativeTime(lastSeen)}</span>
      </Table.Cell>
      <Table.Cell>
        <div className="flex items-center justify-end gap-1">
          <IconAction icon={ArrowsRotateRight} label="探测" isPending={action === 'probe'} isDisabled={rowBusy} onPress={onProbe} />
          <Dropdown>
            <Button isIconOnly size="sm" variant="ghost" aria-label={`${node.name} 更多操作`} isPending={!!action && action !== 'probe'} isDisabled={rowBusy}>
              <Ellipsis />
            </Button>
            <Dropdown.Popover placement="bottom end">
              <Dropdown.Menu
                aria-label="节点操作"
                disabledKeys={online ? [] : ['apply', 'start', 'stop', 'upgrade']}
                onAction={(key) => onMenu(String(key))}
              >
                <Dropdown.Item id="apply" textValue={taskKindLabel('apply')}>
                  <CloudArrowUpIn />
                  <Label>下发配置</Label>
                </Dropdown.Item>
                {running ? (
                  <Dropdown.Item id="stop" textValue="停止 sing-box">
                    <Stop />
                    <Label>停止 sing-box</Label>
                  </Dropdown.Item>
                ) : (
                  <Dropdown.Item id="start" textValue="启动 sing-box">
                    <Play />
                    <Label>启动 sing-box</Label>
                  </Dropdown.Item>
                )}
                {canUpgrade ? (
                  <Dropdown.Item id="upgrade" textValue="升级 Agent">
                    <CircleArrowUp />
                    <Label>{outdated ? `升级到 ${recommended}` : '重新升级 Agent'}</Label>
                  </Dropdown.Item>
                ) : null}
                <Dropdown.Item id="install" textValue="安装命令">
                  <Terminal />
                  <Label>安装命令</Label>
                </Dropdown.Item>
                <Dropdown.Item id="delete" textValue="删除节点" variant="danger">
                  <TrashBin />
                  <Label>删除节点</Label>
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </div>
      </Table.Cell>
    </Table.Row>
  )
}
