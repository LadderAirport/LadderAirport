import { useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Chip,
  Input,
  Label,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react'
import { ArrowRotateLeft, ChevronDown, ChevronUp, Plus, TrashBin } from '@gravity-ui/icons'
import { DEFAULT_NODE_DNS, updateNode, type Node, type NodeDNS, type NodeDNSServer } from '../../../api/client'
import { IconAction, errorText } from '../../../components/common'
import { SaveBar, Section, useDraft, useReportDirty, type DirtyReporter } from './shared'

const STRATEGIES = [
  { id: 'prefer_ipv4', label: '优先 IPv4' },
  { id: 'prefer_ipv6', label: '优先 IPv6' },
  { id: 'ipv4_only', label: '仅 IPv4' },
  { id: 'ipv6_only', label: '仅 IPv6' },
]

function singboxDNSGate(version?: string): 'ready' | 'old' | 'unknown' {
  const m = (version || '').match(/(\d+)\.(\d+)/)
  if (!m) return 'unknown'
  const major = Number(m[1])
  const minor = Number(m[2])
  return major > 1 || (major === 1 && minor >= 12) ? 'ready' : 'old'
}

function cloneDNS(dns?: NodeDNS): NodeDNS {
  const src = dns && dns.servers?.length ? dns : DEFAULT_NODE_DNS
  return {
    ...DEFAULT_NODE_DNS,
    ...src,
    client_subnet: src.client_subnet || '',
    servers: src.servers.map((s) => ({ name: s.name, url: s.url, ...(s.server_name ? { server_name: s.server_name } : {}) })),
  }
}

function blankServer(existing: NodeDNSServer[]): NodeDNSServer {
  const names = new Set(existing.map((s) => s.name))
  let n = existing.length + 1
  let name = `dns-${n}`
  while (names.has(name) || name === 'dns-system') name = `dns-${++n}`
  return { name, url: '' }
}

export function DNSTab({ node, onSaved, onDirty }: { node: Node; onSaved: (node: Node) => void; onDirty: DirtyReporter }) {
  const base = useMemo(() => cloneDNS(node.dns), [node.dns])
  const { draft: dns, setDraft: setDNS, dirty, reset } = useDraft(base)
  useReportDirty(dirty, onDirty)
  const [saving, setSaving] = useState(false)
  const gate = singboxDNSGate(node.singbox_version)
  const android = (node.client_type || '').toLowerCase() === 'android'

  const patch = (p: Partial<NodeDNS>) => setDNS((cur) => ({ ...cur, ...p }))
  const setServers = (servers: NodeDNSServer[]) => patch({ servers })
  const patchServer = (i: number, p: Partial<NodeDNSServer>) =>
    setServers(dns.servers.map((s, j) => (j === i ? { ...s, ...p } : s)))
  const move = (i: number, d: -1 | 1) => {
    const next = dns.servers.slice()
    const [row] = next.splice(i, 1)
    next.splice(i + d, 0, row)
    setServers(next)
  }

  async function save() {
    if (saving) return
    if (dns.servers.length === 0) {
      toast.danger('至少保留一台 DNS 服务器')
      return
    }
    setSaving(true)
    try {
      onSaved(await updateNode(node.id, { dns }))
      toast.success('DNS 已保存，下次下发生效')
    } catch (err) {
      toast.danger(errorText(err, 'DNS 保存失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {gate !== 'ready' && (
        <Alert status={gate === 'old' ? 'warning' : 'default'}>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{gate === 'old' ? 'sing-box 低于 1.12，暂不下发 DNS' : '未上报 sing-box 版本，暂不下发 DNS'}</Alert.Title>
            <Alert.Description>设置会保存，核心满足 1.12 后的下一次下发生效</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <Section title="解析">
        <div className="flex flex-col gap-2">
          <Label>地址策略</Label>
          <ToggleButtonGroup
            aria-label="地址策略"
            size="sm"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[dns.strategy || 'prefer_ipv4']}
            onSelectionChange={(keys) => {
              const k = [...keys][0]
              if (k) patch({ strategy: String(k) })
            }}
          >
            {STRATEGIES.map((s, i) => (
              <ToggleButton key={s.id} id={s.id}>
                {i > 0 && <ToggleButtonGroup.Separator />}
                {s.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </div>
        <TextField className="max-w-sm" value={dns.client_subnet || ''} onChange={(v) => patch({ client_subnet: v })}>
          <Label>ECS 子网</Label>
          <Input className="font-mono" placeholder="不发送，例 203.0.113.0/24" />
        </TextField>
        <div className="flex flex-col gap-3">
          <Switch isSelected={dns.sniff} onChange={(v) => patch({ sniff: v })}>
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
              嗅探 TLS / HTTP / QUIC 域名
            </Switch.Content>
          </Switch>
          <Switch
            isSelected={dns.sniff_override_destination}
            isDisabled={!dns.sniff}
            onChange={(v) => patch({ sniff_override_destination: v })}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
              用嗅探到的域名改写目标
            </Switch.Content>
          </Switch>
        </div>
        {android && <span className="text-xs text-muted">Android 节点的 DNS 不绑定出口网卡</span>}
      </Section>

      <Section
        title="上游服务器"
        actions={
          <>
            <Button size="sm" variant="ghost" onPress={() => setServers(DEFAULT_NODE_DNS.servers.map((s) => ({ ...s })))}>
              <ArrowRotateLeft />
              恢复默认
            </Button>
            <Button size="sm" variant="secondary" onPress={() => setServers([...dns.servers, blankServer(dns.servers)])}>
              <Plus />
              添加
            </Button>
          </>
        }
      >
        <ol className="flex flex-col gap-3">
          {dns.servers.map((s, i) => (
            <li key={i} className="grid items-end gap-3 sm:grid-cols-[2rem_minmax(7rem,11rem)_minmax(0,1fr)_auto]">
              <div className="flex h-9 items-center">
                {i === 0 ? (
                  <Chip size="sm" color="accent" variant="soft">
                    首选
                  </Chip>
                ) : (
                  <span className="text-sm tabular-nums text-muted">{i + 1}</span>
                )}
              </div>
              <TextField value={s.name} onChange={(v) => patchServer(i, { name: v })} aria-label={`第 ${i + 1} 行名称`}>
                {i === 0 && <Label>名称</Label>}
                <Input className="font-mono" />
              </TextField>
              <TextField value={s.url} onChange={(v) => patchServer(i, { url: v })} aria-label={`第 ${i + 1} 行 URL`}>
                {i === 0 && <Label>URL</Label>}
                <Input className="font-mono" spellCheck={false} placeholder="https://1.1.1.1/dns-query" />
              </TextField>
              <div className="flex items-center">
                <IconAction icon={ChevronUp} label="上移" isDisabled={i === 0} onPress={() => move(i, -1)} />
                <IconAction icon={ChevronDown} label="下移" isDisabled={i === dns.servers.length - 1} onPress={() => move(i, 1)} />
                <IconAction
                  icon={TrashBin}
                  label="删除"
                  isDisabled={dns.servers.length <= 1}
                  onPress={() => setServers(dns.servers.filter((_, j) => j !== i))}
                />
              </div>
            </li>
          ))}
        </ol>
        <span className="text-xs text-muted">
          按顺序故障转移。支持 udp:// tcp:// tls:// https:// quic:// h3://，只写 IP 时按 UDP
        </span>
      </Section>

      <SaveBar>
        {dirty && (
          <Button variant="tertiary" isDisabled={saving} onPress={reset}>
            撤销
          </Button>
        )}
        <Button isDisabled={!dirty} isPending={saving} onPress={() => void save()}>
          保存
        </Button>
      </SaveBar>
    </div>
  )
}
