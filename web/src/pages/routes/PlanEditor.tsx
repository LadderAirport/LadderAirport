import { useRef, useState } from 'react'
import {
  Alert,
  Button,
  EmptyState,
  FieldError,
  Form,
  Input,
  Label,
  ListBox,
  Modal,
  Select,
  Separator,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react'
import { ArrowDown, ArrowUp, Plus, Route, TrashBin } from '@gravity-ui/icons'
import {
  createRoutePlan,
  updateRoutePlan,
  type ProxyChain,
  type RoutePlan,
  type RoutePlanAction,
  type RoutePlanMatchType,
  type RoutePlanRule,
  type Subscription,
} from '../../api/client'
import { IconAction, errorText } from '../../components/common'
import { ACTIONS, MATCH_TYPES, matchPlaceholder } from './labels'

type RuleDraft = {
  uid: number
  match_type: RoutePlanMatchType
  match_value: string
  action: RoutePlanAction
  target_chain_id: string
  enabled: boolean
}

type Props = {
  isOpen: boolean
  plan: RoutePlan | null
  chains: ProxyChain[]
  subscriptions: Subscription[]
  onOpenChange: (open: boolean) => void
  onSaved: (plan: RoutePlan) => void
}

export function PlanEditor({ isOpen, plan, chains, subscriptions, onOpenChange, onSaved }: Props) {
  const editing = !!plan
  const uid = useRef(0)
  const nextUid = () => ++uid.current
  const newRule = (): RuleDraft => ({
    uid: nextUid(),
    match_type: 'domain_suffix',
    match_value: '',
    action: 'proxy',
    target_chain_id: chains.find((c) => c.enabled)?.id ?? '',
    enabled: true,
  })

  const [name, setName] = useState(plan?.name ?? '')
  const [scope, setScope] = useState<'global' | 'subscription'>(plan?.scope === 'subscription' ? 'subscription' : 'global')
  const [subscriptionId, setSubscriptionId] = useState(plan?.subscription_id ?? '')
  const [enabled, setEnabled] = useState(plan?.enabled ?? true)
  const [rules, setRules] = useState<RuleDraft[]>(() =>
    plan
      ? [...(plan.rules ?? [])]
          .sort((a, b) => a.position - b.position)
          .map((r) => ({
            uid: nextUid(),
            match_type: r.match_type,
            match_value: r.match_value,
            action: r.action,
            target_chain_id: r.target_chain_id ?? '',
            enabled: r.enabled,
          }))
      : [newRule()],
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  function patch(index: number, next: Partial<RuleDraft>) {
    setRules((cur) => cur.map((r, i) => (i === index ? { ...r, ...next } : r)))
    const id = rules[index]?.uid
    if (id !== undefined && (errors[`v${id}`] || errors[`c${id}`])) {
      setErrors(({ [`v${id}`]: _v, [`c${id}`]: _c, ...rest }) => rest)
    }
  }
  function move(index: number, dir: -1 | 1) {
    setRules((cur) => {
      const target = index + dir
      if (target < 0 || target >= cur.length) return cur
      const next = [...cur]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function validate(): boolean {
    const next: Record<string, string> = {}
    if (!name.trim()) next.name = '请填写名称'
    if (scope === 'subscription' && !subscriptionId) next.subscription = '选择订阅'
    for (const r of rules) {
      if (!r.match_value.trim()) next[`v${r.uid}`] = '填写匹配值'
      if (scope === 'global' && r.action === 'proxy' && !r.target_chain_id) next[`c${r.uid}`] = '选择代理链'
    }
    setErrors(next)
    return Object.keys(next).length === 0
  }

  async function save() {
    if (saving || !validate()) return
    // Rules are replaced as a whole; position follows the list order.
    const body: RoutePlanRule[] = rules.map((r, i) => ({
      position: i,
      match_type: r.match_type,
      match_value: r.match_value.trim(),
      action: r.action,
      // Subscription plans send proxy to the client's node selector: no chain.
      target_chain_id: scope === 'global' && r.action === 'proxy' ? r.target_chain_id : undefined,
      enabled: r.enabled,
    }))
    setSaving(true)
    setFormError('')
    try {
      const saved = plan
        ? await updateRoutePlan(plan.id, {
            name: name.trim(),
            subscription_id: scope === 'subscription' ? subscriptionId : undefined,
            enabled,
            rules: body,
          })
        : await createRoutePlan({
            name: name.trim(),
            scope,
            subscription_id: scope === 'subscription' ? subscriptionId : undefined,
            enabled,
            rules: body,
          })
      toast.success(plan ? '路由规则已保存' : '路由规则已创建')
      onSaved(saved)
    } catch (err) {
      setFormError(errorText(err, plan ? '保存路由规则失败' : '创建路由规则失败'))
    } finally {
      setSaving(false)
    }
  }

  const disabledChainIds = chains.filter((c) => !c.enabled).map((c) => c.id)

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !saving && onOpenChange(open)}>
      <Modal.Container scroll="inside">
        <Modal.Dialog className="sm:max-w-4xl">
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Icon>
              <Route className="size-5" />
            </Modal.Icon>
            <Modal.Heading>{editing ? '编辑路由规则' : '新建路由规则'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <Form
              validationBehavior="aria"
              id="plan-form"
              className="flex flex-col gap-5"
              onSubmit={(e) => {
                e.preventDefault()
                void save()
              }}
            >
              {formError && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{formError}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
                <TextField
                  fullWidth
                  isRequired
                  autoFocus={!editing}
                  isDisabled={saving}
                  isInvalid={!!errors.name}
                  value={name}
                  onChange={(v) => {
                    setName(v)
                    if (errors.name) setErrors(({ name: _n, ...rest }) => rest)
                  }}
                >
                  <Label>名称</Label>
                  <Input placeholder="国内直连" />
                  <FieldError>{errors.name}</FieldError>
                </TextField>
                <div className="flex flex-col gap-1">
                  <Label>作用范围</Label>
                  <ToggleButtonGroup
                    aria-label="作用范围"
                    selectionMode="single"
                    disallowEmptySelection
                    isDisabled={editing || saving}
                    selectedKeys={[scope]}
                    onSelectionChange={(keys) => {
                      const k = [...keys][0]
                      if (k === 'global' || k === 'subscription') setScope(k)
                    }}
                  >
                    <ToggleButton id="global">全局</ToggleButton>
                    <ToggleButton id="subscription">
                      <ToggleButtonGroup.Separator />
                      订阅
                    </ToggleButton>
                  </ToggleButtonGroup>
                </div>
              </div>

              {scope === 'subscription' && (
                <Select
                  fullWidth
                  isRequired
                  placeholder="选择订阅"
                  isDisabled={saving}
                  isInvalid={!!errors.subscription}
                  value={subscriptionId || null}
                  onChange={(k) => {
                    setSubscriptionId(k ? String(k) : '')
                    if (errors.subscription) setErrors(({ subscription: _s, ...rest }) => rest)
                  }}
                >
                  <Label>生效订阅</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <FieldError>{errors.subscription}</FieldError>
                  <Select.Popover>
                    <ListBox>
                      {subscriptions.map((s) => (
                        <ListBox.Item key={s.id} id={s.id} textValue={s.name}>
                          {s.name}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              )}

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <Label>规则</Label>
                  <span className="text-xs text-muted">自上而下，命中即止</span>
                </div>
                {rules.length === 0 ? (
                  <EmptyState className="flex flex-col items-center gap-2 py-6 text-center">
                    <span className="text-sm text-muted">没有规则</span>
                  </EmptyState>
                ) : (
                  <ol className="flex flex-col">
                    {rules.map((rule, i) => (
                      <li key={rule.uid} className="flex flex-col">
                        {i > 0 && <Separator className="my-2" />}
                        <RuleRow
                          rule={rule}
                          index={i}
                          count={rules.length}
                          chains={scope === 'global' ? chains : null}
                          disabledChainIds={disabledChainIds}
                          valueError={errors[`v${rule.uid}`]}
                          chainError={errors[`c${rule.uid}`]}
                          isDisabled={saving}
                          onChange={(next) => patch(i, next)}
                          onMove={(dir) => move(i, dir)}
                          onRemove={() => setRules((cur) => cur.filter((_, j) => j !== i))}
                        />
                      </li>
                    ))}
                  </ol>
                )}
                <Button variant="secondary" isDisabled={saving} onPress={() => setRules((cur) => [...cur, newRule()])}>
                  <Plus />
                  添加规则
                </Button>
              </div>

              <Switch isSelected={enabled} isDisabled={saving} onChange={setEnabled}>
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  启用
                </Switch.Content>
              </Switch>
            </Form>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" isDisabled={saving} onPress={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" form="plan-form" isPending={saving}>
              {editing ? '保存' : '创建路由规则'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function RuleRow({
  rule,
  index,
  count,
  chains,
  disabledChainIds,
  valueError,
  chainError,
  isDisabled,
  onChange,
  onMove,
  onRemove,
}: {
  rule: RuleDraft
  index: number
  count: number
  /** null in subscription scope: proxy means the client's node selector. */
  chains: ProxyChain[] | null
  disabledChainIds: string[]
  valueError?: string
  chainError?: string
  isDisabled: boolean
  onChange: (next: Partial<RuleDraft>) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <span className="w-6 pt-2 text-right text-sm tabular-nums text-muted">{index + 1}</span>
      <Select
        aria-label="匹配类型"
        className="w-32"
        isDisabled={isDisabled}
        value={rule.match_type}
        onChange={(k) => k && onChange({ match_type: k as RoutePlanMatchType })}
      >
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {MATCH_TYPES.map((m) => (
              <ListBox.Item key={m.id} id={m.id} textValue={m.label}>
                {m.label}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
      <TextField
        aria-label="匹配值"
        className="min-w-40 flex-1"
        isDisabled={isDisabled}
        isInvalid={!!valueError}
        value={rule.match_value}
        onChange={(v) => onChange({ match_value: v })}
      >
        <Input placeholder={matchPlaceholder(rule.match_type)} className="font-mono" />
        <FieldError>{valueError}</FieldError>
      </TextField>
      <ToggleButtonGroup
        aria-label="动作"
        selectionMode="single"
        disallowEmptySelection
        isDisabled={isDisabled}
        selectedKeys={[rule.action]}
        onSelectionChange={(keys) => {
          const k = [...keys][0]
          if (k) onChange({ action: k as RoutePlanAction })
        }}
      >
        {ACTIONS.map((a, i) => (
          <ToggleButton key={a.id} id={a.id}>
            {i > 0 && <ToggleButtonGroup.Separator />}
            {a.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {rule.action === 'proxy' && chains && (
        <Select
          aria-label="代理链"
          className="w-40"
          placeholder="选择代理链"
          isDisabled={isDisabled}
          isInvalid={!!chainError}
          value={rule.target_chain_id || null}
          disabledKeys={disabledChainIds.filter((id) => id !== rule.target_chain_id)}
          onChange={(k) => onChange({ target_chain_id: k ? String(k) : '' })}
        >
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <FieldError>{chainError}</FieldError>
          <Select.Popover>
            <ListBox>
              {chains.map((c) => (
                <ListBox.Item key={c.id} id={c.id} textValue={c.name}>
                  {c.name}
                  {!c.enabled && <span className="text-xs text-muted">已停用</span>}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      )}
      <div className="ms-auto flex items-center gap-1 pt-1">
        <Switch size="sm" aria-label={rule.enabled ? '停用规则' : '启用规则'} isSelected={rule.enabled} isDisabled={isDisabled} onChange={(v) => onChange({ enabled: v })}>
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
        <IconAction icon={ArrowUp} label="上移" isDisabled={isDisabled || index === 0} onPress={() => onMove(-1)} />
        <IconAction icon={ArrowDown} label="下移" isDisabled={isDisabled || index === count - 1} onPress={() => onMove(1)} />
        <IconAction icon={TrashBin} label="删除规则" isDisabled={isDisabled} onPress={onRemove} />
      </div>
    </div>
  )
}
