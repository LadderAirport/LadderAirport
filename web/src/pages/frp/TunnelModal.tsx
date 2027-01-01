import { useEffect, useState } from 'react'
import { Modal, toast } from '@heroui/react'
import {
  createFRPTunnel,
  updateFRPTunnel,
  type FRPNodeSummary,
  type ManagedFRPClient,
  type ManagedFRPTunnel,
} from '@/api/client'
import { errorText } from '@/components/common'
import { Advanced, ChoiceField, ModalActions, NumberInput, SelectField, SwitchField, TextInput } from '@/components/form'
import { PROXY_TYPES, isPortType, isSecretType, isVhostType, splitList, typeBlockedReason } from './helpers'

type Draft = {
  node_id: string
  client_id: string
  name: string
  type: string
  local_ip: string
  local_port: number
  remote_port: number
  domains: string
  subdomain: string
  locations: string
  host_header_rewrite: string
  http_user: string
  http_password: string
  secret_key: string
  allow_users: string
  proxy_protocol_version: string
  use_encryption: boolean
  use_compression: boolean
  bandwidth_limit: string
  enabled: boolean
}

function toDraft(t: ManagedFRPTunnel | null, nodeId: string, clientId: string): Draft {
  return {
    node_id: t?.node_id ?? nodeId,
    client_id: t?.client_id ?? clientId,
    name: t?.name ?? '',
    type: t?.type ?? 'tcp',
    local_ip: t?.local_ip ?? '127.0.0.1',
    local_port: t?.local_port ?? 22,
    remote_port: t?.remote_port ?? 0,
    domains: (t?.custom_domains ?? []).join(', '),
    subdomain: t?.subdomain ?? '',
    locations: (t?.locations ?? []).join(', '),
    host_header_rewrite: t?.host_header_rewrite ?? '',
    http_user: t?.http_user ?? '',
    http_password: t?.http_password ?? '',
    secret_key: t?.secret_key ?? '',
    allow_users: (t?.allow_users ?? []).join(', '),
    proxy_protocol_version: t?.proxy_protocol_version ?? '',
    use_encryption: t?.use_encryption ?? false,
    use_compression: t?.use_compression ?? false,
    bandwidth_limit: t?.bandwidth_limit ?? '',
    enabled: t?.enabled ?? true,
  }
}

const TYPE_LABELS: Record<string, string> = {
  tcp: 'TCP',
  udp: 'UDP',
  http: 'HTTP',
  https: 'HTTPS',
  tcpmux: 'TCPMux',
  stcp: 'STCP（私密）',
  xtcp: 'XTCP（P2P）',
  sudp: 'SUDP（私密）',
}

export function TunnelModal({
  isOpen,
  tunnel,
  defaultClientId,
  nodes,
  clients,
  onClose,
  onSaved,
}: {
  isOpen: boolean
  /** null = create. */
  tunnel: ManagedFRPTunnel | null
  defaultClientId?: string
  nodes: FRPNodeSummary[]
  clients: ManagedFRPClient[]
  onClose: () => void
  onSaved: (t: ManagedFRPTunnel) => void
}) {
  const [d, setD] = useState<Draft>(() => toDraft(null, '', ''))
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    const firstNode = nodes.find((n) => n.enabled)?.node_id ?? ''
    setD(toDraft(tunnel, firstNode, defaultClientId || clients[0]?.id || ''))
    setShowErrors(false)
    // Reset only when the modal opens.
  }, [isOpen, tunnel])

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((cur) => ({ ...cur, [key]: value }))
  const node = nodes.find((n) => n.node_id === d.node_id)

  function changeNode(nodeId: string) {
    const next = nodes.find((n) => n.node_id === nodeId)
    setD((cur) => ({
      ...cur,
      node_id: nodeId,
      type: typeBlockedReason(cur.type, next) ? 'tcp' : cur.type,
      subdomain: next?.subdomain_host ? cur.subdomain : '',
    }))
  }

  const portOk = (p: number) => Number.isInteger(p) && p >= 1 && p <= 65535
  const errors = {
    node: d.node_id ? '' : '选择节点',
    client: d.client_id ? '' : '选择客户端',
    name: d.name.trim() ? '' : '填写名称',
    local_port: portOk(d.local_port) ? '' : '端口 1–65535',
    remote_port: isPortType(d.type) && !portOk(d.remote_port) ? '端口 1–65535' : '',
    hosts: isVhostType(d.type) && !d.domains.trim() && !d.subdomain.trim() ? '填写域名或子域名' : '',
    secret: isSecretType(d.type) && !d.secret_key.trim() ? '填写密钥' : '',
    type: typeBlockedReason(d.type, node),
  }
  const err = (k: keyof typeof errors) => (showErrors ? errors[k] : '')

  async function submit() {
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true)
      return
    }
    const payload: Partial<ManagedFRPTunnel> = {
      node_id: d.node_id,
      client_id: d.client_id,
      name: d.name.trim(),
      type: d.type,
      local_ip: d.local_ip.trim() || '127.0.0.1',
      local_port: d.local_port,
      remote_port: isPortType(d.type) ? d.remote_port : 0,
      custom_domains: isVhostType(d.type) ? splitList(d.domains) : [],
      subdomain: isVhostType(d.type) ? d.subdomain.trim() : '',
      locations: d.type === 'http' ? splitList(d.locations) : [],
      host_header_rewrite: d.type === 'http' ? d.host_header_rewrite.trim() : '',
      http_user: d.type === 'http' || d.type === 'tcpmux' ? d.http_user.trim() : '',
      http_password: d.type === 'http' || d.type === 'tcpmux' ? d.http_password.trim() : '',
      route_by_http_user: tunnel?.route_by_http_user ?? '',
      multiplexer: tunnel?.multiplexer || 'httpconnect',
      secret_key: isSecretType(d.type) ? d.secret_key.trim() : '',
      allow_users: isSecretType(d.type) ? splitList(d.allow_users) : [],
      proxy_protocol_version: d.proxy_protocol_version,
      use_encryption: d.use_encryption,
      use_compression: d.use_compression,
      bandwidth_limit: d.bandwidth_limit.trim(),
      enabled: d.enabled,
    }
    setSaving(true)
    try {
      const saved = tunnel ? await updateFRPTunnel(tunnel.id, payload) : await createFRPTunnel(payload)
      toast.success(tunnel ? '隧道已保存' : '隧道已创建')
      onSaved(saved)
    } catch (e) {
      toast.danger(errorText(e, '保存隧道失败'))
    } finally {
      setSaving(false)
    }
  }

  const portRange = node?.allow_ports?.length ? node.allow_ports.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`)).join(', ') : ''

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !saving && onClose()}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{tunnel ? '编辑隧道' : '新建隧道'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                label="客户端"
                value={d.client_id}
                onChange={(v) => set('client_id', v)}
                options={clients.map((c) => ({ id: c.id, label: c.name, description: c.status === 'online' ? '在线' : undefined }))}
                error={err('client')}
              />
              <SelectField
                label="FRPS 节点"
                value={d.node_id}
                onChange={changeNode}
                options={nodes.map((n) => ({
                  id: n.node_id,
                  label: n.node_name,
                  description: n.enabled ? `${n.server_addr}:${n.bind_port}` : '未启用 FRPS',
                  disabled: !n.enabled,
                }))}
                error={err('node')}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextInput label="名称" value={d.name} onChange={(v) => set('name', v)} placeholder="ssh-home" mono error={err('name')} />
              <SelectField
                label="类型"
                value={d.type}
                onChange={(v) => set('type', v)}
                options={PROXY_TYPES.map((t) => {
                  const reason = typeBlockedReason(t, node)
                  return { id: t, label: TYPE_LABELS[t], description: node ? reason || undefined : undefined, disabled: Boolean(node && reason) }
                })}
                error={err('type')}
              />
            </div>

            <div className="grid grid-cols-[1fr_8rem] gap-4">
              <TextInput label="本地地址" value={d.local_ip} onChange={(v) => set('local_ip', v)} placeholder="127.0.0.1" mono />
              <NumberInput label="本地端口" value={d.local_port} onChange={(v) => set('local_port', v)} min={1} max={65535} error={err('local_port')} />
            </div>

            {isPortType(d.type) && (
              <NumberInput
                label="远程端口"
                value={d.remote_port || NaN}
                onChange={(v) => set('remote_port', v)}
                min={1}
                max={65535}
                className="w-40"
                description={portRange ? `允许 ${portRange}` : undefined}
                error={err('remote_port')}
              />
            )}

            {isVhostType(d.type) && (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextInput
                  label="自定义域名"
                  value={d.domains}
                  onChange={(v) => set('domains', v)}
                  placeholder="app.example.com"
                  mono
                  description="多个用逗号分隔"
                  error={err('hosts')}
                />
                <TextInput
                  label="子域名"
                  value={d.subdomain}
                  onChange={(v) => set('subdomain', v)}
                  placeholder="app"
                  mono
                  isDisabled={!node?.subdomain_host}
                  description={node?.subdomain_host ? `${d.subdomain.trim() || 'app'}.${node.subdomain_host}` : '节点未配置子域名'}
                />
              </div>
            )}

            {isSecretType(d.type) && (
              <TextInput label="密钥" value={d.secret_key} onChange={(v) => set('secret_key', v)} type="password" mono error={err('secret')} />
            )}

            <SwitchField label="启用" isSelected={d.enabled} onChange={(v) => set('enabled', v)} />

            <Advanced>
              {d.type === 'http' && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextInput label="路径" value={d.locations} onChange={(v) => set('locations', v)} placeholder="/api, /static" mono />
                  <TextInput label="改写 Host" value={d.host_header_rewrite} onChange={(v) => set('host_header_rewrite', v)} mono />
                </div>
              )}
              {(d.type === 'http' || d.type === 'tcpmux') && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextInput label="访问用户名" value={d.http_user} onChange={(v) => set('http_user', v)} />
                  <TextInput label="访问密码" value={d.http_password} onChange={(v) => set('http_password', v)} type="password" />
                </div>
              )}
              {isSecretType(d.type) && (
                <TextInput label="允许的访问者" value={d.allow_users} onChange={(v) => set('allow_users', v)} placeholder="*" mono />
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <TextInput label="带宽限制" value={d.bandwidth_limit} onChange={(v) => set('bandwidth_limit', v)} placeholder="10MB" mono />
                <ChoiceField
                  label="Proxy Protocol"
                  value={d.proxy_protocol_version || 'off'}
                  onChange={(v) => set('proxy_protocol_version', v === 'off' ? '' : v)}
                  options={[
                    { id: 'off', label: '关闭' },
                    { id: 'v1', label: 'v1' },
                    { id: 'v2', label: 'v2' },
                  ]}
                />
              </div>
              <div className="flex flex-wrap gap-6">
                <SwitchField label="加密" isSelected={d.use_encryption} onChange={(v) => set('use_encryption', v)} />
                <SwitchField label="压缩" isSelected={d.use_compression} onChange={(v) => set('use_compression', v)} />
              </div>
            </Advanced>
          </Modal.Body>
          <Modal.Footer>
            <ModalActions onCancel={onClose} submitLabel={tunnel ? '保存' : '创建隧道'} pending={saving} onSubmit={() => void submit()} />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
