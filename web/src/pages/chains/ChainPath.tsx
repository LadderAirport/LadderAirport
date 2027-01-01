import { Fragment } from 'react'
import { Card, Chip, Tooltip } from '@heroui/react'
import { ArrowRight, Globe, Person, ShieldExclamation, TriangleExclamation } from '@gravity-ui/icons'
import type { ProxyChainHop } from '../../api/client'
import { bindingKey, toneText, type BindingIndex } from './bindings'

/** A chain drawn as client → hop → hop → internet. */
export function ChainPath({ hops, bindings }: { hops: ProxyChainHop[]; bindings: BindingIndex }) {
  const ordered = [...hops].sort((a, b) => a.position - b.position)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Tooltip>
        <Tooltip.Trigger aria-label="客户端">
          <Person className="size-4 text-muted" />
        </Tooltip.Trigger>
        <Tooltip.Content>客户端</Tooltip.Content>
      </Tooltip>
      {ordered.map((hop, i) => (
        <Fragment key={`${hop.node_id}-${i}`}>
          <ArrowRight className="size-3.5 shrink-0 text-muted" aria-hidden />
          <HopCard hop={hop} index={i} bindings={bindings} />
        </Fragment>
      ))}
      <ArrowRight className="size-3.5 shrink-0 text-muted" aria-hidden />
      <Tooltip>
        <Tooltip.Trigger aria-label="出口">
          <Globe className="size-4 text-muted" />
        </Tooltip.Trigger>
        <Tooltip.Content>出口</Tooltip.Content>
      </Tooltip>
    </div>
  )
}

function HopCard({ hop, index, bindings }: { hop: ProxyChainHop; index: number; bindings: BindingIndex }) {
  const binding = bindings.byKey.get(bindingKey(hop.node_id, hop.inbound_id))
  const override = hop.dial_address || hop.dial_port ? `${hop.dial_address || '默认'}:${hop.dial_port || '默认'}` : ''
  return (
    <Card variant="secondary" className="min-w-0 max-w-52 gap-0.5 px-3 py-2">
      <div className="flex items-center gap-1.5">
        <span className="text-xs tabular-nums text-muted">{index + 1}</span>
        {binding ? (
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-current ${toneText(binding.node_status)}`} />
        ) : (
          <TriangleExclamation className="size-3.5 shrink-0 text-danger" aria-label="绑定已失效" />
        )}
        <span className="truncate text-sm font-medium" title={binding?.node_name ?? hop.node_id}>
          {binding?.node_name ?? '绑定已失效'}
        </span>
        {hop.tls_skip_verify && (
          <Tooltip>
            <Tooltip.Trigger aria-label="跳过 TLS 证书校验">
              <ShieldExclamation className="size-3.5 shrink-0 text-warning" />
            </Tooltip.Trigger>
            <Tooltip.Content>跳过 TLS 证书校验</Tooltip.Content>
          </Tooltip>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={`truncate text-xs ${binding && !binding.enabled ? 'text-warning' : 'text-muted'}`} title={binding?.inbound_name}>
          {binding ? binding.inbound_name : '节点未关联此入站'}
        </span>
        {binding && (
          <Chip size="sm" variant="soft">
            {binding.protocol}
          </Chip>
        )}
      </div>
      {override && <span className="truncate font-mono text-xs text-muted" title={override}>{override}</span>}
    </Card>
  )
}
