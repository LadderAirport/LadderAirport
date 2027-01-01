import { useId, useState } from 'react'
import { Card } from '@heroui/react'

export type ChartSeries = {
  label: string
  values: number[]
  /** HeroUI semantic text color, e.g. "text-accent"; drawn via currentColor. */
  className: string
}

const W = 600
const H = 140

function clockLabel(unix?: number, long?: boolean): string {
  if (!unix) return ''
  const d = new Date(unix * 1000)
  return long
    ? d.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/** Small line/area chart. Hover shows the value at that point. */
export function MetricChart({
  title,
  times,
  series,
  max,
  format,
  longTime,
}: {
  title: string
  times: number[]
  series: ChartSeries[]
  /** Fixed y-axis max (e.g. 100 for percentages); otherwise derived from data. */
  max?: number
  format: (v: number) => string
  longTime?: boolean
}) {
  const clipId = useId()
  const [hover, setHover] = useState<number | null>(null)
  const n = times.length
  const peak = Math.max(0, ...series.flatMap((s) => s.values))
  const top = max ?? Math.max(1, peak) * 1.15
  const x = (i: number) => (n <= 1 ? W : (i / (n - 1)) * W)
  const y = (v: number) => H - (Math.min(top, Math.max(0, v)) / top) * H
  const at = hover ?? n - 1

  return (
    <Card>
      <Card.Header className="flex-row flex-wrap items-baseline justify-between gap-2">
        <Card.Title className="text-sm">{title}</Card.Title>
        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
          {series.map((s) => (
            <span key={s.label} className="flex items-center gap-1.5">
              <span aria-hidden className={`size-2 rounded-full bg-current ${s.className}`} />
              {series.length > 1 && <span className="text-muted">{s.label}</span>}
              <span className="font-medium">{n ? format(s.values[at] ?? 0) : '—'}</span>
            </span>
          ))}
        </div>
      </Card.Header>
      <Card.Content className="gap-1">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="block h-28 w-full"
          role="img"
          aria-label={title}
          onPointerMove={(e) => {
            if (n < 2) return
            const rect = e.currentTarget.getBoundingClientRect()
            const ratio = (e.clientX - rect.left) / rect.width
            setHover(Math.max(0, Math.min(n - 1, Math.round(ratio * (n - 1)))))
          }}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x="0" y="0" width={W} height={H} />
            </clipPath>
          </defs>
          <g className="text-muted" stroke="currentColor" strokeOpacity={0.2} vectorEffect="non-scaling-stroke">
            {[0.25, 0.5, 0.75].map((f) => (
              <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
            ))}
          </g>
          <g clipPath={`url(#${clipId})`}>
            {n > 0 &&
              series.map((s) => {
                const pts = s.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`)
                const line = `M${pts.join(' L')}`
                const area = `${line} L${x(n - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`
                return (
                  <g key={s.label} className={s.className}>
                    {series.length === 1 && <path d={area} fill="currentColor" fillOpacity={0.12} />}
                    <path d={line} fill="none" stroke="currentColor" strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                  </g>
                )
              })}
          </g>
          {hover !== null && (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={0}
              y2={H}
              className="text-muted"
              stroke="currentColor"
              strokeOpacity={0.6}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        <div className="flex justify-between text-xs tabular-nums text-muted">
          <span>{clockLabel(times[0], longTime)}</span>
          {hover !== null ? <span className="text-foreground">{clockLabel(times[hover], longTime)}</span> : <span>峰值 {format(peak)}</span>}
          <span>{clockLabel(times[n - 1], longTime)}</span>
        </div>
      </Card.Content>
    </Card>
  )
}
