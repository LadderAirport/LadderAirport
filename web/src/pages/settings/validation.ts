import type { Settings } from '../../api/client'

export type SettingsDraft = {
  token: string
  timeoutSec: number
  concurrency: number
  listenAddr: string
  publicBase: string
  trustedProxies: string
  relayDownloads: boolean
  newPassword: string
  confirmPassword: string
}

export type SettingsErrors = Partial<Record<keyof SettingsDraft, string>>

export function draftFromSettings(settings: Settings): SettingsDraft {
  return {
    token: settings.default_agent_token || '',
    timeoutSec: settings.grpc_timeout_sec,
    concurrency: settings.max_concurrency,
    listenAddr: settings.listen_addr || '',
    publicBase: settings.public_base_url || '',
    trustedProxies: (settings.trusted_proxy_cidrs || '').split(',').map((s) => s.trim()).filter(Boolean).join('\n'),
    relayDownloads: settings.agent_download_source !== 'github',
    newPassword: '',
    confirmPassword: '',
  }
}

export function sameDraft(a: SettingsDraft, b: SettingsDraft): boolean {
  return (Object.keys(a) as (keyof SettingsDraft)[]).every((key) => String(a[key]) === String(b[key]))
}

function integerError(value: number, min: number, max: number, label: string): string {
  if (!Number.isFinite(value)) return `请填写${label}`
  if (!Number.isInteger(value)) return `${label}必须是整数`
  if (value < min || value > max) return `${label}范围是 ${min}–${max}`
  return ''
}

function publicBaseError(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '只支持 http:// 或 https://'
    if (url.username || url.password) return '地址里不能带用户名或密码'
    if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return '只填根地址，不带路径和参数'
  } catch {
    return '请输入完整地址，例如 https://panel.example.com'
  }
  return ''
}

const CIDR_RE = /^(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]+)(?:\/\d{1,3})?$/

/** One CIDR or IP per line (commas also accepted). */
export function splitCIDRs(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function cidrListError(value: string): string {
  const bad = splitCIDRs(value).find((part) => !CIDR_RE.test(part))
  return bad ? `无效的网段：${bad}` : ''
}

export function validateSettings(d: SettingsDraft): SettingsErrors {
  const errors: SettingsErrors = {
    timeoutSec: integerError(d.timeoutSec, 1, 600, 'gRPC 超时'),
    concurrency: integerError(d.concurrency, 1, 256, '最大并发'),
    publicBase: publicBaseError(d.publicBase),
    trustedProxies: cidrListError(d.trustedProxies),
  }
  if (d.newPassword) {
    if (Array.from(d.newPassword).length < 8) errors.newPassword = '至少 8 个字符'
    else if (new TextEncoder().encode(d.newPassword).length > 72) errors.newPassword = '不能超过 72 字节'
    if (!d.confirmPassword) errors.confirmPassword = '请再输入一次新密码'
    else if (d.confirmPassword !== d.newPassword) errors.confirmPassword = '两次输入不一致'
  } else if (d.confirmPassword) {
    errors.newPassword = '请先填写新密码'
  }
  for (const key of Object.keys(errors) as (keyof SettingsErrors)[]) if (!errors[key]) delete errors[key]
  return errors
}

export function normalizePublicBase(value: string): string {
  const trimmed = value.trim()
  return trimmed ? new URL(trimmed).origin : ''
}

/** 32 random bytes as hex. */
export function randomToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
