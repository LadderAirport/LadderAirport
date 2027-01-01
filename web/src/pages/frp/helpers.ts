import type { StatusTone } from '@/components/common'
import type { FRPNodeSummary, FRPObservedProxy, ManagedFRPClient, ManagedFRPTunnel } from '@/api/client'

export const PROXY_TYPES = ['tcp', 'udp', 'http', 'https', 'tcpmux', 'stcp', 'xtcp', 'sudp'] as const
export type ProxyType = (typeof PROXY_TYPES)[number]

export const isPortType = (t: string) => t === 'tcp' || t === 'udp'
export const isVhostType = (t: string) => t === 'http' || t === 'https' || t === 'tcpmux'
export const isSecretType = (t: string) => t === 'stcp' || t === 'xtcp' || t === 'sudp'

/** Why a proxy type cannot be used on a node, '' when it can. */
export function typeBlockedReason(type: string, node?: FRPNodeSummary): string {
  if (!node || !node.enabled) return '节点未启用 FRPS'
  if (type === 'http' && !(node.vhost_http_port > 0)) return '节点未开 HTTP 端口'
  if (type === 'https' && !(node.vhost_https_port > 0)) return '节点未开 HTTPS 端口'
  if (type === 'tcpmux' && !(node.tcpmux_httpconnect_port > 0)) return '节点未开 TCPMux 端口'
  return ''
}

/** Why a saved tunnel is not delivered to its client, '' when it is. */
export function tunnelBlockedReason(t: ManagedFRPTunnel, node?: FRPNodeSummary): string {
  const reason = typeBlockedReason(t.type, node)
  if (reason) return reason
  if (isVhostType(t.type) && t.subdomain && !node?.subdomain_host) return '节点未配置子域名'
  return ''
}

export function clientStatus(c: ManagedFRPClient): { text: string; tone: StatusTone } {
  if (!c.enabled) return { text: '已停用', tone: 'default' }
  if (c.status === 'online') return { text: '在线', tone: 'success' }
  if (c.status === 'offline' || c.last_seen_unix > 0) return { text: '离线', tone: 'danger' }
  return { text: '未接入', tone: 'warning' }
}

/** Applied config differs from what the Panel expects the client to run. */
export function configDrift(c: ManagedFRPClient): boolean {
  return c.status === 'online' && Boolean(c.expected_config_hash) && c.expected_config_hash !== c.applied_config_hash
}

export function connTone(state: string): StatusTone {
  const s = state.toLowerCase()
  if (s === 'running' || s === 'connected' || s === 'online' || s === 'ok') return 'success'
  if (s === 'error' || s === 'failed' || s === 'closed' || s === 'disconnected') return 'danger'
  return 'warning'
}

export function remoteLabel(t: Pick<ManagedFRPTunnel, 'type' | 'remote_port' | 'custom_domains' | 'subdomain'>, node?: FRPNodeSummary): string {
  if (isPortType(t.type)) return `${node?.server_addr || ''}:${t.remote_port}`
  if (isVhostType(t.type)) {
    const hosts = [...(t.custom_domains ?? [])]
    if (t.subdomain) hosts.push(node?.subdomain_host ? `${t.subdomain}.${node.subdomain_host}` : t.subdomain)
    return hosts.join(', ') || '—'
  }
  return '点对点'
}

export function observedRemote(p: FRPObservedProxy): string {
  if (p.remote_port) return `:${p.remote_port}`
  if (p.custom_domains?.length) return p.custom_domains.join(', ')
  return p.subdomain || '—'
}

export function splitList(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function shortHash(h?: string): string {
  return h ? h.slice(0, 8) : '—'
}
