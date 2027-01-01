import type { Key } from 'react'
import { Button, Card, Dropdown, Label, Meter, Tooltip } from '@heroui/react'
import {
  ArrowUpRightFromSquare,
  ArrowsRotateRight,
  Calendar,
  Clock,
  Ellipsis,
  Eye,
  HandPointUp,
  MagicWand,
  Pencil,
  Stopwatch,
  TrashBin,
  TriangleExclamation,
} from '@gravity-ui/icons'
import type { ExternalSource } from '../../api/client'
import { IconAction, StatusChip, relativeTime, type IconType } from '../../components/common'
import { formatBytes } from '../../lib/nodeDisplay'
import { formatInterval, unixToDateInput } from './types'

export type SourceAction = 'refresh' | 'preview' | 'edit' | 'delete'

function expiry(src: ExternalSource): { text: string; tone: 'danger' | 'warning' | 'muted' } {
  const exp = src.expire_at_unix || 0
  if (exp <= 0) return { text: '—', tone: 'muted' }
  const left = exp - Math.floor(Date.now() / 1000)
  if (left < 0) return { text: '已到期', tone: 'danger' }
  const days = Math.ceil(left / 86400)
  return { text: `剩 ${days} 天`, tone: days <= 7 ? 'warning' : 'muted' }
}

function ManualFlag({ manual }: { manual: boolean }) {
  const Icon = manual ? HandPointUp : MagicWand
  return <Icon aria-label={manual ? '手动填写' : '自动获取'} className="size-3 shrink-0 text-muted" />
}

function Fact({ icon: Icon, tip, tone, children }: { icon: IconType; tip: string; tone?: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <Tooltip.Trigger aria-label={tip}>
        <div className={`flex min-w-0 items-center gap-1.5 text-sm ${tone ?? ''}`}>
          <Icon className="size-3.5 shrink-0 text-muted" />
          <span className="flex min-w-0 items-center gap-1 truncate">{children}</span>
        </div>
      </Tooltip.Trigger>
      <Tooltip.Content>{tip}</Tooltip.Content>
    </Tooltip>
  )
}

export function SourceCard({
  src,
  pending,
  onAction,
}: {
  src: ExternalSource
  pending: boolean
  onAction: (action: SourceAction) => void
}) {
  const total = src.traffic_total_bytes || 0
  const used = src.traffic_used_bytes || 0
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
  const exp = expiry(src)
  const tone = !src.enabled ? 'default' : src.last_error ? 'danger' : 'success'

  return (
    <Card>
      <Card.Header className="flex-row items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center gap-2">
            <Card.Title className="truncate" title={src.name}>
              {src.name}
            </Card.Title>
            {src.website_url && (
              <IconAction
                icon={ArrowUpRightFromSquare}
                label="打开官网"
                onPress={() => window.open(src.website_url, '_blank', 'noopener,noreferrer')}
              />
            )}
          </div>
          <span className="truncate font-mono text-xs text-muted" title={src.url}>
            {src.url}
          </span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-2xl font-semibold leading-none tabular-nums">{src.cached_proxy_count ?? 0}</span>
          <StatusChip tone={tone}>{!src.enabled ? '已停用' : src.last_error ? '抓取失败' : '节点'}</StatusChip>
        </div>
      </Card.Header>

      <Card.Content className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 tabular-nums">
              {total > 0 || used > 0 ? (
                <>
                  {formatBytes(used)}
                  {total > 0 && <span className="text-muted">/ {formatBytes(total)}</span>}
                </>
              ) : (
                <span className="text-muted">流量未知</span>
              )}
              <ManualFlag manual={src.traffic_manual} />
            </span>
            {total > 0 && (
              <span className={`font-medium tabular-nums ${pct >= 100 ? 'text-danger' : pct >= 85 ? 'text-warning' : 'text-muted'}`}>
                {pct}%
              </span>
            )}
          </div>
          <Meter
            aria-label="流量用量"
            value={total > 0 ? used : 0}
            maxValue={total > 0 ? total : 1}
            size="sm"
            color={pct >= 100 ? 'danger' : pct >= 85 ? 'warning' : 'default'}
          >
            <Meter.Track>
              <Meter.Fill />
            </Meter.Track>
          </Meter>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Fact
            icon={Calendar}
            tip={src.expire_at_unix ? `到期 ${unixToDateInput(src.expire_at_unix)}` : '到期时间未知'}
            tone={exp.tone === 'danger' ? 'text-danger' : exp.tone === 'warning' ? 'text-warning' : undefined}
          >
            {exp.text}
            <ManualFlag manual={src.expire_manual} />
          </Fact>
          <Fact icon={Stopwatch} tip="自动刷新间隔">
            {formatInterval(src.refresh_interval_sec)}
          </Fact>
          <Fact
            icon={Clock}
            tip={src.last_success_unix ? `上次成功 ${new Date(src.last_success_unix * 1000).toLocaleString()}` : '从未成功抓取'}
          >
            {src.last_success_unix ? relativeTime(src.last_success_unix) : '从未'}
          </Fact>
        </div>

        {src.last_error && (
          <div className="flex items-start gap-2 text-xs text-danger">
            <TriangleExclamation className="mt-0.5 size-3.5 shrink-0" />
            <span className="line-clamp-2 break-all font-mono" title={src.last_error}>
              {src.last_error}
            </span>
          </div>
        )}
      </Card.Content>

      <Card.Footer className="flex items-center justify-end gap-1">
        <Button size="sm" variant="secondary" isPending={pending} onPress={() => onAction('refresh')}>
          {!pending && <ArrowsRotateRight />}
          立即刷新
        </Button>
        <IconAction icon={Pencil} label="编辑" isDisabled={pending} onPress={() => onAction('edit')} />
        <Dropdown>
          <Button isIconOnly size="sm" variant="ghost" aria-label="更多" isDisabled={pending}>
            <Ellipsis />
          </Button>
          <Dropdown.Popover placement="bottom end">
            <Dropdown.Menu onAction={(key: Key) => onAction(key as SourceAction)}>
              <Dropdown.Item id="preview" textValue="查看节点">
                <Eye className="size-4 text-muted" />
                <Label>查看节点</Label>
              </Dropdown.Item>
              <Dropdown.Item id="delete" textValue="删除外部源" variant="danger">
                <TrashBin className="size-4 text-danger" />
                <Label>删除外部源</Label>
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </Card.Footer>
    </Card>
  )
}
