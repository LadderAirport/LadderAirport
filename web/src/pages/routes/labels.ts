import type { RoutePlanAction, RoutePlanMatchType } from '../../api/client'

export const MATCH_TYPES: Array<{ id: RoutePlanMatchType; label: string; placeholder: string }> = [
  { id: 'domain_suffix', label: '域名后缀', placeholder: 'example.com' },
  { id: 'domain', label: '完整域名', placeholder: 'www.example.com' },
  { id: 'domain_keyword', label: '域名关键字', placeholder: 'google' },
  { id: 'ip_cidr', label: 'IP 段', placeholder: '203.0.113.0/24' },
  { id: 'process_name', label: '进程名', placeholder: 'telegram.exe' },
]

export const ACTIONS: Array<{ id: RoutePlanAction; label: string; color: 'accent' | 'success' | 'danger' }> = [
  { id: 'proxy', label: '代理', color: 'accent' },
  { id: 'direct', label: '直连', color: 'success' },
  { id: 'block', label: '拦截', color: 'danger' },
]

export function matchLabel(type: string): string {
  return MATCH_TYPES.find((m) => m.id === type)?.label ?? type
}

export function matchPlaceholder(type: string): string {
  return MATCH_TYPES.find((m) => m.id === type)?.placeholder ?? ''
}

export function actionMeta(action: string) {
  return ACTIONS.find((a) => a.id === action) ?? { id: action, label: action, color: 'accent' as const }
}
