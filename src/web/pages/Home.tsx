import { Link } from 'react-router'
import type { Problem } from '../../shared/api.ts'
import { quote } from '../../shared/quote.ts'
import { PROBLEM_STATES, useHome } from '../data/clients.ts'
import { worstFirst } from '../data/nodes.ts'
import { useSession } from '../data/auth.ts'
import { KINDS, useSeen } from '../data/requests.ts'
import { Alerts } from '../ui/Alerts.tsx'
import { ErrorBox, Skeleton } from '../ui/basics.tsx'
import { StateBadge } from '../ui/Badge.tsx'
import { Boundary } from '../ui/Boundary.tsx'
import { CallList } from '../ui/CallList.tsx'
import { Payment } from '../ui/Payment.tsx'
import { Time } from '../ui/Time.tsx'
import { Skipped } from './Requests.tsx'

export function Home() {
  const home = useHome()
  const data = home.data
  const seen = useSeen()
  const owner = useSession().data?.person?.role === 'owner'
  const byClient = new Map<string, Problem[]>()
  for (const p of data?.problems ?? []) byClient.set(p.client_id, [...(byClient.get(p.client_id) ?? []), p])
  return (
    <>
      <div className="head"><h1>Home</h1><p className="quiet">What needs you. From the last answers: no node is asked.</p></div>
      {home.error ? <ErrorBox error={home.error} onRetry={() => void home.refetch()} /> : null}
      {home.isPending ? <Skeleton rows={8} /> : null}
      {/* Above the rest, and there also when the rest can't be loaded */}
      <Boundary what="Alerts"><Alerts /></Boundary>
      {data ? (
        <>
          {data.deletions?.length ? (
            <Boundary on={data}><section>
              <h2>Deleted by the site</h2>
              <p className="quiet">These customers are clients, so their nodes stay as they are. Ask the client what they want.</p>
              {seen.error ? <ErrorBox error={seen.error} /> : null}
              <ul className="cards">
                {data.deletions.map((d) => (
                  <li key={d.delete_id}>
                    <p><Link to={`/clients/${d.client.id}`}><strong>{d.client.name}</strong></Link>: {d.request_id ? <Link to={`/requests/${d.request_id}`}>one request</Link> : 'everything that the site had sent'}</p>
                    <p className="quiet">Deleted <Time at={d.at} /></p>
                    {owner ? <button type="button" disabled={seen.isPending} onClick={() => seen.mutate(d.delete_id)} aria-label={`Seen: ${d.client.name}`}>Seen</button> : null}
                  </li>
                ))}
              </ul>
              {data.deletions_more ? <p>There are more. They show here when you have ticked these off.</p> : null}
            </section></Boundary>
          ) : null}
          {data.requests ? (
            <Boundary on={data}><section>
              <h2>New requests from the site</h2>
              {data.requests.length ? (
                <ul className="cards">
                  {data.requests.map((r) => (
                    <li key={r.request_id}>
                      <p>{KINDS[r.kind]}. The customer wrote: <Link to={`/requests/${r.request_id}`} className="typed"><strong>{quote(r.company ?? r.contact_name ?? r.contact_email)}</strong></Link></p>
                      <p><Payment payment={r.payment} /></p>
                      <p className="quiet">Came <Time at={r.received_at} /></p>
                    </li>
                  ))}
                </ul>
              ) : data.requests_skipped ? null : <p className="empty">No new request.</p>}
              <Skipped count={data.requests_skipped} />
              {data.requests_more ? <p><Link to="/requests?state=received">There are more: see all new requests</Link></p> : null}
            </section></Boundary>
          ) : null}
          <Boundary on={data}><section>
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
          </section></Boundary>
          <Boundary on={data}><section>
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
          </section></Boundary>
          <Boundary on={data}><section>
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
          </section></Boundary>
          <Boundary on={data}><section>
            <h2>Calls in the last 7 days</h2>
            {data.calls.length ? <CallList calls={data.calls} named /> : <p className="empty">No calls.</p>}
          </section></Boundary>
        </>
      ) : null}
    </>
  )
}
