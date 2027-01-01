import { useMemo, useState } from 'react'
import { Button, Chip, EmptyState, Table, Tooltip, toast } from '@heroui/react'
import { ArrowUpFromLine, Display, Key, PencilToSquare, Route, TrashBin, TriangleExclamation } from '@gravity-ui/icons'
import {
  deleteFRPClient,
  revealFRPClientToken,
  type FRPLatestRelease,
  type FRPNodeSummary,
  type ManagedFRPClient,
} from '@/api/client'
import { IconAction, StatusChip, errorText, relativeTime } from '@/components/common'
import { confirm } from '@/components/confirm'
import { isAgentOutdated } from '@/lib/nodeDisplay'
import { Cell2, ErrorLine, RowMenu } from '@/components/form'
import { fullTime } from '../certificates/labels'
import { clientStatus, configDrift, connTone, shortHash } from './helpers'
import { ClientEditor, TokenModal, UpgradeModal } from './ClientModals'

type Props = {
  clients: ManagedFRPClient[]
  nodes: FRPNodeSummary[]
  latest: FRPLatestRelease | null
  panelURL: string
  loaded: boolean
  creating: boolean
  onCreatingChange: (open: boolean) => void
  onClientSaved: (client: ManagedFRPClient) => void
  onClientDeleted: (id: string) => void
  onShowTunnels: (clientId: string) => void
  onChanged: () => void
}

export function ClientsTab({
  clients,
  nodes,
  latest,
  panelURL,
  loaded,
  creating,
  onCreatingChange,
  onClientSaved,
  onClientDeleted,
  onShowTunnels,
  onChanged,
}: Props) {
  const nodeName = useMemo(() => new Map(nodes.map((n) => [n.node_id, n.node_name])), [nodes])
  const [editing, setEditing] = useState<ManagedFRPClient | null>(null)
  const [token, setToken] = useState<{ client: ManagedFRPClient; token: string } | null>(null)
  const [upgrading, setUpgrading] = useState<ManagedFRPClient | null>(null)
  const [revealing, setRevealing] = useState('')

  async function showToken(c: ManagedFRPClient) {
    if (revealing) return
    setRevealing(c.id)
    try {
      const res = await revealFRPClientToken(c.id)
      setToken({ client: c, token: res.client_token })
    } catch (err) {
      toast.danger(errorText(err, '读取令牌失败'))
    } finally {
      setRevealing('')
    }
  }

  async function remove(c: ManagedFRPClient) {
    const ok = await confirm({
      title: `删除客户端 ${c.name}`,
      body: c.tunnel_count > 0 ? `它的 ${c.tunnel_count} 条隧道会一起删除。` : undefined,
      action: '删除客户端',
      danger: true,
    })
    if (!ok) return
    try {
      await deleteFRPClient(c.id)
      onClientDeleted(c.id)
      toast.success('客户端已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除客户端失败'))
    }
  }

  function onMenu(c: ManagedFRPClient, id: string) {
    if (id === 'edit') setEditing(c)
    else if (id === 'upgrade') setUpgrading(c)
    else if (id === 'tunnels') onShowTunnels(c.id)
    else if (id === 'delete') void remove(c)
  }

  const editorOpen = creating || editing !== null

  return (
    <>
      <Table>
        <Table.ScrollContainer>
          <Table.Content aria-label="FRP 客户端" className="min-w-[900px]">
            <Table.Header>
              <Table.Column isRowHeader>客户端</Table.Column>
              <Table.Column>状态</Table.Column>
              <Table.Column>节点连接</Table.Column>
              <Table.Column>版本</Table.Column>
              <Table.Column>隧道</Table.Column>
              <Table.Column>最后心跳</Table.Column>
              <Table.Column className="w-28" aria-label="操作">
                {''}
              </Table.Column>
            </Table.Header>
            <Table.Body
              items={clients}
              renderEmptyState={() => (
                <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                  <Display className="size-6 text-muted" />
                  <span className="text-sm text-muted">{loaded ? '还没有 FRP 客户端' : '加载中…'}</span>
                  {loaded && (
                    <Button size="sm" variant="secondary" onPress={() => onCreatingChange(true)}>
                      新建客户端
                    </Button>
                  )}
                </EmptyState>
              )}
            >
              {(c) => {
                const st = clientStatus(c)
                const online = c.status === 'online'
                const drift = configDrift(c)
                const outdated = Boolean(latest?.version) && Boolean(c.version) && isAgentOutdated(c.version, latest?.version)
                return (
                  <Table.Row id={c.id}>
                    <Table.Cell>
                      <Cell2 primary={c.name} secondary={c.note || [c.hostname, c.last_ip].filter(Boolean).join(' · ')} />
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusChip tone={st.tone}>{st.text}</StatusChip>
                        {drift && (
                          <Tooltip>
                            <Tooltip.Trigger>
                              <Chip size="sm" color="warning" variant="soft">
                                <TriangleExclamation className="size-3" />
                                配置未同步
                              </Chip>
                            </Tooltip.Trigger>
                            <Tooltip.Content>
                              <span className="font-mono text-xs">
                                运行 {shortHash(c.applied_config_hash)} · 期望 {shortHash(c.expected_config_hash)}
                              </span>
                            </Tooltip.Content>
                          </Tooltip>
                        )}
                      </div>
                      <ErrorLine text={c.last_error} />
                    </Table.Cell>
                    <Table.Cell>
                      {online && c.node_statuses?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {c.node_statuses.map((ns) => (
                            <span key={ns.node_id} title={ns.last_error || ns.state}>
                              <StatusChip tone={connTone(ns.state)}>
                                {nodeName.get(ns.node_id) ?? ns.node_id}
                                <span className="tabular-nums opacity-70">{ns.tunnel_count}</span>
                              </StatusChip>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-mono text-sm">{c.version || '—'}</span>
                        {outdated && (
                          <Chip size="sm" color="accent" variant="soft">
                            可升级
                          </Chip>
                        )}
                      </div>
                      {(c.os || c.frp_version) && (
                        <div className="text-xs text-muted">
                          {[c.os && `${c.os}/${c.arch}`, c.frp_version && `frp ${c.frp_version}`].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </Table.Cell>
                    <Table.Cell className="tabular-nums">{c.tunnel_count}</Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm text-muted">
                      <span title={fullTime(c.last_seen_unix)}>{c.last_seen_unix ? relativeTime(c.last_seen_unix) : '从未'}</span>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex justify-end gap-1">
                        {outdated && online && <IconAction icon={ArrowUpFromLine} label="升级客户端" onPress={() => setUpgrading(c)} />}
                        <IconAction icon={Key} label="启动命令" isPending={revealing === c.id} onPress={() => void showToken(c)} />
                        <RowMenu
                          items={[
                            { id: 'edit', label: '编辑', icon: PencilToSquare },
                            { id: 'tunnels', label: '查看隧道', icon: Route },
                            { id: 'upgrade', label: online ? '升级客户端' : '升级客户端（需在线）', icon: ArrowUpFromLine, disabled: !online },
                            { id: 'delete', label: '删除客户端', icon: TrashBin, danger: true },
                          ]}
                          onAction={(id) => onMenu(c, id)}
                        />
                      </div>
                    </Table.Cell>
                  </Table.Row>
                )
              }}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>

      <ClientEditor
        client={editing}
        isOpen={editorOpen}
        onClose={() => {
          setEditing(null)
          onCreatingChange(false)
        }}
        onSaved={(saved, generated) => {
          onClientSaved(saved)
          setEditing(null)
          onCreatingChange(false)
          if (generated) setToken({ client: saved, token: generated })
        }}
      />
      <TokenModal
        client={token?.client ?? null}
        token={token?.token ?? ''}
        panelURL={panelURL}
        onClose={() => setToken(null)}
        onRotated={(next) => setToken((t) => (t ? { ...t, token: next } : t))}
      />
      <UpgradeModal
        client={upgrading}
        latest={latest}
        onClose={() => setUpgrading(null)}
        onDone={() => window.setTimeout(onChanged, 3000)}
      />
    </>
  )
}
