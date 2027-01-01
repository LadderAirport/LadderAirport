import type { NodeInboundOption } from '../../api/client'
import { nodeTone } from '../../lib/status'

/** Select key for a (node, inbound) binding. */
export function bindingKey(nodeId: string, inboundId: string): string {
  return `${nodeId}::${inboundId}`
}

export type BindingIndex = {
  byKey: Map<string, NodeInboundOption>
  /** Bindings grouped by node, in API order. */
  groups: Array<{ nodeId: string; nodeName: string; nodeStatus: string; items: NodeInboundOption[] }>
}

export function indexBindings(options: NodeInboundOption[]): BindingIndex {
  const byKey = new Map<string, NodeInboundOption>()
  const groups: BindingIndex['groups'] = []
  const groupById = new Map<string, BindingIndex['groups'][number]>()
  for (const o of options) {
    byKey.set(bindingKey(o.node_id, o.inbound_id), o)
    let g = groupById.get(o.node_id)
    if (!g) {
      g = { nodeId: o.node_id, nodeName: o.node_name, nodeStatus: o.node_status, items: [] }
      groupById.set(o.node_id, g)
      groups.push(g)
    }
    g.items.push(o)
  }
  return { byKey, groups }
}

/** Text color class for a node status dot. */
export function toneText(status?: string): string {
  const tone = nodeTone(status)
  return tone === 'success' ? 'text-success' : tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : 'text-muted'
}
