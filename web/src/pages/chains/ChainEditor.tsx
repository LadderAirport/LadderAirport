import { useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Chip,
  Description,
  Disclosure,
  FieldError,
  Form,
  Header,
  Input,
  Label,
  ListBox,
  Modal,
  NumberField,
  Select,
  Switch,
  TextField,
  toast,
} from '@heroui/react'
import { ArrowDown, ArrowUp, BranchesRight, Plus, TrashBin } from '@gravity-ui/icons'
import {
  createProxyChain,
  enableProxyChain,
  updateProxyChain,
  type ProxyChain,
  type ProxyChainHop,
  type ProxyChainInput,
} from '../../api/client'
import { IconAction, errorText } from '../../components/common'
import { bindingKey, toneText, type BindingIndex } from './bindings'

type HopDraft = Omit<ProxyChainHop, 'chain_id' | 'position'>

const MIN_HOPS = 2
const MAX_HOPS = 8
const emptyHop = (): HopDraft => ({ node_id: '', inbound_id: '', dial_address: '', dial_port: 0, tls_skip_verify: false })

type Props = {
  isOpen: boolean
  chain: ProxyChain | null
  bindings: BindingIndex
  onOpenChange: (open: boolean) => void
  onSaved: (chain: ProxyChain) => void
}

export function ChainEditor({ isOpen, chain, bindings, onOpenChange, onSaved }: Props) {
  const editing = !!chain
  const [name, setName] = useState(chain?.name ?? '')
  const [hops, setHops] = useState<HopDraft[]>(() =>
    chain
      ? [...chain.hops]
          .sort((a, b) => a.position - b.position)
          .map((h) => ({
            node_id: h.node_id,
            inbound_id: h.inbound_id,
            dial_address: h.dial_address ?? '',
            dial_port: h.dial_port ?? 0,
            tls_skip_verify: !!h.tls_skip_verify,
          }))
      : [emptyHop(), emptyHop()],
  )
  const [enableAfter, setEnableAfter] = useState(true)
  const [nameError, setNameError] = useState('')
  const [hopErrors, setHopErrors] = useState<Record<number, string>>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  function patch(index: number, next: Partial<HopDraft>) {
    setHops((cur) => cur.map((h, i) => (i === index ? { ...h, ...next } : h)))
    if (hopErrors[index]) setHopErrors(({ [index]: _drop, ...rest }) => rest)
  }
  function move(index: number, dir: -1 | 1) {
    setHops((cur) => {
      const target = index + dir
      if (target < 0 || target >= cur.length) return cur
      const next = [...cur]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
    setHopErrors({})
  }
  function removeHop(index: number) {
    setHops((cur) => cur.filter((_, i) => i !== index))
    setHopErrors({})
  }

  function validate(): boolean {
    const nextHopErrors: Record<number, string> = {}
    const seen = new Map<string, number>()
    hops.forEach((h, i) => {
      if (!h.node_id || !h.inbound_id) nextHopErrors[i] = '选择节点入站'
      else if (seen.has(h.node_id)) nextHopErrors[i] = `与第 ${seen.get(h.node_id)! + 1} 跳是同一节点`
      else if (h.dial_port !== 0 && (h.dial_port < 1 || h.dial_port > 65535)) nextHopErrors[i] = '端口须在 1–65535 之间'
      if (h.node_id) seen.set(h.node_id, seen.get(h.node_id) ?? i)
    })
    const nextNameError = name.trim() ? '' : '请填写名称'
    setHopErrors(nextHopErrors)
    setNameError(nextNameError)
    return !nextNameError && Object.keys(nextHopErrors).length === 0
  }

  async function save() {
    if (saving || !validate()) return
    const body: ProxyChainInput = {
      name: name.trim(),
      hops: hops.map((h) => ({ ...h, dial_address: h.dial_address.trim(), dial_port: Number(h.dial_port) || 0 })),
    }
    setSaving(true)
    setFormError('')
    try {
      if (chain) {
        const saved = await updateProxyChain(chain.id, body)
        toast.success('代理链已保存')
        onSaved(saved)
      } else {
        let saved = await createProxyChain(body)
        if (enableAfter) {
          try {
            saved = await enableProxyChain(saved.id)
          } catch (err) {
            toast.warning(errorText(err, '代理链已创建，但启用失败'))
          }
        }
        toast.success('代理链已创建')
        onSaved(saved)
      }
    } catch (err) {
      setFormError(errorText(err, editing ? '保存代理链失败' : '创建代理链失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !saving && onOpenChange(open)}>
      <Modal.Container scroll="inside">
        <Modal.Dialog className="sm:max-w-2xl">
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Icon>
              <BranchesRight className="size-5" />
            </Modal.Icon>
            <Modal.Heading>{editing ? '编辑代理链' : '新建代理链'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <Form
              validationBehavior="aria"
              id="chain-form"
              className="flex flex-col gap-4"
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
              <TextField
                fullWidth
                isRequired
                autoFocus={!editing}
                isDisabled={saving}
                isInvalid={!!nameError}
                value={name}
                onChange={(v) => {
                  setName(v)
                  if (nameError) setNameError('')
                }}
              >
                <Label>名称</Label>
                <Input placeholder="上海 → 香港 → 东京" />
                <FieldError>{nameError}</FieldError>
              </TextField>

              <ol className="flex flex-col gap-1">
                {hops.map((hop, i) => (
                  <li key={i} className="flex flex-col items-stretch gap-1">
                    {i > 0 && <ArrowDown className="mx-auto size-4 text-muted" aria-hidden />}
                    <HopRow
                      hop={hop}
                      index={i}
                      count={hops.length}
                      error={hopErrors[i]}
                      bindings={bindings}
                      usedNodes={new Set(hops.filter((_, j) => j !== i).map((h) => h.node_id).filter(Boolean))}
                      isDisabled={saving}
                      onChange={(next) => patch(i, next)}
                      onMove={(dir) => move(i, dir)}
                      onRemove={() => removeHop(i)}
                    />
                  </li>
                ))}
              </ol>
              <Button variant="secondary" isDisabled={saving || hops.length >= MAX_HOPS} onPress={() => setHops((cur) => [...cur, emptyHop()])}>
                <Plus />
                添加一跳
              </Button>

              {!editing && (
                <Switch isSelected={enableAfter} isDisabled={saving} onChange={setEnableAfter}>
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    创建后启用
                  </Switch.Content>
                </Switch>
              )}
            </Form>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" isDisabled={saving} onPress={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" form="chain-form" isPending={saving}>
              {editing ? '保存' : '创建代理链'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function HopRow({
  hop,
  index,
  count,
  error,
  bindings,
  usedNodes,
  isDisabled,
  onChange,
  onMove,
  onRemove,
}: {
  hop: HopDraft
  index: number
  count: number
  error?: string
  bindings: BindingIndex
  usedNodes: Set<string>
  isDisabled: boolean
  onChange: (next: Partial<HopDraft>) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}) {
  const key = hop.node_id && hop.inbound_id ? bindingKey(hop.node_id, hop.inbound_id) : null
  const current = key ? bindings.byKey.get(key) : undefined
  const role = index === 0 ? '入口' : index === count - 1 ? '出口' : '中继'
  const hasOverride = !!hop.dial_address || !!hop.dial_port || hop.tls_skip_verify
  const disabledKeys = bindings.groups.flatMap((g) =>
    g.items
      .filter((o) => usedNodes.has(o.node_id) || (!o.enabled && bindingKey(o.node_id, o.inbound_id) !== key))
      .map((o) => bindingKey(o.node_id, o.inbound_id)),
  )

  return (
    <Card variant="secondary" className="gap-2 p-3">
      <div className="flex items-start gap-2">
        <Chip size="sm" variant="soft" color={index === 0 || index === count - 1 ? 'accent' : 'default'} className="mt-2 shrink-0">
          {index + 1} · {role}
        </Chip>
        <Select
          fullWidth
          aria-label={`第 ${index + 1} 跳`}
          placeholder="选择节点入站"
          isDisabled={isDisabled}
          isInvalid={!!error}
          value={key}
          disabledKeys={disabledKeys}
          onChange={(k) => {
            const opt = k ? bindings.byKey.get(String(k)) : undefined
            if (opt) onChange({ node_id: opt.node_id, inbound_id: opt.inbound_id })
          }}
        >
          <Select.Trigger>
            <Select.Value>
              {({ defaultChildren, isPlaceholder }) =>
                isPlaceholder ? (
                  key ? <span className="text-danger">绑定已失效</span> : defaultChildren
                ) : current ? (
                  <span className="truncate">
                    {current.node_name} · {current.inbound_name}
                  </span>
                ) : (
                  defaultChildren
                )
              }
            </Select.Value>
            <Select.Indicator />
          </Select.Trigger>
          <FieldError>{error}</FieldError>
          <Select.Popover>
            <ListBox>
              {bindings.groups.map((g) => (
                <ListBox.Section key={g.nodeId}>
                  <Header>
                    <span className="flex items-center gap-1.5">
                      <span aria-hidden className={`size-1.5 rounded-full bg-current ${toneText(g.nodeStatus)}`} />
                      {g.nodeName}
                    </span>
                  </Header>
                  {g.items.map((o) => (
                    <ListBox.Item key={bindingKey(o.node_id, o.inbound_id)} id={bindingKey(o.node_id, o.inbound_id)} textValue={`${o.node_name} ${o.inbound_name}`}>
                      <div className="flex min-w-0 flex-col">
                        <Label>{o.inbound_name}</Label>
                        <Description>
                          {o.protocol}
                          {!o.enabled && ' · 已停用'}
                        </Description>
                      </div>
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox.Section>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
        <div className="flex shrink-0 items-center">
          <IconAction icon={ArrowUp} label="上移" isDisabled={isDisabled || index === 0} onPress={() => onMove(-1)} />
          <IconAction icon={ArrowDown} label="下移" isDisabled={isDisabled || index === count - 1} onPress={() => onMove(1)} />
          <IconAction icon={TrashBin} label="移除" isDisabled={isDisabled || count <= MIN_HOPS} onPress={onRemove} />
        </div>
      </div>
      <Disclosure defaultExpanded={hasOverride}>
        <Disclosure.Heading>
          <Button slot="trigger" variant="ghost" size="sm">
            连接参数{hasOverride && ' · 已覆盖'}
            <Disclosure.Indicator />
          </Button>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body className="flex flex-col gap-3 pt-2">
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
              <TextField fullWidth isDisabled={isDisabled} value={hop.dial_address} onChange={(v) => onChange({ dial_address: v })}>
                <Label>{index === 0 ? '客户端连接地址' : '上一跳连接地址'}</Label>
                <Input placeholder="默认公网地址" className="font-mono" />
              </TextField>
              <NumberField
                fullWidth
                isDisabled={isDisabled}
                minValue={0}
                maxValue={65535}
                formatOptions={{ useGrouping: false, maximumFractionDigits: 0 }}
                value={hop.dial_port ? hop.dial_port : Number.NaN}
                onChange={(v) => onChange({ dial_port: v === undefined || Number.isNaN(v) ? 0 : v })}
              >
                <Label>端口</Label>
                <NumberField.Group>
                  <NumberField.Input placeholder="默认" className="font-mono" />
                </NumberField.Group>
              </NumberField>
            </div>
            <Switch size="sm" isSelected={hop.tls_skip_verify} isDisabled={isDisabled} onChange={(v) => onChange({ tls_skip_verify: v })}>
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
                跳过 TLS 证书校验
              </Switch.Content>
            </Switch>
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
    </Card>
  )
}
