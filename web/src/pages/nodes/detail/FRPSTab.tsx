import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Chip,
  Disclosure,
  EmptyState,
  Input,
  Label,
  ListBox,
  NumberField,
  Select,
  Skeleton,
  Switch,
  Table,
  TextField,
  toast,
  type Key,
} from '@heroui/react'
import { Eye, Play, Plus, Stop, TrashBin, ArrowsRotateRight, Key as KeyIcon, PlugConnection } from '@gravity-ui/icons'
import {
  getNodeFRPS,
  getNodeFRPSMappings,
  getNodeFRPSStatus,
  listManagedDomains,
  putNodeFRPS,
  revealNodeFRPSToken,
  startNodeFRPS,
  stopNodeFRPS,
  type FRPServerConfig,
  type FRPServerMapping,
  type FRPServerMappings,
  type ManagedDomain,
  type Node,
  type PutFRPServerConfigInput,
} from '../../../api/client'
import { CopyField, IconAction, LoadError, StatusChip, errorText, relativeTime } from '../../../components/common'
import { confirm } from '../../../components/confirm'
import { formatBytes, runtimeLabel } from '../../../lib/nodeDisplay'
import { DEFAULT_KEY, SaveBar, Section, hasCapability, useDraft, useReportDirty, type DirtyReporter } from './shared'

const POLL_MS = 15_000

function draftFrom(c: FRPServerConfig): PutFRPServerConfigInput {
  return {
    enabled: c.enabled,
    bind_addr: c.bind_addr || '0.0.0.0',
    bind_port: c.bind_port || 7000,
    proxy_bind_addr: c.proxy_bind_addr || '0.0.0.0',
    allow_ports: (c.allow_ports ?? []).map((r) => ({ ...r })),
    // tls_force is mandatory; a legacy false value is corrected on save.
    tls_force: true,
    max_ports_per_client: c.max_ports_per_client || 0,
    vhost_http_port: c.vhost_http_port || 0,
    vhost_https_port: c.vhost_https_port || 0,
    tcpmux_httpconnect_port: c.tcpmux_httpconnect_port || 0,
    subdomain_host: c.subdomain_host || '',
    managed_domain_id: c.managed_domain_id || '',
  }
}

function runtimeTone(state?: string) {
  return state === 'running' ? 'success' : state === 'error' ? 'danger' : 'default'
}

export function FRPSTab({
  node,
  active,
  onDirty,
}: {
  node: Node
  active: boolean
  onDirty: DirtyReporter
}) {
  const [config, setConfig] = useState<FRPServerConfig | null>(null)
  const [domains, setDomains] = useState<ManagedDomain[]>([])
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const [c, d] = await Promise.all([getNodeFRPS(node.id), listManagedDomains(node.id).catch(() => [] as ManagedDomain[])])
      setConfig(c)
      setDomains(d ?? [])
    } catch (err) {
      setError(errorText(err, 'FRPS 配置加载失败'))
    }
  }, [node.id])

  useEffect(() => {
    void load()
  }, [load])

  if (error && !config) return <LoadError message={error} onRetry={() => void load()} />
  if (!config) return <Skeleton className="h-48 rounded-xl" />
  return <FRPSForm node={node} config={config} setConfig={setConfig} domains={domains} active={active} onDirty={onDirty} />
}

function FRPSForm({
  node,
  config,
  setConfig,
  domains,
  active,
  onDirty,
}: {
  node: Node
  config: FRPServerConfig
  setConfig: (c: FRPServerConfig) => void
  domains: ManagedDomain[]
  active: boolean
  onDirty: DirtyReporter
}) {
  const base = useMemo(() => draftFrom(config), [config])
  const { draft, setDraft, dirty, reset } = useDraft(base)
  useReportDirty(dirty, onDirty)
  const [pending, setPending] = useState<'' | 'save' | 'start' | 'stop' | 'refresh' | 'rotate' | 'reveal'>('')
  const [token, setToken] = useState('')
  const patch = (p: Partial<PutFRPServerConfigInput>) => setDraft((cur) => ({ ...cur, ...p }))

  const running = config.runtime_state === 'running'
  const supported = !node.capabilities?.length || hasCapability(node.capabilities, 'frps-v1')
  const boundDomain = domains.find((d) => d.id === draft.managed_domain_id)
  const serverAddr = boundDomain?.fqdn || config.server_addr || node.public_address || node.address || '节点地址'

  async function run<T>(key: typeof pending, fn: () => Promise<T>, ok: string, fail: string): Promise<T | undefined> {
    if (pending) return
    setPending(key)
    try {
      const res = await fn()
      toast.success(ok)
      return res
    } catch (err) {
      toast.danger(errorText(err, fail))
    } finally {
      setPending('')
    }
  }

  async function save() {
    const updated = await run('save', () => putNodeFRPS(node.id, { ...draft, tls_force: true }), '已保存并应用', 'FRPS 保存失败')
    if (updated) {
      setConfig(updated)
      if (updated.generated_auth_token) setToken(updated.generated_auth_token)
    }
  }

  async function rotate() {
    const ok = await confirm({
      title: '轮换 FRPS Token',
      body: '所有 frpc 客户端需要换用新 Token 才能继续连接。',
      action: '轮换',
      danger: true,
    })
    if (!ok) return
    const updated = await run('rotate', () => putNodeFRPS(node.id, { ...base, rotate_auth_token: true }), 'Token 已轮换', '轮换 Token 失败')
    if (updated) {
      setConfig(updated)
      setToken(updated.generated_auth_token || '')
    }
  }

  async function reveal() {
    const res = await run('reveal', () => revealNodeFRPSToken(node.id), '已获取 Token', '获取 Token 失败')
    if (res) setToken(res.auth_token)
  }

  async function lifecycle(action: 'start' | 'stop' | 'refresh') {
    const fn = action === 'start' ? startNodeFRPS : action === 'stop' ? stopNodeFRPS : getNodeFRPSStatus
    const label = action === 'start' ? '已启动' : action === 'stop' ? '已停止' : '状态已刷新'
    const updated = await run(action, () => fn(node.id), `FRPS ${label}`, 'FRPS 操作失败')
    if (updated) setConfig(updated)
  }

  const ranges = draft.allow_ports

  return (
    <div className="flex flex-col gap-6">
      {!supported && (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Agent 不支持 FRPS，升级后才能下发</Alert.Title>
          </Alert.Content>
        </Alert>
      )}

      <Section
        title={
          <span className="flex items-center gap-2">
            FRP Server
            <StatusChip tone={runtimeTone(config.runtime_state)}>{runtimeLabel(config.runtime_state || 'stopped')}</StatusChip>
            {config.frps_version && <Chip size="sm" variant="soft">{config.frps_version}</Chip>}
          </span>
        }
        actions={
          <>
            <IconAction
              icon={ArrowsRotateRight}
              label="刷新状态"
              isPending={pending === 'refresh'}
              isDisabled={!!pending}
              onPress={() => void lifecycle('refresh')}
            />
            {running ? (
              <Button
                size="sm"
                variant="danger-soft"
                isPending={pending === 'stop'}
                isDisabled={!!pending || dirty || !config.desired_hash}
                onPress={() => void lifecycle('stop')}
              >
                {pending !== 'stop' && <Stop />}
                停止
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                isPending={pending === 'start'}
                isDisabled={!!pending || dirty || !config.desired_hash}
                onPress={() => void lifecycle('start')}
              >
                {pending !== 'start' && <Play />}
                启动
              </Button>
            )}
          </>
        }
      >
        {config.last_error && (
          <Alert status="danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>最近错误</Alert.Title>
              <Alert.Description className="break-all">{config.last_error}</Alert.Description>
            </Alert.Content>
          </Alert>
        )}

        <Switch isSelected={draft.enabled} onChange={(v) => patch({ enabled: v })}>
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
            启用 FRPS
          </Switch.Content>
        </Switch>

        <div className="grid gap-4 md:grid-cols-2">
          <Select
            value={draft.managed_domain_id || DEFAULT_KEY}
            onChange={(key: Key | Key[] | null) => patch({ managed_domain_id: key === DEFAULT_KEY || key == null ? '' : String(key) })}
          >
            <Label>frpc 连接域名</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id={DEFAULT_KEY} textValue="节点地址">
                  节点地址
                  <ListBox.ItemIndicator />
                </ListBox.Item>
                {domains.map((d) => (
                  <ListBox.Item key={d.id} id={d.id} textValue={d.fqdn}>
                    <span className="font-mono">{d.fqdn}</span>
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
          <CopyField label="frpc 服务端" value={`${serverAddr}:${draft.bind_port}`} />
        </div>

        <div className="flex flex-wrap items-end gap-3">
          {token ? (
            <CopyField label="auth.token" value={token} className="min-w-64 flex-1" />
          ) : (
            <Button
              size="sm"
              variant="secondary"
              isPending={pending === 'reveal'}
              isDisabled={!config.has_auth_token || !!pending}
              onPress={() => void reveal()}
            >
              {pending !== 'reveal' && <Eye />}
              显示 Token
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            isPending={pending === 'rotate'}
            isDisabled={!config.has_auth_token || dirty || !!pending}
            onPress={() => void rotate()}
          >
            {pending !== 'rotate' && <KeyIcon />}
            轮换 Token
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">端口池</span>
          {ranges.length === 0 ? (
            <Chip size="sm">不限</Chip>
          ) : (
            ranges.map((r, i) => (
              <Chip key={i} size="sm" variant="soft">
                <span className="font-mono">
                  {r.start}–{r.end}
                </span>
              </Chip>
            ))
          )}
          <Chip size="sm" color="success" variant="soft">
            强制 TLS
          </Chip>
        </div>

        <Disclosure>
          <Disclosure.Heading>
            <Button slot="trigger" size="sm" variant="ghost">
              高级设置
              <Disclosure.Indicator />
            </Button>
          </Disclosure.Heading>
          <Disclosure.Content>
            <Disclosure.Body className="flex flex-col gap-4 pt-3">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <TextField value={draft.bind_addr} onChange={(v) => patch({ bind_addr: v })}>
                  <Label>控制绑定地址</Label>
                  <Input className="font-mono" placeholder="0.0.0.0" />
                </TextField>
                <PortField label="控制端口" min={1} value={draft.bind_port} onChange={(v) => patch({ bind_port: v || 7000 })} />
                <TextField value={draft.proxy_bind_addr} onChange={(v) => patch({ proxy_bind_addr: v })}>
                  <Label>代理绑定地址</Label>
                  <Input className="font-mono" placeholder="0.0.0.0" />
                </TextField>
                <PortField
                  label="每客户端端口上限"
                  value={draft.max_ports_per_client}
                  max={65535}
                  placeholder="不限"
                  onChange={(v) => patch({ max_ports_per_client: v })}
                />
                <PortField label="vhost HTTP 端口" value={draft.vhost_http_port ?? 0} placeholder="关闭" onChange={(v) => patch({ vhost_http_port: v })} />
                <PortField label="vhost HTTPS 端口" value={draft.vhost_https_port ?? 0} placeholder="关闭" onChange={(v) => patch({ vhost_https_port: v })} />
                <PortField
                  label="TCPMux 端口"
                  value={draft.tcpmux_httpconnect_port ?? 0}
                  placeholder="关闭"
                  onChange={(v) => patch({ tcpmux_httpconnect_port: v })}
                />
                <TextField value={draft.subdomain_host ?? ''} onChange={(v) => patch({ subdomain_host: v })}>
                  <Label>子域名后缀</Label>
                  <Input className="font-mono" placeholder="frp.example.com" />
                </TextField>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>允许的代理端口</Label>
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => patch({ allow_ports: [...ranges, { start: 20000, end: 30000 }] })}
                  >
                    <Plus />
                    添加范围
                  </Button>
                </div>
                {ranges.map((r, i) => (
                  <div key={i} className="flex items-end gap-2">
                    <PortField
                      label="起"
                      hideLabel
                      min={1}
                      value={r.start}
                      onChange={(v) => patch({ allow_ports: ranges.map((x, j) => (j === i ? { ...x, start: v } : x)) })}
                    />
                    <span className="pb-2 text-muted">–</span>
                    <PortField
                      label="止"
                      hideLabel
                      min={1}
                      value={r.end}
                      onChange={(v) => patch({ allow_ports: ranges.map((x, j) => (j === i ? { ...x, end: v } : x)) })}
                    />
                    <IconAction
                      icon={TrashBin}
                      label="删除范围"
                      onPress={() => patch({ allow_ports: ranges.filter((_, j) => j !== i) })}
                    />
                  </div>
                ))}
              </div>
            </Disclosure.Body>
          </Disclosure.Content>
        </Disclosure>
      </Section>

      <SaveBar>
        {dirty && (
          <Button variant="tertiary" isDisabled={!!pending} onPress={reset}>
            撤销
          </Button>
        )}
        <Button isDisabled={!dirty || !!pending} isPending={pending === 'save'} onPress={() => void save()}>
          {!config.desired_hash && draft.enabled ? '保存并启动' : '保存并应用'}
        </Button>
      </SaveBar>

      <LiveMappings node={node} running={running} active={active} host={node.public_address || node.address || ''} />
    </div>
  )
}

function PortField({
  label,
  value,
  onChange,
  min = 0,
  max = 65535,
  placeholder,
  hideLabel,
}: {
  label: string
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  placeholder?: string
  hideLabel?: boolean
}) {
  return (
    <NumberField
      aria-label={hideLabel ? label : undefined}
      minValue={min}
      maxValue={max}
      formatOptions={{ useGrouping: false }}
      value={value || (placeholder ? NaN : value)}
      onChange={(v) => onChange(Number.isFinite(v) ? v : 0)}
    >
      {!hideLabel && <Label>{label}</Label>}
      <NumberField.Group>
        <NumberField.Input className="font-mono" placeholder={placeholder} />
      </NumberField.Group>
    </NumberField>
  )
}

function exposure(m: FRPServerMapping, host: string): string {
  if (m.remote_port) return `${host || '节点地址'}:${m.remote_port}`
  if (m.custom_domains?.length) return m.custom_domains.join(', ')
  if (m.subdomain) return m.subdomain
  return '—'
}

function backend(m: FRPServerMapping): string {
  if (m.plugin) return `plugin:${m.plugin}`
  if (m.local_port) return `${m.local_ip || '127.0.0.1'}:${m.local_port}`
  return m.local_ip || '—'
}

function LiveMappings({ node, running, active, host }: { node: Node; running: boolean; active: boolean; host: string }) {
  const [data, setData] = useState<FRPServerMappings | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const supported = hasCapability(node.capabilities, 'frps-mappings-v1')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await getNodeFRPSMappings(node.id))
      setError('')
    } catch (err) {
      setError(errorText(err, '在线列表获取失败'))
    } finally {
      setLoading(false)
    }
  }, [node.id])

  useEffect(() => {
    if (!running || !supported || !active) return
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [running, supported, active, load])

  const clients = data?.clients ?? []
  const mappings = data?.mappings ?? []
  const conns = mappings.reduce((t, m) => t + (m.current_connections ?? 0), 0)
  const traffic = mappings.reduce((t, m) => t + (m.traffic_in_bytes ?? 0) + (m.traffic_out_bytes ?? 0), 0)

  return (
    <Section
      title="在线"
      actions={
        running && supported ? (
          <>
            {data?.collected_at_unix ? <span className="text-xs text-muted">{relativeTime(data.collected_at_unix)}</span> : null}
            <IconAction icon={ArrowsRotateRight} label="刷新" isPending={loading} onPress={() => void load()} />
          </>
        ) : undefined
      }
    >
      {!supported ? (
        <span className="text-sm text-muted">Agent 不支持在线查询，升级后可用</span>
      ) : !running ? (
        <EmptyState className="flex flex-col items-center gap-2 py-6 text-center">
          <PlugConnection className="size-6 text-muted" />
          <span className="text-sm text-muted">FRPS 未运行</span>
        </EmptyState>
      ) : (
        <>
          {error && <span className="text-sm text-danger">{error}</span>}
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              ['客户端', String(clients.length)],
              ['映射', String(mappings.length)],
              ['连接', String(conns)],
              ['今日流量', formatBytes(traffic)],
            ].map(([label, value]) => (
              <div key={label} className="flex flex-col gap-0.5">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>

          <Table>
            <Table.ScrollContainer>
              <Table.Content aria-label="frpc 客户端" className="min-w-[560px]">
                <Table.Header>
                  <Table.Column isRowHeader>客户端</Table.Column>
                  <Table.Column>主机</Table.Column>
                  <Table.Column>来源</Table.Column>
                  <Table.Column>版本</Table.Column>
                  <Table.Column>连接于</Table.Column>
                </Table.Header>
                <Table.Body
                  items={clients.map((c) => ({ ...c, id: c.key || c.run_id || c.client_id || c.client_ip || '' }))}
                  renderEmptyState={() => <span className="block py-4 text-center text-sm text-muted">没有在线客户端</span>}
                >
                  {(c) => (
                    <Table.Row id={c.id}>
                      <Table.Cell>
                        <span className="font-mono text-xs">{c.client_id || c.user || c.run_id || '匿名'}</span>
                      </Table.Cell>
                      <Table.Cell className="text-sm">{c.hostname || '—'}</Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-xs">{c.client_ip || '—'}</span>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-xs">{c.version || '—'}</span>
                      </Table.Cell>
                      <Table.Cell className="text-sm text-muted">{relativeTime(c.connected_at_unix)}</Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>

          <Table>
            <Table.ScrollContainer>
              <Table.Content aria-label="端口映射" className="min-w-[640px]">
                <Table.Header>
                  <Table.Column isRowHeader>名称</Table.Column>
                  <Table.Column>类型</Table.Column>
                  <Table.Column>公网入口</Table.Column>
                  <Table.Column>后端</Table.Column>
                  <Table.Column>连接</Table.Column>
                  <Table.Column>流入 / 流出</Table.Column>
                </Table.Header>
                <Table.Body
                  items={mappings.map((m) => ({ ...m, id: `${m.type}:${m.name}` }))}
                  renderEmptyState={() => <span className="block py-4 text-center text-sm text-muted">没有映射</span>}
                >
                  {(m) => (
                    <Table.Row id={m.id}>
                      <Table.Cell>
                        <span className="font-mono text-xs">{m.name}</span>
                      </Table.Cell>
                      <Table.Cell>
                        <Chip size="sm" variant="soft">{m.type}</Chip>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-xs">{exposure(m, host)}</span>
                      </Table.Cell>
                      <Table.Cell>
                        <span className="font-mono text-xs">{backend(m)}</span>
                      </Table.Cell>
                      <Table.Cell className="tabular-nums">{m.current_connections ?? 0}</Table.Cell>
                      <Table.Cell className="whitespace-nowrap text-sm tabular-nums">
                        {formatBytes(m.traffic_in_bytes ?? 0)} / {formatBytes(m.traffic_out_bytes ?? 0)}
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </>
      )}
    </Section>
  )
}
