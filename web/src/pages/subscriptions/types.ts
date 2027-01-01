import type {
  ExternalSource,
  NodeInboundOption,
  Subscription,
  SubscriptionNodeInbound,
  createExternalSource,
  createSubscription,
} from '../../api/client'

export type LocalMode = 'all' | 'custom' | 'none'
export type NumericDraft = number | string
export type TrafficUnit = 'MB' | 'GB' | 'TB'

const NODE_INBOUND_SEP = '::'

export function nodeInboundKey(nodeId: string, inboundId: string): string {
  return `${nodeId}${NODE_INBOUND_SEP}${inboundId}`
}

export function parseNodeInboundKeys(keys: Set<string>): SubscriptionNodeInbound[] {
  const out: SubscriptionNodeInbound[] = []
  for (const key of keys) {
    const idx = key.indexOf(NODE_INBOUND_SEP)
    if (idx <= 0) continue
    const node_id = key.slice(0, idx)
    const inbound_id = key.slice(idx + NODE_INBOUND_SEP.length)
    if (node_id && inbound_id) out.push({ node_id, inbound_id })
  }
  return out
}

export function nodeInboundKeysSignature(keys: Set<string>): string {
  return Array.from(keys).sort().join('\n')
}

export type SubscriptionEditorState = {
  open: boolean
  id: string | null
  name: string
  enabled: boolean
  localMode: LocalMode
  nodeInboundKeys: Set<string>
  includeAllChains: boolean
  chainIds: Set<string>
  sourceIds: Set<string>
  userId: string
  /**
   * Legacy inbound-only selection ("this inbound on every node, including
   * nodes attached later"). Kept as-is on save unless the user changes the
   * machine+protocol selection, which converts it to explicit node_inbounds.
   */
  legacyInboundIds: string[]
  legacyKeysSnapshot: string
}

export type SourceEditorState = {
  open: boolean
  id: string | null
  name: string
  url: string
  websiteUrl: string
  interval: NumericDraft
  headers: string
  enabled: boolean
  expireManual: boolean
  expireDate: string
  trafficManual: boolean
  trafficTotalValue: string
  trafficUsedValue: string
  trafficUnit: TrafficUnit
}

export function emptySubEditor(): SubscriptionEditorState {
  return {
    open: false,
    id: null,
    name: '',
    enabled: true,
    localMode: 'none',
    nodeInboundKeys: new Set(),
    includeAllChains: true,
    chainIds: new Set(),
    sourceIds: new Set(),
    userId: '',
    legacyInboundIds: [],
    legacyKeysSnapshot: '',
  }
}

export const EMPTY_SOURCE_EDITOR: SourceEditorState = {
  open: false,
  id: null,
  name: '',
  url: '',
  websiteUrl: '',
  interval: 86400,
  headers: '',
  enabled: true,
  expireManual: false,
  expireDate: '',
  trafficManual: false,
  trafficTotalValue: '',
  trafficUsedValue: '',
  trafficUnit: 'GB',
}

export function toggleSet<T>(set: Set<T>, item: T): Set<T> {
  const next = new Set(set)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  return next
}

export function formatInterval(seconds: number): string {
  if (!seconds || seconds <= 0) return '手动'
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400} 天`
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} 小时`
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} 分钟`
  return `${seconds} 秒`
}

export function unixToDateInput(unix: number): string {
  if (!unix || unix <= 0) return ''
  const d = new Date(unix * 1000)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function dateInputToUnix(dateStr: string): number {
  const parts = dateStr.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return 0
  const d = new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59)
  const sec = Math.floor(d.getTime() / 1000)
  return Number.isFinite(sec) && sec > 0 ? sec : 0
}

export function trafficUnitMultiplier(unit: TrafficUnit): number {
  if (unit === 'TB') return 1024 * 1024 * 1024 * 1024
  if (unit === 'MB') return 1024 * 1024
  return 1024 * 1024 * 1024
}

export function bytesToTrafficDraft(totalBytes: number, usedBytes: number): {
  unit: TrafficUnit
  totalStr: string
  usedStr: string
} {
  const ref = Math.max(totalBytes || 0, usedBytes || 0)
  if (ref <= 0) return { unit: 'GB', totalStr: '', usedStr: '' }
  const tb = 1024 * 1024 * 1024 * 1024
  const gb = 1024 * 1024 * 1024
  const unit: TrafficUnit = ref >= tb ? 'TB' : ref >= gb ? 'GB' : 'MB'
  const mult = trafficUnitMultiplier(unit)
  const fmt = (v: number) => (v > 0 ? String(Number((v / mult).toFixed(2))) : '')
  return { unit, totalStr: fmt(totalBytes || 0), usedStr: fmt(usedBytes || 0) }
}

export function formatHeadersObject(headers: Record<string, string> | undefined): string {
  if (!headers) return ''
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')
}

export function parseHeadersText(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const idx = line.indexOf(':')
    if (idx <= 0) throw new Error(`请求头格式错误 (缺少冒号)：${line}`)
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (!key) throw new Error(`请求头 Key 不能为空：${line}`)
    out[key] = val
  }
  return out
}


/* ---------- Subscription editor <-> API ---------- */

export type SubscriptionBody = Parameters<typeof createSubscription>[0]

/** Load a subscription into the editor, expanding legacy inbound_ids onto every node that has them. */
export function subEditorFromSubscription(
  subscription: Subscription,
  options: NodeInboundOption[],
): SubscriptionEditorState {
  const includeStandalone = subscription.include_standalone ?? true
  const nodeInbounds = subscription.node_inbounds ?? []
  const legacyInboundIds = subscription.inbound_ids ?? []
  const includeAll =
    subscription.include_all_inbounds ?? (nodeInbounds.length === 0 && legacyInboundIds.length === 0)
  const keys = new Set<string>()
  if (nodeInbounds.length > 0) {
    for (const pair of nodeInbounds) keys.add(nodeInboundKey(pair.node_id, pair.inbound_id))
  } else if (legacyInboundIds.length > 0) {
    const legacySet = new Set(legacyInboundIds)
    for (const opt of options) {
      if (legacySet.has(opt.inbound_id)) keys.add(nodeInboundKey(opt.node_id, opt.inbound_id))
    }
  }
  return {
    open: true,
    id: subscription.id,
    name: subscription.name,
    enabled: subscription.enabled,
    localMode: !includeStandalone ? 'none' : includeAll ? 'all' : 'custom',
    nodeInboundKeys: keys,
    includeAllChains: subscription.include_all_chains ?? false,
    chainIds: new Set(subscription.chain_ids ?? []),
    sourceIds: new Set(subscription.external_source_ids ?? []),
    userId: subscription.user_id ?? '',
    legacyInboundIds: nodeInbounds.length === 0 ? legacyInboundIds : [],
    legacyKeysSnapshot: nodeInbounds.length === 0 ? nodeInboundKeysSignature(keys) : '',
  }
}

/** True while a legacy inbound-only selection is untouched and must be saved as-is. */
export function keepsLegacySelection(editor: SubscriptionEditorState): boolean {
  return (
    editor.localMode === 'custom' &&
    editor.legacyInboundIds.length > 0 &&
    nodeInboundKeysSignature(editor.nodeInboundKeys) === editor.legacyKeysSnapshot
  )
}

/** Validate the editor and build the create/update body. Throws a user-facing message. */
export function buildSubscriptionBody(editor: SubscriptionEditorState): SubscriptionBody {
  const name = editor.name.trim()
  if (!name) throw new Error('请填写订阅名称')
  if (
    editor.localMode === 'none' &&
    !editor.includeAllChains &&
    editor.chainIds.size === 0 &&
    editor.sourceIds.size === 0
  ) {
    throw new Error('订阅是空的：至少选择本地节点、代理链或外部源之一')
  }
  const keepLegacy = keepsLegacySelection(editor)
  if (editor.localMode === 'custom' && !keepLegacy && editor.nodeInboundKeys.size === 0) {
    throw new Error('至少勾选一个入站；只用外部源时选择「不包含」')
  }
  const selection = keepLegacy
    ? { inbound_ids: editor.legacyInboundIds }
    : {
        inbound_ids: [],
        node_inbounds: editor.localMode === 'custom' ? parseNodeInboundKeys(editor.nodeInboundKeys) : [],
      }
  return {
    name,
    enabled: editor.enabled,
    include_all_inbounds: editor.localMode === 'all',
    ...selection,
    include_standalone: editor.localMode !== 'none',
    include_all_chains: editor.includeAllChains,
    chain_ids: editor.includeAllChains ? [] : Array.from(editor.chainIds),
    external_source_ids: Array.from(editor.sourceIds),
    user_id: editor.userId,
  }
}

/* ---------- External source editor <-> API ---------- */

export type SourceBody = Parameters<typeof createExternalSource>[0]

export function sourceEditorFromSource(source: ExternalSource): SourceEditorState {
  const { unit, totalStr, usedStr } = bytesToTrafficDraft(source.traffic_total_bytes, source.traffic_used_bytes)
  return {
    open: true,
    id: source.id,
    name: source.name,
    url: source.url,
    websiteUrl: source.website_url || '',
    interval: source.refresh_interval_sec,
    headers: formatHeadersObject(source.headers),
    enabled: source.enabled,
    expireManual: source.expire_manual,
    expireDate: unixToDateInput(source.expire_at_unix),
    trafficManual: source.traffic_manual,
    trafficTotalValue: totalStr,
    trafficUsedValue: usedStr,
    trafficUnit: unit,
  }
}

/** Validate the source editor and build the create/update body. Throws a user-facing message. */
export function buildSourceBody(editor: SourceEditorState): SourceBody {
  const name = editor.name.trim()
  const url = editor.url.trim()
  const websiteUrl = editor.websiteUrl.trim()
  if (!name || !url) throw new Error('请填写名称和订阅 URL')
  if (websiteUrl && !/^https?:\/\//i.test(websiteUrl)) throw new Error('官网地址必须以 http:// 或 https:// 开头')
  const interval = Number(editor.interval)
  if (!Number.isFinite(interval) || interval < 0) throw new Error('刷新间隔必须是不小于 0 的秒数')
  const headers = parseHeadersText(editor.headers)

  let expireAtUnix = 0
  if (editor.expireManual) {
    if (!editor.expireDate) throw new Error('选择到期日期，或把到期改回自动')
    expireAtUnix = dateInputToUnix(editor.expireDate)
    if (expireAtUnix <= 0) throw new Error('到期日期格式不正确')
  }

  let trafficTotalBytes = 0
  let trafficUsedBytes = 0
  if (editor.trafficManual) {
    const total = editor.trafficTotalValue.trim() === '' ? 0 : Number(editor.trafficTotalValue)
    const used = editor.trafficUsedValue.trim() === '' ? 0 : Number(editor.trafficUsedValue)
    if (!Number.isFinite(total) || total < 0 || !Number.isFinite(used) || used < 0) {
      throw new Error('套餐流量必须是不小于 0 的数字')
    }
    if (total === 0 && used === 0) throw new Error('填写套餐总量，或把流量改回自动')
    const mult = trafficUnitMultiplier(editor.trafficUnit)
    trafficTotalBytes = Math.round(total * mult)
    trafficUsedBytes = Math.round(used * mult)
  }

  return {
    name,
    url,
    website_url: websiteUrl,
    refresh_interval_sec: Math.floor(interval),
    headers,
    enabled: editor.enabled,
    expire_manual: editor.expireManual,
    expire_at_unix: editor.expireManual ? expireAtUnix : 0,
    traffic_manual: editor.trafficManual,
    traffic_total_bytes: editor.trafficManual ? trafficTotalBytes : 0,
    traffic_used_bytes: editor.trafficManual ? trafficUsedBytes : 0,
  }
}

/* ---------- Public links ---------- */

export function fullSubscriptionUrl(path: string | undefined, publicBase: string): string {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  const base = publicBase || window.location.origin
  return `${base}${path.startsWith('/') ? '' : '/'}${path}`
}

function withFlag(url: string, flag: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}flag=${flag}`
}

export function clashImportUrl(url: string): string {
  return `clash://install-config?url=${encodeURIComponent(withFlag(url, 'clash'))}`
}

export function singboxImportUrl(url: string): string {
  return `sing-box://import-remote?url=${encodeURIComponent(withFlag(url, 'singbox'))}`
}
