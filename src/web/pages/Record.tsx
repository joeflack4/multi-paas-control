import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { own } from '../../shared/checks.ts'
import { sentence } from '../data/format.ts'
import { useNodes } from '../data/nodes.ts'
import { useRecord, useRecordCheck, type RecordFilters } from '../data/record.ts'
import { ErrorBox, More, Notice, Skeleton } from '../ui/basics.tsx'
import { OutcomeBadge } from '../ui/Badge.tsx'
import { Boundary } from '../ui/Boundary.tsx'
import { Time } from '../ui/Time.tsx'
import { useNodeContext } from './node/Node.tsx'

const KINDS: Record<string, string> = {
  'auth.login': 'Sign-in', 'auth.logout': 'Sign-out', 'auth.register': 'New passkey', 'action.confirmed': 'Action', 'text.read': 'Text read',
  'call.started': 'Call started', 'call.ended': 'Call ended', 'view.on': 'Call view on', 'view.off': 'Call view off', 'node.checked': 'Check',
}
const KEYS = ['node', 'client', 'person', 'kind'] as const

function Check() {
  const check = useRecordCheck()
  return (
    <div className="check">
      <button type="button" disabled={check.isPending} onClick={() => check.mutate()}>
        {check.isPending ? 'Checking…' : 'Check that nothing was changed'}
      </button>
      {check.error ? <ErrorBox error={check.error} onRetry={() => check.mutate()} /> : null}
      {check.data ? (
        check.data.ok
          ? <Notice tone="good"><strong>Nothing was changed.</strong> All {check.data.lines} lines are as they were written.</Notice>
          : <Notice tone="bad"><strong>The record was changed.</strong> The chain breaks at line {check.data.broken_at}, of {check.data.lines}.</Notice>
      ) : null}
    </div>
  )
}

function Filters({ params, apply }: { params: URLSearchParams; apply: (next: Record<string, string>) => void }) {
  const nodes = useNodes()
  const [person, setPerson] = useState(params.get('person') ?? '')
  const [kind, setKind] = useState(params.get('kind') ?? '')
  const current = Object.fromEntries(KEYS.map((key) => [key, params.get(key) ?? '']))
  const typed = () => ({ ...current, person: person.trim(), kind: kind.trim() })
  const submit = (event: FormEvent) => { event.preventDefault(); apply(typed()) }
  const clients = [...new Map(nodes.data?.map((n) => [n.client_id, n.client_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  return (
    <form autoComplete="off" className="filters" onSubmit={submit} aria-label="Filter the record">
      <label><span>Node</span>
        <select value={current.node} onChange={(e) => apply({ ...typed(), node: e.target.value })}>
          <option value="">Any</option>
          {nodes.data?.map((n) => <option key={n.id} value={n.id}>{n.client_name}, {n.label}</option>)}
        </select>
      </label>
      <label><span>Client</span>
        <select value={current.client} onChange={(e) => apply({ ...typed(), client: e.target.value })}>
          <option value="">Any</option>
          {clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <label><span>Person</span><input value={person} onChange={(e) => setPerson(e.target.value)} placeholder="Anyone" /></label>
      <label><span>Kind</span>
        <input value={kind} list="kinds" onChange={(e) => setKind(e.target.value)} placeholder="Any" />
        <datalist id="kinds">{Object.entries(KINDS).map(([kind, words]) => <option key={kind} value={kind}>{words}</option>)}</datalist>
      </label>
      <button type="submit">Filter</button>
    </form>
  )
}

function Lines({ filters, showNode }: { filters: RecordFilters; showNode: boolean }) {
  const record = useRecord(filters)
  const lines = record.data?.pages.flatMap((page) => page.lines)
  return (
    <>
      {record.error ? <ErrorBox error={record.error} onRetry={() => void (lines ? record.fetchNextPage() : record.refetch())} /> : null}
      {record.isPending ? <Skeleton rows={8} /> : null}
      {lines && !lines.length ? <p className="empty">No lines match.</p> : null}
      {lines?.length ? (
        <table className="list record">
          <thead><tr><th>What</th><th>Who</th>{showNode ? <th>Node</th> : null}<th>Outcome</th><th>When</th></tr></thead>
          <tbody>
            {lines.map((line) => (
              <Boundary key={line.n} row={5} what={`Line ${line.n}`}><tr>
                <td className="title what">
                  {line.what}
                  <span className="sub">{line.reason ? `Reason: ${line.reason} · ` : ''}{own(KINDS, line.kind) ?? sentence(line.kind)} · line {line.n}</span>
                </td>
                <td data-label="Who">{line.person}</td>
                {showNode ? <td data-label="Node">{line.node_id ? <Link to={`/nodes/${line.node_id}`}>{line.node_label ?? line.node_id}</Link> : '—'}</td> : null}
                <td data-label="Outcome"><OutcomeBadge outcome={line.outcome} /></td>
                <td data-label="When"><Time at={line.at} /></td>
              </tr></Boundary>
            ))}
          </tbody>
        </table>
      ) : null}
      <More has={record.hasNextPage} busy={record.isFetchingNextPage} onMore={() => void record.fetchNextPage()} />
    </>
  )
}

export function RecordPage() {
  const [params, setParams] = useSearchParams()
  const filters: RecordFilters = Object.fromEntries(KEYS.flatMap((key) => (params.get(key) ? [[key, params.get(key)!]] : [])))
  return (
    <>
      <div className="head"><h1>Record</h1><p className="quiet">Who did what, newest first.</p></div>
      <Check />
      <Filters key={`${params.get('person')}|${params.get('kind')}`} params={params}
        apply={(next) => setParams(Object.fromEntries(Object.entries(next).filter(([, value]) => value)), { replace: true })} />
      <Lines filters={filters} showNode />
    </>
  )
}

export function NodeRecord() {
  const node = useNodeContext()
  return <section><Lines filters={{ node: node.id }} showNode={false} /></section>
}
