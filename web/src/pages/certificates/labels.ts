import type { StatusTone } from '@/components/common'
import type { ManagedDomain } from '@/api/client'

export const DAY = 86400

type Label = { text: string; tone: StatusTone }

const DOMAIN_STATES: Record<string, Label> = {
  ready: { text: '就绪', tone: 'success' },
  pending: { text: '同步中', tone: 'warning' },
  retry_wait: { text: '等待重试', tone: 'danger' },
  paused: { text: '已暂停', tone: 'default' },
  disabled: { text: '已停用', tone: 'default' },
  deleting: { text: '删除中', tone: 'warning' },
}

const CERT_STATES: Record<string, Label> = {
  active: { text: '有效', tone: 'success' },
  pending: { text: '等待签发', tone: 'warning' },
  authorizing: { text: '验证中', tone: 'warning' },
  installing: { text: '安装中', tone: 'warning' },
  deploying: { text: '部署中', tone: 'warning' },
  retry_wait: { text: '等待重试', tone: 'danger' },
  failed: { text: '失败', tone: 'danger' },
}

const ACME_STATES: Record<string, Label> = {
  active: { text: '已注册', tone: 'success' },
  pending: { text: '未注册', tone: 'warning' },
  error: { text: '注册失败', tone: 'danger' },
}

const JOB_STATES: Record<string, Label> = {
  pending: { text: '排队中', tone: 'warning' },
  running: { text: '执行中', tone: 'warning' },
  success: { text: '成功', tone: 'success' },
  failed: { text: '失败', tone: 'danger' },
  retry_wait: { text: '等待重试', tone: 'danger' },
  cancelled: { text: '已取消', tone: 'default' },
}

const PKI_STATES: Record<string, Label> = {
  active: { text: '有效', tone: 'success' },
  replaced: { text: '已替换', tone: 'default' },
  revoked: { text: '已吊销', tone: 'danger' },
  expired: { text: '已过期', tone: 'default' },
}

function pick(map: Record<string, Label>, state: string): Label {
  return map[state] ?? { text: state || '未知', tone: 'default' }
}

export const domainState = (s: string) => pick(DOMAIN_STATES, s)
export const certState = (s: string) => pick(CERT_STATES, s)
export const acmeState = (s: string) => pick(ACME_STATES, s)
export const jobState = (s: string) => pick(JOB_STATES, s)
export const pkiState = (s: string) => pick(PKI_STATES, s)

export const JOB_TYPES: Record<string, string> = {
  'dns.reconcile': '解析同步',
  'dns.cleanup': '记录清理',
  'certificate.issue': '证书签发',
}

export const RECORD_MODES: Record<ManagedDomain['record_mode'], string> = {
  a: 'A',
  aaaa: 'AAAA',
  dual: 'A + AAAA',
  cname: 'CNAME',
}

export const ADDRESS_SOURCES: Record<ManagedDomain['address_source'], string> = {
  manual: '手动',
  node_address: '节点地址',
  agent_public: 'Agent 探测',
}

/** Days until expiry → tone. Warns inside 14 days. */
export function expiryTone(notAfter: number, now: number): StatusTone {
  if (!notAfter) return 'default'
  const left = notAfter - now
  if (left < 0) return 'danger'
  if (left < 14 * DAY) return 'warning'
  return 'success'
}

export function expiryText(notAfter: number, now: number): string {
  if (!notAfter) return '未签发'
  const left = notAfter - now
  if (left < 0) return `已过期 ${Math.ceil(-left / DAY)} 天`
  if (left < DAY) return '今天到期'
  return `${Math.floor(left / DAY)} 天`
}

export function fullTime(unix?: number): string | undefined {
  return unix ? new Date(unix * 1000).toLocaleString() : undefined
}

export function shortSerial(serial: string): string {
  return serial.length > 16 ? `${serial.slice(0, 8)}…${serial.slice(-6)}` : serial
}

/** Whether deleting must ask about the Panel-created A/AAAA records. */
export function hasPanelRecords(domain: ManagedDomain): boolean {
  return domain.state !== 'deleting' && Boolean(domain.created_a_by_panel || domain.created_aaaa_by_panel)
}
