import type { Field, InboundConfig, Template } from '../../api/client'

/*
 * Template-driven inbound params: labels, option names, defaults, validation
 * and request shaping. Templates come from GET /templates (panel/internal/templates).
 */

const FIELD_LABELS: Record<string, string> = {
  listen: '监听地址',
  port: '端口',
  method: '加密方式',
  network: '网络',
  flow: 'Flow',
  tls_mode: 'TLS',
  server_name: 'SNI',
  handshake_server: 'Reality 握手服务器',
  handshake_server_port: '握手端口',
  up_mbps: '上行 Mbps',
  down_mbps: '下行 Mbps',
  congestion_control: '拥塞控制',
  alter_id: 'Alter ID',
  auth_mode: '认证',
}

const OPTION_LABELS: Record<string, Record<string, string>> = {
  network: { '': 'TCP + UDP', tcp: 'TCP', udp: 'UDP' },
  tls_mode: { none: '无', tls: 'TLS', reality: 'Reality' },
  auth_mode: { password: '用户名密码', none: '无认证' },
}

/** Fields folded under "高级". */
export const ADVANCED_FIELDS = new Set(['listen', 'alter_id', 'up_mbps', 'down_mbps', 'handshake_server_port'])

/** Auto-generated credentials worth showing; PEM material is never shown. */
export const SECRET_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'username', label: '用户名' },
  { key: 'password', label: '密码' },
  { key: 'uuid', label: 'UUID' },
  { key: 'private_key', label: 'Reality 私钥' },
  { key: 'public_key', label: 'Reality 公钥' },
  { key: 'short_id', label: 'Short ID' },
]

export function fieldLabel(field: Field): string {
  return FIELD_LABELS[field.name] ?? field.label
}

export function optionLabel(field: Field, option: string): string {
  return OPTION_LABELS[field.name]?.[option] ?? (option === '' ? '默认' : option)
}

export function isPortField(field: Field): boolean {
  return field.name === 'port' || field.name.endsWith('_port')
}

/** Hide fields that do nothing under the current TLS mode. */
export function isFieldVisible(field: Field, params: Record<string, unknown>, fields: Field[]): boolean {
  if (!fields.some((f) => f.name === 'tls_mode')) return true
  const mode = String(params.tls_mode ?? '')
  if (field.name === 'handshake_server' || field.name === 'handshake_server_port') return mode === 'reality'
  if (field.name === 'server_name') return mode !== 'none'
  if (field.name === 'flow') return mode !== 'none'
  return true
}

export function defaultsFromFields(fields: Field[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    if (f.default !== undefined) out[f.name] = f.default
    else out[f.name] = f.type === 'bool' ? false : ''
  }
  return out
}

/** Template-visible values of an existing inbound, defaults for missing ones. */
export function valuesFromInbound(fields: Field[], source: Record<string, unknown> | null | undefined) {
  const out = defaultsFromFields(fields)
  if (!source) return out
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(source, f.name)) out[f.name] = source[f.name]
  }
  return out
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v)) || (typeof v === 'string' && v.trim() === '')
}

export function validateParams(fields: Field[], params: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const f of fields) {
    if (!isFieldVisible(f, params, fields)) continue
    const v = params[f.name]
    const label = fieldLabel(f)
    if (isEmpty(v)) {
      if (f.required) errors[f.name] = `请填写${label}`
      continue
    }
    if (f.type === 'int') {
      const n = Number(v)
      if (!Number.isInteger(n)) errors[f.name] = `${label}必须是整数`
      else if (isPortField(f) && (n < 1 || n > 65535)) errors[f.name] = `${label}须在 1–65535 之间`
      else if (!isPortField(f) && n < 0) errors[f.name] = `${label}不能小于 0`
    } else if (f.type === 'select' && f.options && !f.options.includes(String(v))) {
      errors[f.name] = `请选择有效的${label}`
    }
  }
  return errors
}

/**
 * Params body. On create empty values are omitted so the server fills
 * defaults and secrets; on update empty values are sent to clear them
 * (the server merges over existing params, keeping secrets).
 */
export function requestParams(fields: Field[], params: Record<string, unknown>, includeEmpty: boolean) {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const raw = params[f.name]
    const v = typeof raw === 'string' ? raw.trim() : raw
    if (isEmpty(v)) {
      if (includeEmpty) out[f.name] = ''
      continue
    }
    out[f.name] = f.type === 'int' ? Number(v) : v
  }
  return out
}

export function randomPort(): number {
  return Math.floor(Math.random() * (65535 - 10000 + 1)) + 10000
}

export function inboundPort(inbound: InboundConfig): string {
  const port = inbound.params?.port
  return port === undefined || port === null || port === '' ? '—' : String(port)
}

const SUMMARY_KEYS = ['tls_mode', 'method', 'auth_mode', 'congestion_control', 'network', 'flow']

/** Short non-secret option tags for the list ("reality", "aes-256-gcm"). */
export function paramTags(inbound: InboundConfig, template?: Template): string[] {
  const tags: string[] = []
  for (const key of SUMMARY_KEYS) {
    const v = inbound.params?.[key]
    if (v === undefined || v === null || v === '') continue
    const field = template?.fields.find((f) => f.name === key)
    if (key === 'tls_mode' && v === 'none') continue
    tags.push(field ? optionLabel(field, String(v)) : String(v))
  }
  return tags
}

export function secretEntries(params: Record<string, unknown> | null | undefined) {
  if (!params) return []
  return SECRET_FIELDS.filter(({ key }) => typeof params[key] === 'string' && params[key] !== '').map(({ key, label }) => ({
    key,
    label,
    value: String(params[key]),
  }))
}
