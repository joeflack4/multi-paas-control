import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useSession } from '../data/auth.ts'
import { CONNECTIONS, DATABASES, useSetups, useStartSetup } from '../data/setups.ts'
import { ErrorBox, Skeleton } from '../ui/basics.tsx'
import { Badge } from '../ui/Badge.tsx'
import { Time } from '../ui/Time.tsx'

export function Choices({ of }: { of: Record<string, string> }) {
  return <>{Object.entries(of).map(([id, words]) => <option key={id} value={id}>{words}</option>)}</>
}

/** For one client, or with a choice of clients. */
export function StartSetup({ clientId, requestId }: { clientId?: string; requestId?: string }) {
  const start = useStartSetup()
  const go = useNavigate()
  const clients = useSetups(!clientId).data?.clients ?? []
  const [client, setClient] = useState(clientId ?? '')
  const [connection, setConnection] = useState('')
  const [database, setDatabase] = useState('neon')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    start.mutate({ client_id: client, request_id: requestId ?? null, connection, database }, { onSuccess: (setup) => void go(`/setups/${setup.id}`) })
  }
  return (
    <form autoComplete="off" className="filters" onSubmit={submit} aria-label="Start a setup">
      {clientId ? null : (
        <label><span>Client</span><select value={client} onChange={(e) => setClient(e.target.value)}><option value="">Choose…</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      )}
      <label><span>Connection, as agreed</span><select value={connection} onChange={(e) => setConnection(e.target.value)}><option value="">Choose…</option><Choices of={CONNECTIONS} /></select></label>
      <label><span>Database</span><select value={database} onChange={(e) => setDatabase(e.target.value)}><Choices of={DATABASES} /></select></label>
      <button type="submit" disabled={!client || !connection || start.isPending}>{start.isPending ? 'Starting…' : 'Start a setup'}</button>
      {start.error ? <ErrorBox error={start.error} /> : null}
    </form>
  )
}

export function Setups() {
  const setups = useSetups()
  const owner = useSession().data?.person?.role === 'owner'
  return (
    <>
      <div className="head"><h1>Setups</h1><p className="quiet">What it takes to bring a node to life.</p></div>
      {owner ? <StartSetup /> : null}
      {setups.error ? <ErrorBox error={setups.error} onRetry={() => void setups.refetch()} /> : null}
      {setups.isPending ? <Skeleton rows={4} /> : null}
      {setups.data && !setups.data.setups.length ? <p className="empty">No setups yet. Start one here, or from a request.</p> : null}
      {setups.data?.setups.length ? (
        <table className="list record">
          <thead><tr><th>Client</th><th>State</th><th>Next</th><th>Node</th><th>Started</th></tr></thead>
          <tbody>
            {setups.data.setups.map((s) => (
              <tr key={s.id}>
                <td className="title"><Link to={`/setups/${s.id}`}>{s.client.name}</Link></td>
                <td data-label="State">{s.finished_at ? <Badge tone="good" icon="check">Finished</Badge> : <Badge tone="info" icon="dot">{s.done} of {s.steps_total} steps</Badge>}</td>
                <td data-label="Next">{s.finished_at ? '—' : s.next ?? '—'}</td>
                <td data-label="Node">{s.node_id ? <Link to={`/nodes/${s.node_id}`}>{s.node_id}</Link> : '—'}</td>
                <td data-label="Started"><Time at={s.created_at} /><span className="sub">by {s.created_by}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  )
}
