import { useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Chip,
  Description,
  FieldError,
  Input,
  InputGroup,
  Label,
  NumberField,
  Switch,
  Tag,
  TagGroup,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  toast,
  type Key,
} from '@heroui/react'
import { Eye, EyeSlash, Terminal } from '@gravity-ui/icons'
import {
  getNodeInstallCommand,
  updateNode,
  type MetaInfo,
  type Node,
  type NodeInstallInfo,
  type PortMapping,
  type UpdateNodeInput,
} from '../../../api/client'
import { errorText, relativeTime } from '../../../components/common'
import { clientVersionLine, coreVersion, formatTime, isAgentOutdated } from '../../../lib/nodeDisplay'
import { InstallPanel } from '../InstallPanel'
import { Info, SaveBar, Section, hasCapability, hostValidationError, useDraft, useReportDirty, type DirtyReporter } from './shared'

type Form = {
  name: string
  labels: string[]
  token: string
  mode: 'push' | 'uplink'
  address: string
  grpcPort: number
  publicAddress: string
  ddns: boolean
  portMappings: PortMapping[]
}

function formFromNode(node: Node): Form {
  return {
    name: node.name || '',
    labels: [...(node.labels ?? [])],
    token: node.token || '',
    mode: node.control_mode === 'uplink' ? 'uplink' : 'push',
    address: node.address || '',
    grpcPort: node.grpc_port || 50051,
    publicAddress: node.public_address || '',
    ddns: node.ddns_enabled !== false,
    portMappings: (node.port_mappings ?? []).map((m) => ({ ...m })),
  }
}

const DAY = 86400

export function OverviewTab({
  node,
  meta,
  onSaved,
  onDirty,
}: {
  node: Node
  meta: MetaInfo | null
  onSaved: (node: Node) => void
  onDirty: DirtyReporter
}) {
  const base = useMemo(() => formFromNode(node), [node])
  const { draft: form, setDraft: setForm, dirty, reset } = useDraft(base)
  useReportDirty(dirty, onDirty)

  const [errors, setErrors] = useState<Partial<Record<'name' | 'address' | 'publicAddress', string>>>({})
  const [saving, setSaving] = useState(false)
  const [labelDraft, setLabelDraft] = useState('')
  const [tokenVisible, setTokenVisible] = useState(false)
  const [install, setInstall] = useState<NodeInstallInfo | null>(null)
  const [installPending, setInstallPending] = useState(false)

  const patch = (p: Partial<Form>) => setForm((cur) => ({ ...cur, ...p }))
  const canUplink = hasCapability(node.capabilities, 'uplink-v1') || node.control_mode === 'uplink'
  const push = form.mode === 'push'

  const installed = Boolean(node.agent_version || node.last_seen_unix || node.uplink_last_seen_unix || node.pki_cert_serial)
  const recommended = meta?.recommended_agent_version
  const version = coreVersion(node)
  const outdated = installed && isAgentOutdated(version, recommended)
  const now = Date.now() / 1000
  const pkiLeft = node.pki_not_after_unix ? node.pki_not_after_unix - now : undefined

  function addLabel() {
    const tag = labelDraft.trim().replace(/,$/, '')
    if (tag && !form.labels.includes(tag)) patch({ labels: [...form.labels, tag] })
    setLabelDraft('')
  }

  async function save() {
    if (saving) return
    const next: typeof errors = {}
    if (!form.name.trim()) next.name = '填写节点名称'
    if (push) {
      const e = hostValidationError(form.address)
      if (e) next.address = e
    }
    const pe = hostValidationError(form.publicAddress)
    if (pe) next.publicAddress = pe
    setErrors(next)
    if (Object.keys(next).length > 0) return

    const input: UpdateNodeInput = {
      name: form.name.trim(),
      labels: form.labels,
      public_address: form.publicAddress.trim(),
      ddns_enabled: form.ddns,
      control_mode: form.mode,
      port_mappings: form.portMappings,
    }
    if (push) {
      input.address = form.address.trim()
      input.grpc_port = form.grpcPort
    }
    if (form.token !== (node.token || '')) input.token = form.token
    setSaving(true)
    try {
      const updated = await updateNode(node.id, input)
      onSaved(updated)
      toast.success('已保存')
    } catch (err) {
      toast.danger(errorText(err, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  async function generateInstall() {
    setInstallPending(true)
    try {
      setInstall(await getNodeInstallCommand(node.id))
    } catch (err) {
      toast.danger(errorText(err, '生成安装命令失败'))
    } finally {
      setInstallPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {node.last_error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>最近错误</Alert.Title>
            <Alert.Description className="break-all">{node.last_error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {!installed && (
        <Section
          title="安装 Agent"
          actions={
            <Button size="sm" variant={install ? 'tertiary' : 'primary'} isPending={installPending} onPress={() => void generateInstall()}>
              {!installPending && <Terminal />}
              {install ? '重新生成' : '生成安装命令'}
            </Button>
          }
        >
          {install ? <InstallPanel info={install} /> : <span className="text-sm text-muted">节点尚未上报</span>}
        </Section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-6">
          <Section title="节点">
            <TextField isRequired isInvalid={!!errors.name} value={form.name} onChange={(v) => { patch({ name: v }); setErrors((e) => ({ ...e, name: undefined })) }}>
              <Label>名称</Label>
              <Input />
              <FieldError>{errors.name}</FieldError>
            </TextField>

            <div className="flex flex-col gap-2">
              <TextField value={labelDraft} onChange={setLabelDraft}>
                <Label>标签</Label>
                <Input
                  placeholder="输入后回车"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault()
                      addLabel()
                    }
                  }}
                  onBlur={addLabel}
                />
              </TextField>
              {form.labels.length > 0 && (
                <TagGroup
                  aria-label="标签"
                  size="sm"
                  onRemove={(keys: Set<Key>) => patch({ labels: form.labels.filter((l) => !keys.has(l)) })}
                >
                  <TagGroup.List>
                    {form.labels.map((l) => (
                      <Tag key={l} id={l} textValue={l}>
                        {l}
                      </Tag>
                    ))}
                  </TagGroup.List>
                </TagGroup>
              )}
            </div>

            <TextField type={tokenVisible ? 'text' : 'password'} value={form.token} onChange={(v) => patch({ token: v })}>
              <Label>Agent Token</Label>
              <InputGroup>
                <InputGroup.Input className="font-mono text-xs" autoComplete="new-password" placeholder="使用默认 Token" />
                <InputGroup.Suffix className="pr-1">
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={tokenVisible ? '隐藏' : '显示'}
                    onPress={() => setTokenVisible((v) => !v)}
                  >
                    {tokenVisible ? <EyeSlash /> : <Eye />}
                  </Button>
                </InputGroup.Suffix>
              </InputGroup>
            </TextField>
          </Section>

          <Section title="控制通道">
            <div className="flex flex-col gap-2">
              <Label>控制模式</Label>
              <ToggleButtonGroup
                aria-label="控制模式"
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={[form.mode]}
                onSelectionChange={(keys) => {
                  const k = [...keys][0]
                  if (k === 'push' || k === 'uplink') patch({ mode: k })
                }}
              >
                <ToggleButton id="push">push · Panel 拨号</ToggleButton>
                <ToggleButton id="uplink" isDisabled={!canUplink}>
                  <ToggleButtonGroup.Separator />
                  uplink · Agent 上行
                </ToggleButton>
              </ToggleButtonGroup>
              {!canUplink && <Description>Agent 未上报 uplink 能力，升级后可切换</Description>}
            </div>
            {push && (
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
                <TextField isInvalid={!!errors.address} value={form.address} onChange={(v) => { patch({ address: v }); setErrors((e) => ({ ...e, address: undefined })) }}>
                  <Label>控制地址</Label>
                  <Input className="font-mono" placeholder="公网 IP / 域名 / VPN 地址" />
                  <FieldError>{errors.address}</FieldError>
                </TextField>
                <NumberField
                  minValue={1}
                  maxValue={65535}
                  formatOptions={{ useGrouping: false }}
                  value={form.grpcPort}
                  onChange={(v) => patch({ grpcPort: Number.isFinite(v) ? v : 50051 })}
                >
                  <Label>gRPC 端口</Label>
                  <NumberField.Group>
                    <NumberField.Input className="font-mono" />
                  </NumberField.Group>
                </NumberField>
              </div>
            )}
          </Section>

          <Section title="对外地址">
            <TextField isInvalid={!!errors.publicAddress} value={form.publicAddress} onChange={(v) => { patch({ publicAddress: v }); setErrors((e) => ({ ...e, publicAddress: undefined })) }}>
              <Label>默认公网地址</Label>
              <Input className="font-mono" placeholder={node.address || '客户端连接的 IP 或域名'} />
              <Description>订阅默认使用此地址，入站可单独覆盖</Description>
              <FieldError>{errors.publicAddress}</FieldError>
            </TextField>
            <Switch isSelected={form.ddns} onChange={(v) => patch({ ddns: v })}>
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
                DDNS 自动解析
              </Switch.Content>
            </Switch>
            {form.portMappings.length > 0 && (
              <TagGroup
                size="sm"
                onRemove={(keys: Set<Key>) =>
                  patch({ portMappings: form.portMappings.filter((m) => !keys.has(String(m.listen_port))) })
                }
              >
                <Label>端口映射（旧版）</Label>
                <TagGroup.List>
                  {form.portMappings.map((m) => (
                    <Tag key={m.listen_port} id={String(m.listen_port)} textValue={`${m.listen_port} → ${m.public_port}`}>
                      <span className="font-mono">
                        {m.listen_port} → {m.public_port}
                      </span>
                    </Tag>
                  ))}
                </TagGroup.List>
                <Description>入站设置了公网端口时以入站为准</Description>
              </TagGroup>
            )}
          </Section>

          <SaveBar>
            {dirty && (
              <Button variant="tertiary" isDisabled={saving} onPress={() => { reset(); setErrors({}) }}>
                撤销
              </Button>
            )}
            <Button isDisabled={!dirty} isPending={saving} onPress={() => void save()}>
              保存
            </Button>
          </SaveBar>
        </div>

        <div className="flex flex-col gap-6">
          <Section title="版本">
            <dl className="flex flex-col gap-3">
              <Info label="Agent">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{version || '—'}</span>
                  {node.core_commit && <span className="font-mono text-xs text-muted">{node.core_commit.slice(0, 8)}</span>}
                  {installed && recommended && (
                    outdated ? (
                      <Chip size="sm" color="warning" variant="soft">可升级 {recommended}</Chip>
                    ) : (
                      <Chip size="sm" color="success" variant="soft">最新</Chip>
                    )
                  )}
                </span>
              </Info>
              <Info label="sing-box" mono>{node.singbox_version || '—'}</Info>
              {clientVersionLine(node) && <Info label="客户端">{clientVersionLine(node)}</Info>}
              {node.luci_version && <Info label="LuCI" mono>{node.luci_version}</Info>}
            </dl>
          </Section>

          <Section title="状态">
            <dl className="flex flex-col gap-3">
              <Info label="最后上报">
                <span title={formatTime(node.report_last_seen_unix || node.last_seen_unix || node.uplink_last_seen_unix)}>
                  {relativeTime(node.report_last_seen_unix || node.last_seen_unix || node.uplink_last_seen_unix)}
                </span>
              </Info>
              <Info label="管理面证书">
                {node.pki_not_after_unix ? (
                  <Tooltip>
                    <Tooltip.Trigger>
                      <span
                        className={pkiLeft !== undefined && pkiLeft < 0 ? 'text-danger' : pkiLeft !== undefined && pkiLeft < 14 * DAY ? 'text-warning' : undefined}
                      >
                        {pkiLeft !== undefined && pkiLeft < 0 ? '已过期' : `${relativeTime(node.pki_not_after_unix)}过期`}
                      </span>
                    </Tooltip.Trigger>
                    <Tooltip.Content>
                      <span className="font-mono text-xs">{node.pki_cert_serial || ''}</span> {formatTime(node.pki_not_after_unix)}
                    </Tooltip.Content>
                  </Tooltip>
                ) : (
                  <span className="text-muted">—</span>
                )}
              </Info>
              <Info label="配置哈希" mono>{node.config_hash ? node.config_hash.slice(0, 12) : '—'}</Info>
              <Info label="创建">{formatTime(node.created_at_unix)}</Info>
              <Info label="ID" mono>{node.id}</Info>
            </dl>
          </Section>
        </div>
      </div>
    </div>
  )
}
