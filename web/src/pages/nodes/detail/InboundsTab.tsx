import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Description,
  EmptyState,
  Input,
  Label,
  Link,
  ListBox,
  NumberField,
  Select,
  Separator,
  Skeleton,
  Switch,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
  type Key,
} from '@heroui/react'
import { ArrowRight, LayoutList, ShieldCheck } from '@gravity-ui/icons'
import {
  getNodeInboundTLS,
  listInbounds,
  listManagedDomains,
  listNodeAdmissions,
  listNodeInbounds,
  listProtocolCertificates,
  putNodeInboundTLS,
  setNodeAdmission,
  setNodeInboundBindings,
  type InboundConfig,
  type ManagedDomain,
  type NetworkInterface,
  type Node,
  type NodeAdmission,
  type NodeInboundBinding,
  type NodeInboundTLSBinding,
  type PortMapping,
  type ProtocolCertificate,
} from '../../../api/client'
import { LoadError, errorText } from '../../../components/common'
import {
  InterfaceSelect,
  Section,
  SaveBar,
  sameJSON,
  supportsFRP,
  supportsManagedTLS,
  useReportDirty,
  type DirtyReporter,
} from './shared'

type Binding = {
  public_address: string
  public_port: number
  frp_enabled: boolean
  frpc_config: string
  egress_interface: string
}

type Bindings = Record<string, Binding>

const EMPTY_BINDING: Binding = { public_address: '', public_port: 0, frp_enabled: false, frpc_config: '', egress_interface: '' }

/** Older rows stored a JSON frpc config; show it as TOML for editing. */
function frpcDraft(raw: string): string {
  if (!raw.trimStart().startsWith('{')) return raw
  try {
    const c = JSON.parse(raw) as Record<string, unknown>
    const lines = [
      `user = ${JSON.stringify(String(c.user ?? ''))}`,
      `auth.token = ${JSON.stringify(String(c.token ?? ''))}`,
      `serverAddr = ${JSON.stringify(String(c.server_addr ?? ''))}`,
      `serverPort = ${Number(c.server_port) || 7000}`,
    ]
    if (typeof c.tls_enable === 'boolean') lines.push(`transport.tls.enable = ${c.tls_enable}`)
    if (typeof c.tls_disable_custom_tls_first_byte === 'boolean') {
      lines.push(`transport.tls.disableCustomTLSFirstByte = ${c.tls_disable_custom_tls_first_byte}`)
    }
    lines.push('', '[[proxies]]')
    if (c.proxy_name) lines.push(`name = ${JSON.stringify(String(c.proxy_name))}`)
    lines.push('type = "tcp"', `remotePort = ${Number(c.remote_port) || 0}`)
    return lines.join('\n')
  } catch {
    return raw
  }
}

/** Mirrors store.MapPublicPort: legacy node port map, else the listen port. */
function mapPublicPort(mappings: PortMapping[] | undefined, listenPort: number): number {
  for (const m of mappings ?? []) {
    if (m.listen_port === listenPort && m.public_port >= 1 && m.public_port <= 65535) return m.public_port
  }
  return listenPort
}

const FRPC_PLACEHOLDER =
  'serverAddr = "frp.example.com"\nserverPort = 7000\nauth.token = "..."\ntransport.tls.enable = true\n\n[[proxies]]\nname = "ladder"\ntype = "tcp"\nremotePort = 57115'

export function InboundsTab({
  node,
  ifaces,
  onDirty,
  onSaved,
}: {
  node: Node
  ifaces: NetworkInterface[]
  onDirty: DirtyReporter
  onSaved: () => void
}) {
  const nodeId = node.id
  const [inbounds, setInbounds] = useState<InboundConfig[] | null>(null)
  const [saved, setSaved] = useState<Bindings>({})
  const [draft, setDraft] = useState<Bindings>({})
  const [tls, setTLS] = useState<Record<string, NodeInboundTLSBinding>>({})
  const [savedTLS, setSavedTLS] = useState<Record<string, NodeInboundTLSBinding>>({})
  const [domains, setDomains] = useState<ManagedDomain[]>([])
  const [certs, setCerts] = useState<ProtocolCertificate[]>([])
  const [admission, setAdmission] = useState<NodeAdmission | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [tlsPending, setTLSPending] = useState('')
  const [admissionPending, setAdmissionPending] = useState(false)

  const dirty = !sameJSON(draft, saved)
  useReportDirty(dirty, onDirty)

  const load = useCallback(async () => {
    setError('')
    try {
      const [all, attached, d, c, adm] = await Promise.all([
        listInbounds(),
        listNodeInbounds(nodeId),
        listManagedDomains(nodeId),
        listProtocolCertificates(),
        listNodeAdmissions().catch(() => [] as NodeAdmission[]),
      ])
      const map: Bindings = {}
      for (const a of attached ?? []) {
        map[a.id] = {
          public_address: a.public_address || '',
          public_port: a.public_port || 0,
          frp_enabled: !!a.frp_enabled,
          frpc_config: frpcDraft(a.frpc_config || ''),
          egress_interface: a.egress_interface || '',
        }
      }
      const tlsList = await Promise.all((attached ?? []).map((a) => getNodeInboundTLS(nodeId, a.id).catch(() => null)))
      const tlsMap: Record<string, NodeInboundTLSBinding> = {}
      tlsList.forEach((b) => {
        if (b) tlsMap[b.inbound_id] = b
      })
      setInbounds(all ?? [])
      setSaved(map)
      setDraft(map)
      setTLS(tlsMap)
      setSavedTLS(tlsMap)
      setDomains(d ?? [])
      setCerts(c ?? [])
      setAdmission((adm ?? []).find((a) => a.node_id === nodeId) ?? null)
    } catch (err) {
      setError(errorText(err, '入站加载失败'))
    }
  }, [nodeId])

  useEffect(() => {
    void load()
  }, [load])

  const readyCerts = useMemo(
    () =>
      certs.filter(
        (c) => c.node_id === nodeId && c.status === 'active' && domains.some((d) => d.id === c.managed_domain_id && d.state === 'ready'),
      ),
    [certs, domains, nodeId],
  )

  const toggle = (id: string, on: boolean) =>
    setDraft((cur) => {
      const next = { ...cur }
      if (on) next[id] = saved[id] ? { ...saved[id] } : { ...EMPTY_BINDING }
      else delete next[id]
      return next
    })

  const patch = (id: string, p: Partial<Binding>) =>
    setDraft((cur) => (cur[id] ? { ...cur, [id]: { ...cur[id], ...p } } : cur))

  async function save() {
    if (saving || !inbounds) return
    for (const [id, b] of Object.entries(draft)) {
      if (b.frp_enabled && !b.frpc_config.trim()) {
        toast.danger(`「${inbounds.find((i) => i.id === id)?.name ?? id}」缺少 frpc 配置`)
        return
      }
    }
    const bindings: NodeInboundBinding[] = Object.entries(draft).map(([id, b]) => ({
      inbound_id: id,
      public_address: b.frp_enabled ? undefined : b.public_address.trim() || undefined,
      public_port: b.frp_enabled ? undefined : b.public_port || undefined,
      frp_enabled: b.frp_enabled,
      frpc_config: b.frp_enabled ? b.frpc_config.trim() : '',
      egress_interface: b.egress_interface.trim() || undefined,
    }))
    setSaving(true)
    try {
      const res = await setNodeInboundBindings(nodeId, bindings)
      const msg = res.deploy_message || (res.deployed ? '已保存并下发' : '已保存')
      if (!res.deployed && res.apply_task?.status === 'failed') toast.danger(msg)
      else toast.success(msg)
      setSaved(draft)
      onSaved()
      void load()
    } catch (err) {
      toast.danger(errorText(err, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  async function saveTLS(inboundId: string) {
    const b = tls[inboundId]
    if (!b || tlsPending) return
    if (b.mode === 'managed' && !b.certificate_id) {
      toast.danger('选择一张托管证书')
      return
    }
    setTLSPending(inboundId)
    try {
      const cert = b.mode === 'managed' ? certs.find((c) => c.id === b.certificate_id) : undefined
      const res = await putNodeInboundTLS(nodeId, inboundId, {
        mode: b.mode,
        certificate_id: b.mode === 'managed' ? b.certificate_id : undefined,
        managed_domain_id: cert?.managed_domain_id,
      })
      const stored = res?.binding ?? b
      setTLS((cur) => ({ ...cur, [inboundId]: stored }))
      setSavedTLS((cur) => ({ ...cur, [inboundId]: stored }))
      if (res?.apply_task?.status === 'failed') toast.danger(res.message || 'TLS 已保存，下发失败')
      else toast.success(res?.message || 'TLS 已保存')
    } catch (err) {
      toast.danger(errorText(err, 'TLS 保存失败'))
    } finally {
      setTLSPending('')
    }
  }

  async function toggleAdmission(on: boolean) {
    setAdmissionPending(true)
    try {
      setAdmission(await setNodeAdmission(nodeId, on))
      toast.success(on ? '已开启仅准入用户，约 5 秒后下发' : '已关闭仅准入用户，约 5 秒后下发')
    } catch (err) {
      toast.danger(errorText(err, '操作失败'))
    } finally {
      setAdmissionPending(false)
    }
  }

  if (error && !inbounds) return <LoadError message={error} onRetry={() => void load()} />
  if (!inbounds) return <Skeleton className="h-48 rounded-xl" />

  const shared = admission?.shared_inbounds ?? []
  const attachedCount = Object.keys(draft).length

  return (
    <div className="flex flex-col gap-6">
      <Section
        title={
          <span className="flex items-center gap-2">
            入站
            <Chip size="sm">{attachedCount}</Chip>
          </span>
        }
        actions={
          <Switch isSelected={admission?.admission_only ?? false} isDisabled={admissionPending} onChange={(v) => void toggleAdmission(v)}>
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
              仅准入用户
            </Switch.Content>
          </Switch>
        }
      >
        {shared.length > 0 && (
          <Alert status={admission?.admission_only ? 'warning' : 'default'}>
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>以下入站无法区分用户，仍使用共享凭据</Alert.Title>
              <Alert.Description>
                {shared.map((s) => (
                  <span key={s.id} className="mr-3 inline-block" title={s.reason}>
                    {s.name} <span className="font-mono text-xs">({s.protocol})</span>
                  </span>
                ))}
              </Alert.Description>
            </Alert.Content>
          </Alert>
        )}

        {inbounds.length === 0 ? (
          <EmptyState className="flex flex-col items-center gap-3 py-8 text-center">
            <LayoutList className="size-6 text-muted" />
            <span className="text-sm text-muted">还没有入站</span>
            <Link href="/inbounds" className="text-sm">
              创建入站
            </Link>
          </EmptyState>
        ) : (
          <ul className="flex flex-col">
            {inbounds.map((inb, index) => (
              <li key={inb.id} className="flex flex-col">
                {index > 0 && <Separator className="my-3" />}
                <InboundRow
                  inbound={inb}
                  node={node}
                  binding={draft[inb.id]}
                  attached={!!saved[inb.id]}
                  ifaces={ifaces}
                  tls={tls[inb.id]}
                  tlsDirty={!sameJSON(tls[inb.id], savedTLS[inb.id])}
                  tlsPending={tlsPending === inb.id}
                  certs={readyCerts}
                  disabled={saving}
                  onToggle={(on) => toggle(inb.id, on)}
                  onPatch={(p) => patch(inb.id, p)}
                  onTLS={(b) => setTLS((cur) => ({ ...cur, [inb.id]: b }))}
                  onSaveTLS={() => void saveTLS(inb.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <SaveBar>
        {dirty && (
          <Button variant="tertiary" isDisabled={saving} onPress={() => setDraft(saved)}>
            撤销
          </Button>
        )}
        <Button isDisabled={!dirty} isPending={saving} onPress={() => void save()}>
          保存并下发
        </Button>
      </SaveBar>
    </div>
  )
}

function InboundRow({
  inbound,
  node,
  binding,
  attached,
  ifaces,
  tls,
  tlsDirty,
  tlsPending,
  certs,
  disabled,
  onToggle,
  onPatch,
  onTLS,
  onSaveTLS,
}: {
  inbound: InboundConfig
  node: Node
  binding?: Binding
  attached: boolean
  ifaces: NetworkInterface[]
  tls?: NodeInboundTLSBinding
  tlsDirty: boolean
  tlsPending: boolean
  certs: ProtocolCertificate[]
  disabled: boolean
  onToggle: (on: boolean) => void
  onPatch: (p: Partial<Binding>) => void
  onTLS: (b: NodeInboundTLSBinding) => void
  onSaveTLS: () => void
}) {
  const listenPort = Number(inbound.params?.port) || 0
  const checked = !!binding
  const frpOK = supportsFRP(inbound)
  const host = binding?.public_address || node.public_address || node.address || '—'
  const port = binding?.public_port || (listenPort ? mapPublicPort(node.port_mappings, listenPort) : 0)
  const tlsBinding: NodeInboundTLSBinding = tls ?? { node_id: node.id, inbound_id: inbound.id, mode: 'legacy' }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Checkbox isSelected={checked} isDisabled={disabled || (!inbound.enabled && !checked)} onChange={onToggle}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <span className="font-medium">{inbound.name}</span>
          </Checkbox.Content>
        </Checkbox>
        <div className="flex flex-wrap items-center gap-2">
          {!inbound.enabled && <Chip size="sm" color="default">已停用</Chip>}
          <Chip size="sm" variant="soft">{inbound.protocol}</Chip>
          {listenPort > 0 && <span className="font-mono text-xs text-muted">:{listenPort}</span>}
          {checked && (
            <span className="flex items-center gap-1 font-mono text-xs">
              <ArrowRight className="size-3 text-muted" />
              {binding.frp_enabled ? 'FRP' : `${host}:${port || '—'}`}
            </span>
          )}
        </div>
      </div>

      {binding && (
        <div className="flex flex-col gap-4 pl-7">
          <ToggleButtonGroup
            aria-label="暴露方式"
            size="sm"
            selectionMode="single"
            disallowEmptySelection
            isDisabled={disabled}
            selectedKeys={[binding.frp_enabled ? 'frp' : 'direct']}
            onSelectionChange={(keys) => onPatch({ frp_enabled: [...keys][0] === 'frp' })}
          >
            <ToggleButton id="direct">直连</ToggleButton>
            <ToggleButton id="frp" isDisabled={!frpOK}>
              <ToggleButtonGroup.Separator />
              FRP 穿透
            </ToggleButton>
          </ToggleButtonGroup>

          {binding.frp_enabled ? (
            <TextField value={binding.frpc_config} onChange={(v) => onPatch({ frpc_config: v })} isDisabled={disabled}>
              <Label>frpc 配置（TOML）</Label>
              <TextArea rows={10} spellCheck={false} className="font-mono text-xs" placeholder={FRPC_PLACEHOLDER} />
              <Description>粘贴服务商提供的配置，只保留一条 TCP proxy；localIP/localPort 会自动替换</Description>
            </TextField>
          ) : (
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
              <TextField value={binding.public_address} onChange={(v) => onPatch({ public_address: v })} isDisabled={disabled}>
                <Label>公网地址</Label>
                <Input className="font-mono" placeholder={node.public_address || node.address || '节点默认地址'} />
              </TextField>
              <NumberField
                minValue={0}
                maxValue={65535}
                formatOptions={{ useGrouping: false }}
                value={binding.public_port || NaN}
                isDisabled={disabled}
                onChange={(v) => onPatch({ public_port: Number.isFinite(v) ? v : 0 })}
              >
                <Label>公网端口</Label>
                <NumberField.Group>
                  <NumberField.Input className="font-mono" placeholder={listenPort ? String(mapPublicPort(node.port_mappings, listenPort)) : '监听端口'} />
                </NumberField.Group>
              </NumberField>
            </div>
          )}

          <InterfaceSelect
            className="max-w-sm"
            label="出口网卡"
            defaultLabel="跟随节点"
            ifaces={ifaces}
            value={binding.egress_interface}
            isDisabled={disabled}
            onChange={(v) => onPatch({ egress_interface: v })}
          />

          {supportsManagedTLS(inbound) && (
            <div className="flex flex-wrap items-end gap-3">
              <Select
                className="w-44"
                value={tlsBinding.mode}
                isDisabled={!attached || tlsPending}
                onChange={(key: Key | Key[] | null) => {
                  const mode = key === 'managed' ? 'managed' : 'legacy'
                  onTLS({
                    ...tlsBinding,
                    mode,
                    certificate_id: mode === 'managed' ? tlsBinding.certificate_id || certs[0]?.id || '' : undefined,
                  })
                }}
              >
                <Label>
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="size-3.5" />
                    TLS
                  </span>
                </Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id="legacy" textValue="入站自带">
                      入站自带
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                    <ListBox.Item id="managed" textValue="托管证书">
                      托管证书
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  </ListBox>
                </Select.Popover>
              </Select>
              {tlsBinding.mode === 'managed' && (
                <Select
                  className="min-w-56 flex-1"
                  placeholder={certs.length ? '选择证书' : '本节点没有可用证书'}
                  value={tlsBinding.certificate_id || null}
                  isDisabled={!attached || tlsPending || certs.length === 0}
                  onChange={(key: Key | Key[] | null) => key && onTLS({ ...tlsBinding, certificate_id: String(key) })}
                >
                  <Label>证书</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {certs.map((c) => (
                        <ListBox.Item key={c.id} id={c.id} textValue={c.domains.join(', ')}>
                          <span className="font-mono">{c.domains.join(', ')}</span>
                          <span className="text-xs text-muted">r{c.revision}</span>
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              )}
              {attached ? (
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={!tlsDirty || (tlsBinding.mode === 'managed' && !tlsBinding.certificate_id)}
                  isPending={tlsPending}
                  onPress={onSaveTLS}
                >
                  保存 TLS
                </Button>
              ) : (
                <span className="pb-2 text-xs text-muted">保存关联后可设置</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
