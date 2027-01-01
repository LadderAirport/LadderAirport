import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Card, Chip, Dropdown, EmptyState, Label, Skeleton, Switch, Tooltip, toast } from '@heroui/react'
import { ArrowRight, Ellipsis, Pencil, Plus, Route, TrashBin, TriangleExclamation } from '@gravity-ui/icons'
import {
  deleteRoutePlan,
  listProxyChains,
  listRoutePlans,
  listSubscriptions,
  updateRoutePlan,
  type ProxyChain,
  type RoutePlan,
  type RoutePlanRule,
  type Subscription,
} from '../api/client'
import { IconAction, LoadError, PageHeader, errorText } from '../components/common'
import { confirm } from '../components/confirm'
import { PlanEditor } from './routes/PlanEditor'
import { actionMeta, matchLabel } from './routes/labels'

type EditorState = { open: boolean; plan: RoutePlan | null; session: number }

const COLLAPSED_RULES = 6

export default function RoutePlansPage() {
  const [plans, setPlans] = useState<RoutePlan[] | null>(null)
  const [chains, setChains] = useState<ProxyChain[]>([])
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Set<string>>(new Set())
  const pendingRef = useRef<Set<string>>(new Set())
  const loadSeq = useRef(0)
  const [editor, setEditor] = useState<EditorState>({ open: false, plan: null, session: 0 })

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setError('')
    const [p, c, s] = await Promise.allSettled([listRoutePlans(), listProxyChains(), listSubscriptions()])
    if (seq !== loadSeq.current) return
    const errors: string[] = []
    if (p.status === 'fulfilled') setPlans(p.value ?? [])
    else {
      errors.push(errorText(p.reason, '路由规则加载失败'))
      setPlans((cur) => cur ?? [])
    }
    if (c.status === 'fulfilled') setChains(c.value ?? [])
    else errors.push(errorText(c.reason, '代理链加载失败'))
    if (s.status === 'fulfilled') setSubscriptions(s.value ?? [])
    else errors.push(errorText(s.reason, '订阅加载失败'))
    setError(errors.join('；'))
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const chainById = useMemo(() => new Map(chains.map((c) => [c.id, c])), [chains])
  const subById = useMemo(() => new Map(subscriptions.map((s) => [s.id, s])), [subscriptions])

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
  function replace(updated: RoutePlan) {
    setPlans((cur) => {
      const list = cur ?? []
      return list.some((p) => p.id === updated.id) ? list.map((p) => (p.id === updated.id ? updated : p)) : [...list, updated]
    })
  }

  function openEditor(plan: RoutePlan | null) {
    setEditor((s) => ({ open: true, plan, session: s.session + 1 }))
  }

  async function toggle(plan: RoutePlan, next: boolean) {
    if (!begin(plan.id)) return
    try {
      replace(await updateRoutePlan(plan.id, { enabled: next }))
      toast.success(next ? '路由规则已启用' : '路由规则已停用')
    } catch (err) {
      toast.danger(errorText(err, next ? '启用路由规则失败' : '停用路由规则失败'))
    } finally {
      end(plan.id)
    }
  }

  async function remove(plan: RoutePlan) {
    const ok = await confirm({ title: `删除路由规则「${plan.name}」`, action: '删除', danger: true })
    if (!ok || !begin(plan.id)) return
    try {
      await deleteRoutePlan(plan.id)
      setPlans((cur) => (cur ?? []).filter((p) => p.id !== plan.id))
      toast.success('路由规则已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除路由规则失败'))
    } finally {
      end(plan.id)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="路由规则"
        actions={
          <Button onPress={() => openEditor(null)}>
            <Plus />
            新建路由规则
          </Button>
        }
      />
      <LoadError message={error} onRetry={() => void load()} />

      {plans === null ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-32 rounded-xl" />
          <Skeleton className="h-32 rounded-xl" />
        </div>
      ) : plans.length === 0 ? (
        <Card>
          <Card.Content>
            <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
              <Route className="size-6 text-muted" />
              <span className="text-sm text-muted">还没有路由规则</span>
              <Button size="sm" onPress={() => openEditor(null)}>
                <Plus />
                新建路由规则
              </Button>
            </EmptyState>
          </Card.Content>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {plans.map((plan) => {
            const busy = pending.has(plan.id)
            const sub = plan.subscription_id ? subById.get(plan.subscription_id) : undefined
            return (
              <Card key={plan.id}>
                <Card.Header className="flex-row items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Card.Title className={`truncate ${plan.enabled ? '' : 'text-muted'}`}>{plan.name}</Card.Title>
                    {plan.scope === 'subscription' ? (
                      <Chip size="sm" variant="soft">
                        订阅 · {sub?.name ?? '已删除'}
                      </Chip>
                    ) : (
                      <Chip size="sm" variant="soft" color="accent">
                        全局
                      </Chip>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      size="sm"
                      aria-label={plan.enabled ? '停用路由规则' : '启用路由规则'}
                      isSelected={plan.enabled}
                      isDisabled={busy}
                      onChange={(next) => void toggle(plan, next)}
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                    <IconAction icon={Pencil} label="编辑" isDisabled={busy} onPress={() => openEditor(plan)} />
                    <Dropdown>
                      <Button isIconOnly size="sm" variant="ghost" aria-label="更多" isDisabled={busy}>
                        <Ellipsis />
                      </Button>
                      <Dropdown.Popover placement="bottom end">
                        <Dropdown.Menu onAction={(key) => key === 'delete' && void remove(plan)}>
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
                  <RuleList rules={plan.rules ?? []} global={plan.scope !== 'subscription'} chainById={chainById} />
                </Card.Content>
              </Card>
            )
          })}
        </div>
      )}

      {editor.session > 0 && (
        <PlanEditor
          key={editor.session}
          isOpen={editor.open}
          plan={editor.plan}
          chains={chains}
          subscriptions={subscriptions}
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

function RuleList({ rules, global, chainById }: { rules: RoutePlanRule[]; global: boolean; chainById: Map<string, ProxyChain> }) {
  const [expanded, setExpanded] = useState(false)
  const ordered = [...rules].sort((a, b) => a.position - b.position)
  if (ordered.length === 0) return <span className="text-sm text-muted">没有规则</span>
  const shown = expanded ? ordered : ordered.slice(0, COLLAPSED_RULES)

  return (
    <div className="flex flex-col gap-1">
      <ol className="flex flex-col divide-y divide-separator">
        {shown.map((rule, i) => {
          const action = actionMeta(rule.action)
          const chain = rule.target_chain_id ? chainById.get(rule.target_chain_id) : undefined
          const warning = !global
            ? ''
            : rule.action === 'proxy' && !chain
              ? '代理链不存在'
              : rule.action === 'proxy' && chain && !chain.enabled
                ? '代理链已停用，规则被跳过'
                : global && rule.match_type === 'process_name'
                  ? '节点侧不支持进程名，规则被跳过'
                  : ''
          return (
            <li key={i} className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm ${rule.enabled ? '' : 'text-muted'}`}>
              <span className="w-5 text-right tabular-nums text-muted">{i + 1}</span>
              <span className="w-20 shrink-0 text-muted">{matchLabel(rule.match_type)}</span>
              <span className="min-w-0 flex-1 truncate font-mono" title={rule.match_value}>
                {rule.match_value}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {!rule.enabled && (
                  <Chip size="sm" variant="tertiary">
                    已停用
                  </Chip>
                )}
                <Chip size="sm" variant="soft" color={action.color}>
                  {action.label}
                </Chip>
                {rule.action === 'proxy' && (
                  <>
                    <ArrowRight className="size-3.5 text-muted" aria-hidden />
                    <span className="max-w-40 truncate">{global ? (chain?.name ?? '—') : '节点选择'}</span>
                  </>
                )}
                {warning && (
                  <Tooltip>
                    <Tooltip.Trigger aria-label={warning}>
                      <TriangleExclamation className="size-4 text-warning" />
                    </Tooltip.Trigger>
                    <Tooltip.Content>{warning}</Tooltip.Content>
                  </Tooltip>
                )}
              </span>
            </li>
          )
        })}
      </ol>
      {ordered.length > COLLAPSED_RULES && (
        <Button size="sm" variant="ghost" className="self-start" onPress={() => setExpanded(!expanded)}>
          {expanded ? '收起' : `展开其余 ${ordered.length - COLLAPSED_RULES} 条`}
        </Button>
      )}
    </div>
  )
}
