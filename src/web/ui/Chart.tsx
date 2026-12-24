/** A small chart in plain SVG: stacked columns or lines on one axis. Hover or use the arrow keys for the numbers; all of them are in the table too. */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

export interface Series { key: string; label: string; values: (number | null)[] }
interface Props { title: string; labels: string[]; series: Series[]; kind: 'stack' | 'line'; format: (n: number) => string }

const HEIGHT = 180
const TOP = 8
const BOTTOM = 22
const LEFT = 56

/** The next round number at or above `n`, to end the axis on. */
export function roundUp(n: number) {
  if (n <= 0) return 1
  const unit = 10 ** Math.floor(Math.log10(n))
  return [1, 2, 4, 5, 10].find((step) => step * unit >= n)! * unit
}

/** A column with a rounded top and a square foot. */
function column(x: number, y: number, width: number, height: number, round: boolean) {
  const r = round ? Math.min(4, width / 2, height) : 0
  return `M${x} ${y + height}V${y + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${y + height}Z`
}

export function Chart({ title, labels, series, kind, format }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const [at, setAt] = useState<number | null>(null)
  useEffect(() => {
    const element = box.current!
    const watch = new ResizeObserver(() => setWidth(element.clientWidth))
    watch.observe(element)
    return () => watch.disconnect()
  }, [])

  const n = labels.length
  const tops = labels.map((_, i) => series.map((s) => s.values[i] ?? 0).reduce((a, b) => (kind === 'stack' ? a + b : Math.max(a, b)), 0))
  const round = roundUp(Math.max(0, ...tops))
  // Counts get no half in the middle of their axis
  const counts = series.every((s) => s.values.every((v) => v === null || Number.isInteger(v)))
  const max = counts && (round === 1 || round === 5) ? round + 1 : round
  const slot = (width - LEFT) / Math.max(1, n)
  const bar = Math.max(1, Math.min(24, slot - 2))
  const plot = HEIGHT - TOP - BOTTOM
  const x = (i: number) => LEFT + slot * (i + 0.5)
  const y = (value: number) => TOP + plot * (1 - value / max)
  const shown = at !== null && at < n ? at : null

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const i = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT) / slot)
    setAt(i >= 0 && i < n ? i : null)
  }
  const keys = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (!step) return
    event.preventDefault()
    setAt(Math.max(0, Math.min(n - 1, (shown ?? (step > 0 ? -1 : n)) + step)))
  }
  const words = (i: number) => series.map((s) => `${s.label}: ${s.values[i] === null ? 'no runs' : format(s.values[i]!)}`)
  const ticks = [...new Set([0, Math.floor((n - 1) / 2), n - 1])]

  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      {series.length > 1 ? (
        <ul className="legend">{series.map((s) => <li key={s.key}><span className={`key ${s.key} ${kind}`} aria-hidden="true" />{s.label}</li>)}</ul>
      ) : null}
      <div ref={box} className="plot">
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} tabIndex={0} role="img" aria-label={`${title}. Arrow keys show each time.`}
          onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)} onKeyDown={keys} onBlur={() => setAt(null)}>
          {[0, 0.5, 1].map((part) => (
            <g key={part}>
              <line className={part ? 'grid' : 'axis'} x1={LEFT} x2={width} y1={y(max * part)} y2={y(max * part)} />
              <text x={LEFT - 6} y={y(max * part) + 4} textAnchor="end">{format(max * part)}</text>
            </g>
          ))}
          {ticks.map((i) => <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{labels[i]}</text>)}
          {shown !== null ? <line className="cross" x1={x(shown)} x2={x(shown)} y1={TOP} y2={TOP + plot} /> : null}
          {kind === 'stack' ? labels.map((label, i) => {
            const parts = series.filter((s) => (s.values[i] ?? 0) > 0)
            let base = 0
            return parts.map((s, k) => {
              const value = s.values[i]!
              const top = y(base + value)
              // A gap of the surface between the parts
              const height = Math.max(1, y(base) - top - (k ? 2 : 0))
              base += value
              return <path key={`${label}-${i}-${s.key}`} className={`fill ${s.key}`} d={column(x(i) - bar / 2, top, bar, height, k === parts.length - 1)} />
            })
          }) : series.map((s) => (
            <g key={s.key}>
              <path className={`stroke ${s.key}`} d={s.values.map((v, i) => (v === null ? '' : `${i === 0 || s.values[i - 1] === null ? 'M' : 'L'}${x(i)} ${y(v)}`)).join('')} />
              {/* A time with nothing beside it would not show as a line */}
              {s.values.map((v, i) => (v !== null && (i === shown || ((s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null))
                ? <circle key={i} className={`dot ${s.key}`} cx={x(i)} cy={y(v)} r={4} /> : null))}
            </g>
          ))}
        </svg>
      </div>
      <p className="readout" role="status">{shown === null ? ' ' : <><strong>{labels[shown]}</strong> · {words(shown).join(' · ')}</>}</p>
      <details>
        <summary>Show as a table</summary>
        <div className="tablebox">
          <table>
            <thead><tr><th>Time</th>{series.map((s) => <th key={s.key}>{s.label}</th>)}</tr></thead>
            <tbody>
              {labels.map((label, i) => <tr key={i}><td>{label}</td>{series.map((s) => <td key={s.key}>{s.values[i] === null ? '—' : format(s.values[i]!)}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
