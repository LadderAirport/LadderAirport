import type { Key } from 'react'
import { Button, Card, Dropdown, Label, Switch, Tooltip } from '@heroui/react'
import {
  ArrowsRotateRight,
  BranchesRight,
  Ellipsis,
  Eye,
  Globe,
  Key as KeyIcon,
  Pencil,
  Person,
  Play,
  QrCode,
  Route,
  Server,
  Ban,
  TrashBin,
} from '@gravity-ui/icons'
import type { ExternalSource, ProxyChain, ProxyUser, RoutePlan, Subscription } from '../../api/client'
import { CopyField, IconAction, StatusChip, type IconType, type StatusTone } from '../../components/common'
import { clashImportUrl, singboxImportUrl } from './types'

export type SubscriptionAction = 'preview' | 'edit' | 'rotate' | 'suspend' | 'delete' | 'qr'

type Lookups = {
  chains: ProxyChain[]
  sources: ExternalSource[]
  users: ProxyUser[]
  routePlans: RoutePlan[]
}

function Part({ icon: Icon, label, value, detail }: { icon: IconType; label: string; value: string | number | null; detail: string }) {
  const empty = value === null || value === 0
  return (
    <Tooltip>
      <Tooltip.Trigger aria-label={`${label}：${detail}`}>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <Icon className="size-3.5 shrink-0" />
            {label}
          </span>
          <span className={`truncate text-sm font-medium ${empty ? 'text-muted' : ''}`}>{empty ? '—' : value}</span>
        </div>
      </Tooltip.Trigger>
      <Tooltip.Content>{detail}</Tooltip.Content>
    </Tooltip>
  )
}

function servingState(sub: Subscription): { tone: StatusTone; text: string } {
  if (sub.disabled) return { tone: 'danger', text: '链接已停用' }
  if (sub.enabled) return { tone: 'success', text: '分发中' }
  return { tone: 'default', text: '已关闭' }
}

export function SubscriptionCard({
  sub,
  url,
  lookups,
  pending,
  onToggle,
  onAction,
}: {
  sub: Subscription
  url: string
  lookups: Lookups
  pending: boolean
  onToggle: (enabled: boolean) => void
  onAction: (action: SubscriptionAction) => void
}) {
  const { chains, sources, users, routePlans } = lookups
  const user = sub.user_id ? users.find((item) => item.id === sub.user_id) : undefined
  // Subscription-scope plans apply to the subscription that owns them.
  const plans = routePlans.filter((item) => item.scope === 'subscription' && item.subscription_id === sub.id && item.enabled)
  const subSources = sources.filter((src) => sub.external_source_ids?.includes(src.id))
  const nodeInbounds = sub.node_inbounds ?? []
  const state = servingState(sub)

  let local: { value: string | number | null; detail: string }
  if (!sub.include_standalone) local = { value: null, detail: '不包含本地节点' }
  else if (sub.include_all_inbounds) local = { value: '全部', detail: '所有节点上的所有入站，含以后新增的' }
  else if (nodeInbounds.length > 0) {
    const machines = new Set(nodeInbounds.map((item) => item.node_id)).size
    local = { value: nodeInbounds.length, detail: `${machines} 台节点 · ${nodeInbounds.length} 个入站` }
  } else local = { value: sub.inbound_ids.length, detail: `${sub.inbound_ids.length} 个入站（所有节点，旧版按入站选择）` }

  const enabledChains = chains.filter((chain) => chain.enabled).length
  const chainValue = sub.include_all_chains ? '全部' : sub.chain_ids?.length || null
  const chainDetail = sub.include_all_chains
    ? `全部已启用代理链（${enabledChains} 条）`
    : chains.filter((chain) => sub.chain_ids?.includes(chain.id)).map((chain) => chain.name).join('、') || '不包含代理链'

  const sourceDetail = subSources.length
    ? subSources.map((src) => `${src.name}（${src.cached_proxy_count}）`).join('、')
    : '不合并外部源'

  const onMenu = (key: Key) => onAction(key as SubscriptionAction)

  return (
    <Card>
      <Card.Header className="flex-row items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Card.Title className="truncate" title={sub.name}>
            {sub.name}
          </Card.Title>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <StatusChip tone={state.tone}>{state.text}</StatusChip>
            <span className="flex items-center gap-1">
              {user ? <Person className="size-3.5" /> : <KeyIcon className="size-3.5" />}
              <span className={user && !user.enabled ? 'line-through' : undefined}>{user ? user.name : '共享凭据'}</span>
            </span>
          </div>
        </div>
        <Switch
          aria-label={sub.enabled ? '关闭分发' : '开启分发'}
          isSelected={sub.enabled}
          isDisabled={pending}
          onChange={onToggle}
        >
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
      </Card.Header>

      <Card.Content className="flex flex-col gap-4">
        <div className="grid grid-cols-4 gap-3">
          <Part icon={Server} label="本地" value={local.value} detail={local.detail} />
          <Part icon={BranchesRight} label="代理链" value={chainValue} detail={chainDetail} />
          <Part icon={Globe} label="外部源" value={subSources.length || null} detail={sourceDetail} />
          <Part
            icon={Route}
            label="路由"
            value={plans.length === 0 ? null : plans.length === 1 ? plans[0].name : plans.length}
            detail={plans.length ? plans.map((item) => item.name).join('、') : '没有生效的路由规则'}
          />
        </div>
        <CopyField ariaLabel="订阅链接" value={url} />
      </Card.Content>

      <Card.Footer className="flex flex-wrap items-center gap-2">
        <IconAction icon={QrCode} label="二维码" variant="secondary" onPress={() => onAction('qr')} />
        <Button size="sm" variant="secondary" onPress={() => window.location.assign(clashImportUrl(url))}>
          导入 Clash
        </Button>
        <Button size="sm" variant="secondary" onPress={() => window.location.assign(singboxImportUrl(url))}>
          导入 sing-box
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <IconAction icon={Pencil} label="编辑" isDisabled={pending} onPress={() => onAction('edit')} />
          <Dropdown>
            <Button isIconOnly size="sm" variant="ghost" aria-label="更多" isDisabled={pending}>
              <Ellipsis />
            </Button>
            <Dropdown.Popover placement="bottom end">
              <Dropdown.Menu onAction={onMenu}>
                <Dropdown.Item id="preview" textValue="预览内容">
                  <Eye className="size-4 text-muted" />
                  <Label>预览内容</Label>
                </Dropdown.Item>
                <Dropdown.Item id="rotate" textValue="重置链接">
                  <ArrowsRotateRight className="size-4 text-muted" />
                  <Label>重置链接</Label>
                </Dropdown.Item>
                <Dropdown.Item id="suspend" textValue={sub.disabled ? '恢复链接' : '停用链接'}>
                  {sub.disabled ? <Play className="size-4 text-muted" /> : <Ban className="size-4 text-muted" />}
                  <Label>{sub.disabled ? '恢复链接' : '停用链接'}</Label>
                </Dropdown.Item>
                <Dropdown.Item id="delete" textValue="删除订阅" variant="danger">
                  <TrashBin className="size-4 text-danger" />
                  <Label>删除订阅</Label>
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </div>
      </Card.Footer>
    </Card>
  )
}
