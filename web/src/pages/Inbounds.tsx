import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Chip, Dropdown, EmptyState, Label, Skeleton, Switch, Table, Tooltip, toast } from '@heroui/react'
import { ArrowsOppositeToDots, Ellipsis, Key as KeyIcon, Pencil, Plus, TrashBin } from '@gravity-ui/icons'
import {
  deleteInbound,
  listAllNodeInbounds,
  listInbounds,
  listTemplates,
  updateInbound,
  type InboundConfig,
  type NodeInboundOption,
  type Template,
} from '../api/client'
import { IconAction, LoadError, PageHeader, errorText } from '../components/common'
import { confirm } from '../components/confirm'
import { InboundEditor } from './inbounds/InboundEditor'
import { inboundPort, paramTags } from './inbounds/params'

type EditorState = { open: boolean; inbound: InboundConfig | null; showCredentials: boolean; session: number }

export default function InboundsPage() {
  const [inbounds, setInbounds] = useState<InboundConfig[] | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [usage, setUsage] = useState<NodeInboundOption[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Set<string>>(new Set())
  const pendingRef = useRef<Set<string>>(new Set())
  const loadSeq = useRef(0)
  const [editor, setEditor] = useState<EditorState>({ open: false, inbound: null, showCredentials: false, session: 0 })

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setError('')
    const [ib, tp, ni] = await Promise.allSettled([listInbounds(), listTemplates(), listAllNodeInbounds()])
    if (seq !== loadSeq.current) return
    const errors: string[] = []
    if (ib.status === 'fulfilled') setInbounds(ib.value ?? [])
    else errors.push(errorText(ib.reason, '入站列表加载失败'))
    if (tp.status === 'fulfilled') setTemplates(tp.value ?? [])
    else errors.push(errorText(tp.reason, '协议模板加载失败'))
    if (ni.status === 'fulfilled') setUsage(ni.value ?? [])
    setError(errors.join('；'))
    if (ib.status === 'rejected') setInbounds((cur) => cur ?? [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const templateByProtocol = useMemo(() => new Map(templates.map((t) => [t.protocol, t])), [templates])
  const nodesByInbound = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const u of usage) {
      const list = map.get(u.inbound_id) ?? []
      list.push(u.node_name)
      map.set(u.inbound_id, list)
    }
    return map
  }, [usage])

  function begin(id: string): boolean {
    if (pendingRef.current.has(id)) return false
    pendingRef.current = new Set(pendingRef.current).add(id)
    setPending(pendingRef.current)
    loadSeq.current++ // drop in-flight loads that would overwrite this change
    return true
  }
  function end(id: string) {
    const next = new Set(pendingRef.current)
    next.delete(id)
    pendingRef.current = next
    setPending(next)
  }

  function replace(updated: InboundConfig) {
    setInbounds((cur) => {
      const list = cur ?? []
      return list.some((i) => i.id === updated.id) ? list.map((i) => (i.id === updated.id ? updated : i)) : [...list, updated]
    })
  }

  function openEditor(inbound: InboundConfig | null, showCredentials = false) {
    if (inbound && !templateByProtocol.has(inbound.protocol)) {
      toast.danger(`缺少协议 ${inbound.protocol} 的表单模板，无法编辑`)
      return
    }
    setEditor((s) => ({ open: true, inbound, showCredentials, session: s.session + 1 }))
  }

  async function toggle(inbound: InboundConfig, next: boolean) {
    if (!begin(inbound.id)) return
    try {
      replace(await updateInbound(inbound.id, { enabled: next }))
      toast.success(next ? '入站已启用' : '入站已停用')
    } catch (err) {
      toast.danger(errorText(err, next ? '启用入站失败' : '停用入站失败'))
    } finally {
      end(inbound.id)
    }
  }

  async function remove(inbound: InboundConfig) {
    const nodes = nodesByInbound.get(inbound.id) ?? []
    const ok = await confirm({
      title: `删除入站「${inbound.name}」`,
      body: nodes.length > 0 ? `${nodes.length} 个节点正在使用，删除后这些节点不再提供此入站。` : undefined,
      action: '删除',
      danger: true,
    })
    if (!ok || !begin(inbound.id)) return
    try {
      await deleteInbound(inbound.id)
      setInbounds((cur) => (cur ?? []).filter((i) => i.id !== inbound.id))
      toast.success('入站已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除入站失败'))
    } finally {
      end(inbound.id)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="入站"
        actions={
          <Button isDisabled={templates.length === 0} onPress={() => openEditor(null)}>
            <Plus />
            新建入站
          </Button>
        }
      />
      <LoadError message={error} onRetry={() => void load()} />

      {inbounds === null ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : (
        <Table>
          <Table.ScrollContainer>
            <Table.Content aria-label="入站" className="min-w-[820px]">
              <Table.Header>
                <Table.Column isRowHeader>名称</Table.Column>
                <Table.Column>协议</Table.Column>
                <Table.Column>端口</Table.Column>
                <Table.Column>节点</Table.Column>
                <Table.Column>启用</Table.Column>
                <Table.Column className="w-24">
                  <span className="sr-only">操作</span>
                </Table.Column>
              </Table.Header>
              <Table.Body
                renderEmptyState={() => (
                  <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                    <ArrowsOppositeToDots className="size-6 text-muted" />
                    <span className="text-sm text-muted">还没有入站</span>
                    <Button size="sm" isDisabled={templates.length === 0} onPress={() => openEditor(null)}>
                      <Plus />
                      新建入站
                    </Button>
                  </EmptyState>
                )}
              >
                {inbounds.map((inbound) => {
                  const busy = pending.has(inbound.id)
                  const template = templateByProtocol.get(inbound.protocol)
                  const tags = paramTags(inbound, template)
                  const nodes = nodesByInbound.get(inbound.id) ?? []
                  return (
                    <Table.Row key={inbound.id} id={inbound.id}>
                      <Table.Cell>
                        <div className={inbound.enabled ? 'font-medium' : 'font-medium text-muted'}>{inbound.name}</div>
                        {tags.length > 0 && <div className="truncate text-xs text-muted">{tags.join(' · ')}</div>}
                      </Table.Cell>
                      <Table.Cell>
                        <Chip size="sm" variant="soft" color="accent">
                          {template?.name ?? inbound.protocol}
                        </Chip>
                      </Table.Cell>
                      <Table.Cell className="font-mono text-sm">{inboundPort(inbound)}</Table.Cell>
                      <Table.Cell>
                        {nodes.length === 0 ? (
                          <span className="text-muted">—</span>
                        ) : (
                          <div className="flex max-w-xs flex-wrap gap-1">
                            {nodes.slice(0, 3).map((n, i) => (
                              <Chip key={`${n}-${i}`} size="sm">
                                {n}
                              </Chip>
                            ))}
                            {nodes.length > 3 && (
                              <Tooltip>
                                <Tooltip.Trigger aria-label={`另外 ${nodes.length - 3} 个节点`}>
                                  <Chip size="sm" variant="tertiary">
                                    +{nodes.length - 3}
                                  </Chip>
                                </Tooltip.Trigger>
                                <Tooltip.Content>{nodes.slice(3).join('、')}</Tooltip.Content>
                              </Tooltip>
                            )}
                          </div>
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        <Switch
                          size="sm"
                          aria-label={inbound.enabled ? '停用入站' : '启用入站'}
                          isSelected={inbound.enabled}
                          isDisabled={busy}
                          onChange={(next) => void toggle(inbound, next)}
                        >
                          <Switch.Content>
                            <Switch.Control>
                              <Switch.Thumb />
                            </Switch.Control>
                          </Switch.Content>
                        </Switch>
                      </Table.Cell>
                      <Table.Cell>
                        <div className="flex items-center justify-end gap-1">
                          <IconAction icon={Pencil} label="编辑" isDisabled={busy} onPress={() => openEditor(inbound)} />
                          <Dropdown>
                            <Button isIconOnly size="sm" variant="ghost" aria-label="更多" isDisabled={busy}>
                              <Ellipsis />
                            </Button>
                            <Dropdown.Popover placement="bottom end">
                              <Dropdown.Menu
                                onAction={(key) => {
                                  if (key === 'credentials') openEditor(inbound, true)
                                  if (key === 'delete') void remove(inbound)
                                }}
                              >
                                <Dropdown.Item id="credentials" textValue="查看凭据">
                                  <KeyIcon className="size-4 shrink-0 text-muted" />
                                  <Label>查看凭据</Label>
                                </Dropdown.Item>
                                <Dropdown.Item id="delete" textValue="删除" variant="danger">
                                  <TrashBin className="size-4 shrink-0" />
                                  <Label>删除</Label>
                                </Dropdown.Item>
                              </Dropdown.Menu>
                            </Dropdown.Popover>
                          </Dropdown>
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  )
                })}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      )}

      {editor.session > 0 && (
        <InboundEditor
          key={editor.session}
          isOpen={editor.open}
          templates={templates}
          inbound={editor.inbound}
          showCredentials={editor.showCredentials}
          onOpenChange={(open) => setEditor((s) => ({ ...s, open }))}
          onSaved={(saved, created) => {
            replace(saved)
            // After a create the editor stays open to show the generated credentials.
            if (!created) setEditor((s) => ({ ...s, open: false }))
          }}
        />
      )}
    </div>
  )
}
