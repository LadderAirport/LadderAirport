import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Card, Label, ListBox, Select, type Key } from '@heroui/react'
import type { InboundConfig, NetworkInterface } from '../../../api/client'

/** Section card with a title row and optional actions on the right. */
export function Section({
  title,
  actions,
  children,
  className,
}: {
  title: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <Card className={className}>
      <Card.Header className="flex-row flex-wrap items-center justify-between gap-2">
        <Card.Title>{title}</Card.Title>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">{children}</Card.Content>
    </Card>
  )
}

/** Read-only label/value pair in a definition grid. */
export function Info({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`min-w-0 break-all text-sm ${mono ? 'font-mono' : ''}`}>{children}</dd>
    </div>
  )
}

/** Sticky-ish save bar shown under an editable form. */
export function SaveBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>
}

/** React Aria select keys must be non-empty; this stands for "inherit / default". */
export const DEFAULT_KEY = '__default__'

export function InterfaceSelect({
  label,
  value,
  onChange,
  ifaces,
  defaultLabel,
  isDisabled,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  ifaces: NetworkInterface[]
  defaultLabel: string
  isDisabled?: boolean
  className?: string
}) {
  const names = ifaces.filter((i) => !i.loopback)
  const missing = value && !names.some((i) => i.name === value)
  return (
    <Select
      className={className}
      value={value || DEFAULT_KEY}
      isDisabled={isDisabled}
      onChange={(key: Key | Key[] | null) => onChange(key === DEFAULT_KEY || key == null ? '' : String(key))}
    >
      <Label>{label}</Label>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          <ListBox.Item id={DEFAULT_KEY} textValue={defaultLabel}>
            {defaultLabel}
            <ListBox.ItemIndicator />
          </ListBox.Item>
          {names.map((iface) => (
            <ListBox.Item key={iface.name} id={iface.name} textValue={iface.name}>
              <div className="flex min-w-0 flex-col">
                <span className="font-mono">{iface.name}</span>
                {iface.addresses?.length > 0 && (
                  <span className="truncate text-xs text-muted">{iface.addresses.join(', ')}</span>
                )}
              </div>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
          {missing ? (
            <ListBox.Item id={value} textValue={value}>
              <span className="font-mono">{value}</span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ) : null}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

export function hostValidationError(value: string): string {
  const host = value.trim()
  if (!host) return ''
  if (host.includes('://')) return '只填主机名或 IP，不要带协议'
  if (/[\s/?#@]/.test(host)) return '包含无效字符'
  if (host.startsWith('[') || host.endsWith(']')) return 'IPv6 地址不要加方括号'
  if (host.includes(':')) {
    const [address, zone, ...extra] = host.split('%')
    const colonCount = (address.match(/:/g) || []).length
    if (
      extra.length > 0 ||
      colonCount < 2 ||
      !/^[0-9a-f:.]+$/i.test(address) ||
      (zone !== undefined && !/^[a-z0-9_.-]+$/i.test(zone))
    ) {
      return '不是有效的 IPv6 地址'
    }
    return ''
  }
  if (host.length > 253 || !/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(host)) {
    return '不是有效的主机名或 IP'
  }
  return ''
}

export function supportsManagedTLS(inbound: InboundConfig): boolean {
  if (['trojan', 'hysteria2', 'tuic', 'anytls'].includes(inbound.protocol)) return true
  if (['vless', 'vmess'].includes(inbound.protocol)) return inbound.params?.tls_mode !== 'reality'
  return false
}

export function supportsFRP(inbound: InboundConfig): boolean {
  return inbound.protocol !== 'hysteria2' && inbound.protocol !== 'tuic'
}

export function sameJSON(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function hasCapability(caps: string[] | undefined, cap: string): boolean {
  return (caps ?? []).includes(cap)
}

export type DirtyReporter = (dirty: boolean) => void

/**
 * Editable copy of a server value. When the server value changes and the
 * draft was untouched, the draft follows it; edits in progress are kept.
 */
export function useDraft<T>(base: T) {
  const [draft, setDraft] = useState<T>(base)
  const baseRef = useRef(base)
  useEffect(() => {
    const prev = baseRef.current
    baseRef.current = base
    setDraft((cur) => (sameJSON(cur, prev) ? base : cur))
  }, [base])
  const dirty = !sameJSON(draft, base)
  return { draft, setDraft, dirty, reset: () => setDraft(base) }
}

/** Forward a dirty flag to the page and clear it on unmount. */
export function useReportDirty(dirty: boolean, report: DirtyReporter) {
  useEffect(() => {
    report(dirty)
  }, [dirty, report])
  useEffect(() => () => report(false), [report])
}
