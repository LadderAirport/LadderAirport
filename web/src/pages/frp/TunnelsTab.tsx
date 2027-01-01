import { useMemo, useState } from 'react'
import { Button, Chip, EmptyState, Switch, Table, Tooltip, toast } from '@heroui/react'
import { ArrowRight, PencilToSquare, Route, TrashBin, TriangleExclamation } from '@gravity-ui/icons'
import {
  deleteFRPTunnel,
  toggleFRPTunnel,
  type FRPNodeSummary,
  type FRPObservedProxy,
  type ManagedFRPClient,
  type ManagedFRPTunnel,
} from '@/api/client'
import { IconAction, errorText } from '@/components/common'
import { confirm } from '@/components/confirm'
import { formatBytes } from '@/lib/nodeDisplay'
import { Cell2, RowMenu, SelectField } from '@/components/form'
import { remoteLabel, tunnelBlockedReason } from './helpers'
import { TunnelModal } from './TunnelModal'

type Props = {
  tunnels: ManagedFRPTunnel[]
  clients: ManagedFRPClient[]
  nodes: FRPNodeSummary[]
  proxies: FRPObservedProxy[]
  loaded: boolean
  clientFilter: string
  onClientFilterChange: (id: string) => void
  creating: boolean
  onCreatingChange: (open: boolean) => void
  onTunnelSaved: (t: ManagedFRPTunnel) => void
  onTunnelDeleted: (id: string) => void
}

export function TunnelsTab({
  tunnels,
  clients,
  nodes,
  proxies,
  loaded,
  clientFilter,
  onClientFilterChange,
  creating,
  onCreatingChange,
  onTunnelSaved,
  onTunnelDeleted,
}: Props) {
  const [editing, setEditing] = useState<ManagedFRPTunnel | null>(null)
  const [toggling, setToggling] = useState<Record<string, boolean>>({})
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.node_id, n])), [nodes])
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients])
  const live = useMemo(() => new Map(proxies.map((p) => [`${p.node_id}:${p.name}`, p])), [proxies])
  const rows = clientFilter ? tunnels.filter((t) => t.client_id === clientFilter) : tunnels
  const canCreate = clients.length > 0 && nodes.some((n) => n.enabled)

  async function toggle(t: ManagedFRPTunnel, enabled: boolean) {
    if (toggling[t.id]) return
    setToggling((s) => ({ ...s, [t.id]: true }))
    try {
      onTunnelSaved(await toggleFRPTunnel(t.id, enabled))
    } catch (err) {
      toast.danger(errorText(err, enabled ? '启用隧道失败' : '停用隧道失败'))
    } finally {
      setToggling((s) => ({ ...s, [t.id]: false }))
    }
  }

  async function remove(t: ManagedFRPTunnel) {
    const ok = await confirm({ title: `删除隧道 ${t.name}`, action: '删除隧道', danger: true })
    if (!ok) return
    try {
      await deleteFRPTunnel(t.id)
      onTunnelDeleted(t.id)
      toast.success('隧道已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除隧道失败'))
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {clients.length > 1 && (
        <SelectField
          label="客户端"
          className="w-56"
          value={clientFilter || 'all'}
          onChange={(v) => onClientFilterChange(v === 'all' ? '' : v)}
          options={[{ id: 'all', label: '全部客户端' }, ...clients.map((c) => ({ id: c.id, label: c.name }))]}
        />
      )}
      <Table>
        <Table.ScrollContainer>
          <Table.Content aria-label="FRP 隧道" className="min-w-[960px]">
            <Table.Header>
              <Table.Column isRowHeader>隧道</Table.Column>
              <Table.Column>类型</Table.Column>
              <Table.Column>客户端 → 节点</Table.Column>
              <Table.Column>映射</Table.Column>
              <Table.Column>实时</Table.Column>
              <Table.Column>启用</Table.Column>
              <Table.Column className="w-24" aria-label="操作">
                {''}
              </Table.Column>
            </Table.Header>
            <Table.Body
              items={rows}
              renderEmptyState={() => (
                <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                  <Route className="size-6 text-muted" />
                  <span className="text-sm text-muted">
                    {!loaded ? '加载中…' : clients.length === 0 ? '先新建一个客户端' : !nodes.some((n) => n.enabled) ? '还没有节点启用 FRPS' : '还没有隧道'}
                  </span>
                  {loaded && canCreate && (
                    <Button size="sm" variant="secondary" onPress={() => onCreatingChange(true)}>
                      新建隧道
                    </Button>
                  )}
                </EmptyState>
              )}
            >
              {(t) => {
                const node = nodeById.get(t.node_id)
                const blocked = tunnelBlockedReason(t, node)
                const p = live.get(`${t.node_id}:${t.name}`)
                const client = clientById.get(t.client_id)
                return (
                  <Table.Row id={t.id}>
                    <Table.Cell>
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium">{t.name}</span>
                        {blocked && (
                          <Tooltip>
                            <Button isIconOnly size="sm" variant="ghost" aria-label={`未下发：${blocked}`}>
                                <TriangleExclamation className="text-warning" />
                              </Button>
                            <Tooltip.Content>未下发：{blocked}</Tooltip.Content>
                          </Tooltip>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Chip size="sm" variant="soft" className="uppercase">
                        {t.type}
                      </Chip>
                    </Table.Cell>
                    <Table.Cell>
                      <Cell2
                        primary={t.client_name || client?.name || t.client_id}
                        secondary={
                          <span className="inline-flex items-center gap-1">
                            <ArrowRight className="size-3" />
                            {t.node_name || node?.node_name || t.node_id}
                          </span>
                        }
                      />
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col font-mono text-xs">
                        <span>
                          {t.local_ip}:{t.local_port}
                        </span>
                        <span className="truncate text-muted" title={remoteLabel(t, node)}>
                          → {remoteLabel(t, node)}
                        </span>
                      </div>
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm">
                      {p ? (
                        <div className="flex flex-col">
                          <span>
                            <span className="tabular-nums">{p.current_connections}</span>
                            <span className="text-muted"> 连接</span>
                          </span>
                          <span className="text-xs text-muted">
                            ↓{formatBytes(p.traffic_in_bytes)} ↑{formatBytes(p.traffic_out_bytes)}
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted">{t.enabled && !blocked ? '未接入' : '—'}</span>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <Switch
                        aria-label={`启用 ${t.name}`}
                        size="sm"
                        isSelected={t.enabled}
                        isDisabled={toggling[t.id]}
                        onChange={(v) => void toggle(t, v)}
                      >
                        <Switch.Content>
                          <Switch.Control>
                            <Switch.Thumb />
                          </Switch.Control>
                        </Switch.Content>
                      </Switch>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex justify-end gap-1">
                        <IconAction icon={PencilToSquare} label="编辑隧道" onPress={() => setEditing(t)} />
                        <RowMenu items={[{ id: 'delete', label: '删除隧道', icon: TrashBin, danger: true }]} onAction={() => void remove(t)} />
                      </div>
                    </Table.Cell>
                  </Table.Row>
                )
              }}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>

      <TunnelModal
        isOpen={creating || editing !== null}
        tunnel={editing}
        defaultClientId={clientFilter}
        nodes={nodes}
        clients={clients}
        onClose={() => {
          setEditing(null)
          onCreatingChange(false)
        }}
        onSaved={(saved) => {
          onTunnelSaved(saved)
          setEditing(null)
          onCreatingChange(false)
        }}
      />
    </div>
  )
}
