import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import type { NodeLine } from '../../../shared/api.ts'
import { REASONS } from '../../data/format.ts'
import { can } from '../../data/nodes.ts'
import { useRuns } from '../../data/runs.ts'
import { fromLocal, pasted } from '../../data/zone.ts'
import { ErrorBox, More, Skeleton } from '../../ui/basics.tsx'
import { RunTable } from '../../ui/RunTable.tsx'
import { Mark, useHidden } from '../../data/view.tsx'
import { useNodeContext } from './Node.tsx'

export function NoRuns({ node }: { node: NodeLine }) {
  return <p className="empty">{node.state === 'switched_off' ? 'No runs can be read while the node is switched off.' : 'This node’s version can’t list runs.'}</p>
}

const TIMES: [string, string, number][] = [['1h', 'Last hour', 1], ['24h', 'Last 24 hours', 24], ['7d', 'Last 7 days', 168], ['30d', 'Last 30 days', 720]]
const KEYS = ['status', 'agent', 'reason_code', 'org', 'user', 'request_id', 'time', 'from', 'to'] as const
const TYPED = ['agent', 'org', 'user', 'request_id'] as const

type Apply = (next: Record<string, string>) => void

function Filters({ params, zone, apply, jump }: { params: URLSearchParams; zone: string | null; apply: Apply; jump: (value: string) => boolean }) {
  const current = Object.fromEntries(KEYS.map((key) => [key, params.get(key) ?? '']))
  const [typed, setTyped] = useState(() => Object.fromEntries(TYPED.map((key) => [key, current[key]!])))
  const trimmed = () => Object.fromEntries(Object.entries(typed).map(([key, value]) => [key, value.trim()]))
  const set = (key: string, value: string) => apply({ ...current, ...trimmed(), [key]: value })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    // A run id or a request id, in whichever field, lands on the run
    if (!Object.values(trimmed()).some(jump)) apply({ ...current, ...trimmed() })
  }
  const paste = (event: ClipboardEvent) => {
    if (jump(event.clipboardData.getData('text').trim())) event.preventDefault()
  }
  const text = (key: (typeof TYPED)[number], label: string) => (
    <label><span>{label}</span><input value={typed[key]} onChange={(e) => setTyped({ ...typed, [key]: e.target.value })} placeholder="Any" /></label>
  )
  const clock = zone ? `client’s clock, ${zone}` : 'your clock'
  return (
    <form autoComplete="off" className="filters" onSubmit={submit} onPaste={paste} aria-label="Filter runs">
      <label><span>Status</span>
        <select value={current.status} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any</option><option value="failed">Failed</option><option value="waiting_for_approval">Waiting</option>
          <option value="running">Running</option><option value="done">Done</option><option value="stopped">Stopped</option>
        </select>
      </label>
      {text('user', 'User')}
      {text('request_id', 'Request id or run id')}
      {text('agent', 'Agent')}
      {text('org', 'Company')}
      <label><span>Reason</span>
        <select value={current.reason_code} onChange={(e) => set('reason_code', e.target.value)}>
          <option value="">Any</option>
          {Object.entries(REASONS).map(([code, words]) => <option key={code} value={code}>{words}</option>)}
        </select>
      </label>
      <label><span>Time</span>
        <select value={current.time} onChange={(e) => apply({ ...current, ...trimmed(), time: e.target.value, from: '', to: '' })}>
          <option value="">Any</option>
          {TIMES.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
        </select>
      </label>
      <label><span>From ({clock})</span><input type="datetime-local" value={current.from} onChange={(e) => apply({ ...current, ...trimmed(), time: '', from: e.target.value })} /></label>
      <label><span>Until ({clock})</span><input type="datetime-local" value={current.to} onChange={(e) => apply({ ...current, ...trimmed(), time: '', to: e.target.value })} /></label>
      <button type="submit">Filter</button>
    </form>
  )
}

export function Runs() {
  const node = useNodeContext()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [status, agent, reason_code, org, user, request_id, time, from, to] = KEYS.map((key) => params.get(key) ?? '')
  // Worked out once for each choice of time, or the list would be asked for again at every render.
  const since = useMemo(() => {
    const hours = TIMES.find(([value]) => value === time)?.[2]
    return hours ? new Date(Date.now() - hours * 3_600_000).toISOString() : fromLocal(from!, node.time_zone)
  }, [time, from, node.time_zone])
  const until = fromLocal(to!, node.time_zone)
  const off = node.state === 'switched_off' || !can(node, 'runs')
  const runs = useRuns(node.id, { status, agent, reason_code, org, user, request_id, since, until }, 25, !off)
  const lines = runs.data?.pages.flatMap((page) => page.runs)

  const hidden = useHidden(node)
  const apply: Apply = (next) => setParams(Object.fromEntries(Object.entries(next).filter(([, value]) => value)), { replace: true })
  // The request id that was just pasted or typed. Once it finds one run, that run is opened. Going back doesn't jump again.
  const wanted = useRef('')
  const jump = (value: string) => {
    const found = pasted(value)
    if (found === 'run') navigate(`/nodes/${node.id}/runs/${value}`)
    else if (found === 'request') { wanted.current = value; apply({ request_id: value }) }
    return found !== null
  }
  const only = lines?.length === 1 ? lines[0]!.id : null
  useEffect(() => {
    if (only && wanted.current && wanted.current === request_id) { wanted.current = ''; navigate(`/nodes/${node.id}/runs/${only}`) }
  }, [only, request_id])
  if (off) return <NoRuns node={node} />

  return (
    <section>
      <Filters key={`${agent}|${org}|${user}|${request_id}`} params={params} zone={node.time_zone} apply={apply} jump={jump} />
      {runs.error ? <ErrorBox error={runs.error} onRetry={() => void (lines ? runs.fetchNextPage() : runs.refetch())} /> : null}
      {runs.error && (user || request_id) ? <p className="quiet">An older version of the node can’t search by user or request id. Take them out, and use the time.</p> : null}
      {runs.isPending ? <Skeleton rows={8} /> : null}
      {lines?.length && hidden('cost_run') ? <p>Cost of each run: <Mark show /></p> : null}
      {lines ? (lines.length ? <RunTable node={node.id} runs={lines} label="Runs" zone={node.time_zone} /> : <p className="empty">No run matches.</p>) : null}
      <More has={runs.hasNextPage} busy={runs.isFetchingNextPage} onMore={() => void runs.fetchNextPage()} />
    </section>
  )
}
