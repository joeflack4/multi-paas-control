import { useSearchParams } from 'react-router'
import type { Metrics } from '../../../shared/api.ts'
import { useMetrics, type Range } from '../../data/call.ts'
import { usd, whole } from '../../data/format.ts'
import { can } from '../../data/nodes.ts'
import { Mark, useHidden } from '../../data/view.tsx'
import { ErrorBox, Skeleton } from '../../ui/basics.tsx'
import { Chart } from '../../ui/Chart.tsx'
import { useNodeContext } from './Node.tsx'

const RANGES: [Range, string][] = [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']]
const seconds = (n: number) => `${Number(n.toFixed(1))} s`

function All({ data }: { data: Metrics }) {
  const points = data.points
  const labels = points.map((p) => new Date(p.at).toLocaleString(undefined, data.bucket === 'hour' ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', timeZone: 'UTC' }))
  const of = (key: string, label: string, value: (p: Metrics['points'][number]) => number | null) => ({ key, label, values: points.map(value) })
  if (!points.some((p) => p.done + p.failed + p.stopped)) return <p className="empty">No runs ended in this time.</p>
  return (
    <div className="charts">
      <Chart title="Runs by outcome" labels={labels} kind="stack" format={whole} series={[
        of('answered', 'Answered', (p) => p.done - p.refused), of('refused', 'Refused', (p) => p.refused),
        of('stopped', 'Stopped', (p) => p.stopped), of('failed', 'Failed', (p) => p.failed),
      ]} />
      <Chart title="Failed runs" labels={labels} kind="stack" format={whole} series={[of('failed', 'Failed', (p) => p.failed)]} />
      <Chart title="Cost" labels={labels} kind="stack" format={usd} series={[of('spend', 'Cost', (p) => p.cost_usd)]} />
      <Chart title="Time taken" labels={labels} kind="line" format={seconds} series={[
        of('p50', 'Half of runs within', (p) => p.seconds_p50), of('p95', '95 of 100 within', (p) => p.seconds_p95),
      ]} />
    </div>
  )
}

export function Charts() {
  const node = useNodeContext()
  const [params, setParams] = useSearchParams()
  const range = RANGES.find(([value]) => value === params.get('range'))?.[0] ?? '24h'
  const off = node.state === 'switched_off' || !can(node, 'metrics')
  const hidden = useHidden(node)
  const metrics = useMetrics(node.id, range, !off)
  if (off) return <p className="empty">{node.state === 'switched_off' ? 'No numbers can be read while the node is switched off.' : 'This node’s version can’t give numbers over time.'}</p>
  return (
    <section>
      <fieldset className="theme ranges">
        <legend className="hidden">Time</legend>
        {RANGES.map(([value, words]) => (
          <label key={value}>
            <input type="radio" name="range" checked={range === value} onChange={() => setParams({ range: value }, { replace: true })} />
            <span>{words}</span>
          </label>
        ))}
      </fieldset>
      <p className="quiet">{range === '24h' ? 'By the hour, in your time.' : 'By the day. Days are in UTC.'}</p>
      {hidden('cost_total') ? <p>Cost: <Mark show /></p> : null}
      {metrics.error ? <ErrorBox error={metrics.error} onRetry={() => void metrics.refetch()} /> : null}
      {metrics.isPending ? <Skeleton rows={8} /> : null}
      {metrics.data ? <div className={metrics.isPlaceholderData ? 'stale' : undefined}><All data={metrics.data} /></div> : null}
    </section>
  )
}
