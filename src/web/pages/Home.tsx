import { Link } from 'react-router'
import type { Problem } from '../../shared/api.ts'
import { PROBLEM_STATES, useHome } from '../data/clients.ts'
import { worstFirst } from '../data/nodes.ts'
import { ErrorBox, Skeleton } from '../ui/basics.tsx'
import { StateBadge } from '../ui/Badge.tsx'
import { CallList } from '../ui/CallList.tsx'
import { Time } from '../ui/Time.tsx'

export function Home() {
  const home = useHome()
  const data = home.data
  const byClient = new Map<string, Problem[]>()
  for (const p of data?.problems ?? []) byClient.set(p.client_id, [...(byClient.get(p.client_id) ?? []), p])
  return (
    <>
      <div className="head"><h1>Home</h1><p className="quiet">What needs you. From the last answers: no node is asked.</p></div>
      {home.error ? <ErrorBox error={home.error} onRetry={() => void home.refetch()} /> : null}
      {home.isPending ? <Skeleton rows={8} /> : null}
      {data ? (
        <>
          {/* Open alerts and new requests go here, above the rest, when they exist. */}
          <section>
            <h2>Waiting for a person</h2>
            {data.waiting.length ? (
              <ul className="cards">
                {data.waiting.map((node) => (
                  <li key={node.id}>
                    <p><Link to={`/nodes/${node.id}/runs?status=waiting_for_approval`}><strong>{node.client_name}</strong>, {node.label}</Link>: {node.status!.counts.waiting} waiting</p>
                    <p className="quiet">
                      {node.status!.counts.oldest_waiting_at ? <>Oldest from <Time at={node.status!.counts.oldest_waiting_at} /> · </> : null}
                      {node.seen_at ? <>as answered <Time at={node.seen_at} /></> : null}
                    </p>
                  </li>
                ))}
              </ul>
            ) : <p className="empty">No run waits for a person.</p>}
          </section>
          <section>
            <h2>Nodes that need a look</h2>
            {data.nodes.length ? (
              <ul className="cards">
                {[...data.nodes].sort(worstFirst).map((node) => (
                  <li key={node.id}>
                    <p><Link to={`/nodes/${node.id}`}><strong>{node.client_name}</strong>, {node.label}</Link></p>
                    <p><StateBadge state={node.state} /> {node.why}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="empty">Every node was healthy when last asked.</p>}
          </section>
          <section>
            <h2>Clients with open problems</h2>
            {byClient.size ? (
              <ul className="cards">
                {[...byClient].map(([id, problems]) => (
                  <li key={id}>
                    <p><Link to={`/clients/${id}`}><strong>{problems[0]!.client_name}</strong></Link></p>
                    <ul className="done">
                      {problems.map((p) => <li key={p.id}>{p.title}<span className="sub">{PROBLEM_STATES[p.state]} · since <Time at={p.since} /></span></li>)}
                    </ul>
                  </li>
                ))}
              </ul>
            ) : <p className="empty">No open problem.</p>}
          </section>
          <section>
            <h2>Calls in the last 7 days</h2>
            {data.calls.length ? <CallList calls={data.calls} named /> : <p className="empty">No calls.</p>}
          </section>
        </>
      ) : null}
    </>
  )
}
