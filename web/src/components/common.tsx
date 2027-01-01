import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import {
  Alert,
  Button,
  Card,
  Chip,
  InputGroup,
  Label,
  Skeleton,
  TextField,
  Tooltip,
  toast,
  type ButtonProps,
} from '@heroui/react'
import { Check, Copy } from '@gravity-ui/icons'
import { copyText } from '@/lib/clipboard'

/*
 * App-level compositions of HeroUI components. Nothing here defines its own
 * visual style: layout utilities plus HeroUI parts only. See web/DESIGN.md.
 */

export type IconType = ComponentType<{ className?: string }>

/** Page title row. One primary action at most; put secondary ones before it. */
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

/** Icon-only button with its name in a tooltip and aria-label. */
export function IconAction({
  icon: Icon,
  label,
  variant = 'ghost',
  ...props
}: Omit<ButtonProps, 'children' | 'isIconOnly' | 'aria-label'> & { icon: IconType; label: string }) {
  return (
    <Tooltip>
      <Button isIconOnly aria-label={label} variant={variant} size="sm" {...props}>
          <Icon />
        </Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  )
}

/** Read-only machine value (URL, token, command) with a copy button. */
export function CopyField({
  label,
  ariaLabel,
  value,
  className,
}: {
  /** Visible label. */
  label?: string
  /** Accessible name when no visible label is shown. */
  ariaLabel?: string
  value: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <TextField isReadOnly value={value} aria-label={label ?? ariaLabel ?? '可复制内容'} className={className}>
      {label && <Label>{label}</Label>}
      <InputGroup>
        <InputGroup.Input className="font-mono text-xs" />
        <InputGroup.Suffix className="pr-1">
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={copied ? '已复制' : '复制'}
            onPress={() =>
              copyText(value).then(
                () => setCopied(true),
                () => toast.danger('复制失败，请手动选择文本'),
              )
            }
          >
            {copied ? <Check className="text-success" /> : <Copy />}
          </Button>
        </InputGroup.Suffix>
      </InputGroup>
    </TextField>
  )
}

/** Inline banner for a failed load, with retry. */
export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  if (!message) return null
  return (
    <Alert status="danger">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>加载失败</Alert.Title>
        <Alert.Description>{message}</Alert.Description>
      </Alert.Content>
      {onRetry && (
        <Button size="sm" variant="danger-soft" onPress={onRetry}>
          重试
        </Button>
      )}
    </Alert>
  )
}

/** Headline figure card used at the top of dashboards. */
export function Stat({ label, loading, children }: { label: string; loading?: boolean; children: ReactNode }) {
  return (
    <Card>
      <Card.Content className="gap-1">
        <span className="text-sm text-muted">{label}</span>
        {loading ? <Skeleton className="h-8 w-20 rounded-md" /> : <span className="text-2xl font-semibold tabular-nums">{children}</span>}
      </Card.Content>
    </Card>
  )
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'default'

/** Status word with a colored dot. */
export function StatusChip({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <Chip color={tone} size="sm" variant="soft">
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </Chip>
  )
}

export function errorText(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err) return err
  if (err instanceof Error && err.message) return err.message
  return fallback
}

/** "3 分钟前" / "2 天后". */
export function relativeTime(unix?: number, nowMs: number = Date.now()): string {
  if (!unix) return '—'
  const diff = Math.round(unix - nowMs / 1000)
  const abs = Math.abs(diff)
  const suffix = diff < 0 ? '前' : '后'
  if (abs < 45) return diff < 0 ? '刚刚' : '马上'
  if (abs < 3600) return `${Math.max(1, Math.round(abs / 60))} 分钟${suffix}`
  if (abs < 86400) return `${Math.round(abs / 3600)} 小时${suffix}`
  if (abs < 86400 * 45) return `${Math.round(abs / 86400)} 天${suffix}`
  return new Date(unix * 1000).toLocaleDateString()
}

export function formatRate(bps?: number): string {
  if (bps === undefined || bps === null || !Number.isFinite(bps) || bps < 0) return '—'
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s']
  let value = bps
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value >= 100 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`
}
