import type { StatusTone } from '../components/common'

/** Node connectivity status → HeroUI color. */
export function nodeTone(status?: string): StatusTone {
  if (status === 'online' || status === 'running') return 'success'
  if (status === 'unreachable' || status === 'unauthorized') return 'danger'
  if (status === 'pending') return 'warning'
  return 'default'
}

/** Async task status → HeroUI color. */
export function taskTone(status?: string): StatusTone {
  if (status === 'succeeded' || status === 'success' || status === 'done') return 'success'
  if (status === 'failed' || status === 'error') return 'danger'
  if (status === 'partial') return 'warning'
  if (status === 'running' || status === 'pending' || status === 'queued') return 'warning'
  return 'default'
}
