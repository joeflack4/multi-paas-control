import { useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import type { NodeLine } from '../../../shared/api.ts'
import { REASONS } from '../../data/format.ts'
import { can } from '../../data/nodes.ts'
import { useRuns } from '../../data/runs.ts'
import { ErrorBox, More, Skeleton } from '../../ui/basics.tsx'
import { RunTable } from '../../ui/RunTable.tsx'
import { useNodeContext } from './Node.tsx'

export function NoRuns({ node }: { node: NodeLine }) {
  return <p className="empty">{node.state === 'switched_off' ? 'No runs can be read while the node is switched off.' : 'This node’s version can’t list runs.'}</p>
}

const TIMES: [string, string, number][] = [['1h', 'Last hour', 1], ['24h', 'Last 24 hours', 24], ['7d', 'Last 7 days', 168], ['30d', 'Last 30 days', 720]]
const KEYS = ['status', 'agent', 'reason_code', 'org', 'time'] as const

function Filters({ params, apply }: { params: URLSearchParams; apply: (next: Record<string, string>) => void }) {
  const [agent, setAgent] = useState(params.get('agent') ?? '')
  const [org, setOrg] = useState(params.get('org') ?? '')
  const current = Object.fromEntries(KEYS.map((key) => [key, params.get(key) ?? '']))
  const set = (key: string, value: string) => apply({ ...current, agent: agent.trim(), org: org.trim(), [key]: value })
  const submit = (event: FormEvent) => { event.preventDefault(); apply({ ...current, agent: agent.trim(), org: org.trim() }) }
  return (
    <form className="filters" onSubmit={submit} aria-label="Filter runs">
      <label><span>Status</span>
        <select value={current.status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any</option><option value="failed">Failed</option><option value="waiting_for_approval">Waiting</option>
          <option value="running">Running</option><option value="done">Done</option><option value="stopped">Stopped</option>
        </select>
      </label>
      <label><span>Agent</span><input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="Any" /></label>
      <label><span>Reason</span>
        <select value={current.reason_code} onChange={(e) => set('reason_code', e.target.value)}>
          <option value="">Any</option>
          {Object.entries(REASONS).map(([code, words]) => <option key={code} value={code}>{words}</option>)}
        </select>
      </label>
      <label><span>Company</span><input value={org} onChange={(e) => setOrg(e.target.value)} placeholder="Any" /></label>
      <label><span>Time</span>
        <select value={current.time} onChange={(e) => set('time', e.target.value)}>
          <option value="">Any</option>
          {TIMES.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
        </select>
      </label>
      <button type="submit">Filter</button>
    </form>
  )
}

export function Runs() {
  const node = useNodeContext()
  const [params, setParams] = useSearchParams()
  const [status, agent, reason_code, org, time] = KEYS.map((key) => params.get(key) ?? '')
  // Worked out once for each choice of time, or the list would be asked for again at every render.
  const since = useMemo(() => {
    const hours = TIMES.find(([value]) => value === time)?.[2]
    return hours ? new Date(Date.now() - hours * 3_600_000).toISOString() : undefined
  }, [time])
  const off = node.state === 'switched_off' || !can(node, 'runs')
  const runs = useRuns(node.id, { status, agent, reason_code, org, since }, 25, !off)
  if (off) return <NoRuns node={node} />
  const lines = runs.data?.pages.flatMap((page) => page.runs)

  return (
    <section>
      <Filters key={`${agent}|${org}`} params={params}
        apply={(next) => setParams(Object.fromEntries(Object.entries(next).filter(([, value]) => value)), { replace: true })} />
      {runs.error ? <ErrorBox error={runs.error} onRetry={() => void (lines ? runs.fetchNextPage() : runs.refetch())} /> : null}
      {runs.isPending ? <Skeleton rows={8} /> : null}
      {lines ? (lines.length ? <RunTable node={node.id} runs={lines} label="Runs" /> : <p className="empty">No run matches.</p>) : null}
      <More has={runs.hasNextPage} busy={runs.isFetchingNextPage} onMore={() => void runs.fetchNextPage()} />
    </section>
  )
}
