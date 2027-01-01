import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Card, Chip, Dropdown, EmptyState, Label, Skeleton, Switch, Tooltip, toast } from '@heroui/react'
import { BranchesRight, Ellipsis, Pencil, Plus, Route, TrashBin } from '@gravity-ui/icons'
import {
  deleteProxyChain,
  disableProxyChain,
  enableProxyChain,
  listAllNodeInbounds,
  listProxyChains,
  listRoutePlans,
  type NodeInboundOption,
  type ProxyChain,
  type RoutePlan,
} from '../api/client'
import { IconAction, LoadError, PageHeader, errorText } from '../components/common'
import { confirm } from '../components/confirm'
import { ChainEditor } from './chains/ChainEditor'
import { ChainPath } from './chains/ChainPath'
import { indexBindings } from './chains/bindings'

type EditorState = { open: boolean; chain: ProxyChain | null; session: number }

export default function ChainsPage() {
  const [chains, setChains] = useState<ProxyChain[] | null>(null)
  const [options, setOptions] = useState<NodeInboundOption[]>([])
  const [plans, setPlans] = useState<RoutePlan[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Set<string>>(new Set())
  const pendingRef = useRef<Set<string>>(new Set())
  const loadSeq = useRef(0)
  const [editor, setEditor] = useState<EditorState>({ open: false, chain: null, session: 0 })

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setError('')
    const [c, o, p] = await Promise.allSettled([listProxyChains(), listAllNodeInbounds(), listRoutePlans()])
    if (seq !== loadSeq.current) return
    const errors: string[] = []
    if (c.status === 'fulfilled') setChains(c.value ?? [])
    else {
      errors.push(errorText(c.reason, '代理链加载失败'))
      setChains((cur) => cur ?? [])
    }
    if (o.status === 'fulfilled') setOptions(o.value ?? [])
    else errors.push(errorText(o.reason, '节点入站加载失败'))
    if (p.status === 'fulfilled') setPlans(p.value ?? [])
    setError(errors.join('；'))
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const bindings = useMemo(() => indexBindings(options), [options])
  const nodeCount = bindings.groups.length
  // Route plans whose rules proxy through each chain; the API refuses to delete those chains.
  const plansByChain = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const plan of plans) {
      const ids = new Set((plan.rules ?? []).map((r) => r.target_chain_id).filter((id): id is string => !!id))
      for (const id of ids) map.set(id, [...(map.get(id) ?? []), plan.name])
    }
    return map
  }, [plans])

  function begin(id: string): boolean {
    if (pendingRef.current.has(id)) return false
    pendingRef.current = new Set(pendingRef.current).add(id)
    setPending(pendingRef.current)
    loadSeq.current++
    return true
  }
  function end(id: string) {
    const next = new Set(pendingRef.current)
    next.delete(id)
    pendingRef.current = next
    setPending(next)
  }
  function replace(updated: ProxyChain) {
    setChains((cur) => {
      const list = cur ?? []
      return list.some((c) => c.id === updated.id) ? list.map((c) => (c.id === updated.id ? updated : c)) : [...list, updated]
    })
  }

  function openEditor(chain: ProxyChain | null) {
    setEditor((s) => ({ open: true, chain, session: s.session + 1 }))
  }

  async function toggle(chain: ProxyChain, next: boolean) {
    if (!begin(chain.id)) return
    try {
      replace(next ? await enableProxyChain(chain.id) : await disableProxyChain(chain.id))
      toast.success(next ? '代理链已启用' : '代理链已停用')
    } catch (err) {
      toast.danger(errorText(err, next ? '启用代理链失败' : '停用代理链失败'))
    } finally {
      end(chain.id)
    }
  }

  async function remove(chain: ProxyChain) {
    const refs = plansByChain.get(chain.id) ?? []
    if (refs.length > 0) {
      toast.danger(`路由规则「${refs.join('」「')}」仍在使用此代理链，先修改这些规则`)
      return
    }
    const ok = await confirm({
      title: `删除代理链「${chain.name}」`,
      body: chain.enabled ? '将先停用再删除。' : undefined,
      action: '删除',
      danger: true,
    })
    if (!ok || !begin(chain.id)) return
    let disabled = false
    try {
      // The API only deletes disabled chains.
      if (chain.enabled) {
        replace(await disableProxyChain(chain.id))
        disabled = true
      }
      await deleteProxyChain(chain.id)
      setChains((cur) => (cur ?? []).filter((c) => c.id !== chain.id))
      toast.success('代理链已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除代理链失败'))
      // Put the chain back the way it was.
      if (disabled) await enableProxyChain(chain.id).then(replace, () => undefined)
    } finally {
      end(chain.id)
    }
  }

  const canCreate = nodeCount >= 2

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="代理链"
        actions={
          <Button isDisabled={!canCreate} onPress={() => openEditor(null)}>
            <Plus />
            新建代理链
          </Button>
        }
      />
      <LoadError message={error} onRetry={() => void load()} />

      {chains === null ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Skeleton className="h-36 rounded-xl" />
          <Skeleton className="h-36 rounded-xl" />
        </div>
      ) : chains.length === 0 ? (
        <Card>
          <Card.Content>
            <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
              <BranchesRight className="size-6 text-muted" />
              <span className="text-sm text-muted">{canCreate ? '还没有代理链' : '至少两个节点关联入站后才能组链'}</span>
              {canCreate && (
                <Button size="sm" onPress={() => openEditor(null)}>
                  <Plus />
                  新建代理链
                </Button>
              )}
            </EmptyState>
          </Card.Content>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {chains.map((chain) => {
            const busy = pending.has(chain.id)
            return (
              <Card key={chain.id}>
                <Card.Header className="flex-row items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <Card.Title className={`truncate ${chain.enabled ? '' : 'text-muted'}`}>{chain.name}</Card.Title>
                    <Chip size="sm">{chain.hops.length} 跳</Chip>
                    {(plansByChain.get(chain.id)?.length ?? 0) > 0 && (
                      <Tooltip>
                        <Tooltip.Trigger aria-label="引用它的路由规则">
                          <Chip size="sm" variant="soft">
                            <Route className="size-3" />
                            {plansByChain.get(chain.id)!.length}
                          </Chip>
                        </Tooltip.Trigger>
                        <Tooltip.Content>路由规则：{plansByChain.get(chain.id)!.join('、')}</Tooltip.Content>
                      </Tooltip>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      size="sm"
                      aria-label={chain.enabled ? '停用代理链' : '启用代理链'}
                      isSelected={chain.enabled}
                      isDisabled={busy}
                      onChange={(next) => void toggle(chain, next)}
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                    <IconAction icon={Pencil} label="编辑" isDisabled={busy} onPress={() => openEditor(chain)} />
                    <Dropdown>
                      <Button isIconOnly size="sm" variant="ghost" aria-label="更多" isDisabled={busy}>
                        <Ellipsis />
                      </Button>
                      <Dropdown.Popover placement="bottom end">
                        <Dropdown.Menu onAction={(key) => key === 'delete' && void remove(chain)}>
                          <Dropdown.Item id="delete" textValue="删除" variant="danger">
                            <TrashBin className="size-4 shrink-0" />
                            <Label>删除</Label>
                          </Dropdown.Item>
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                  </div>
                </Card.Header>
                <Card.Content>
                  <ChainPath hops={chain.hops} bindings={bindings} />
                </Card.Content>
              </Card>
            )
          })}
        </div>
      )}

      {editor.session > 0 && (
        <ChainEditor
          key={editor.session}
          isOpen={editor.open}
          chain={editor.chain}
          bindings={bindings}
          onOpenChange={(open) => setEditor((s) => ({ ...s, open }))}
          onSaved={(saved) => {
            replace(saved)
            setEditor((s) => ({ ...s, open: false }))
          }}
        />
      )}
    </div>
  )
}
