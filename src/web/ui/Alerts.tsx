import { Link } from 'react-router'
import type { Alert } from '../../shared/api.ts'
import { useAlerts, useMarkSeen } from '../data/alerts.ts'
import { useSession } from '../data/auth.ts'
import { ErrorBox, Notice, Skeleton } from './basics.tsx'
import { Badge } from './Badge.tsx'
import { Time } from './Time.tsx'

const LOOK: Record<Alert['kind'], string> = {
  down: 'Look at the node', failures: 'Look at the failed runs', limit: 'Look at the limits', approval: 'Look at the waiting runs', payment: 'Look at the client’s payments',
}

function Card({ alert, writer }: { alert: Alert; writer: boolean }) {
  const seen = useMarkSeen()
  const who = `${alert.client_name}${alert.node_label ? `, ${alert.node_label}` : ''}`
  return (
    <li className={`alert ${alert.level}`}>
      <p>
        <Badge tone={alert.level === 'bad' ? 'bad' : 'warn'} icon={alert.level === 'bad' ? 'cross' : 'alert'}>{alert.level === 'bad' ? 'Problem' : 'Warning'}</Badge>{' '}
        <strong>{alert.title}</strong>
      </p>
      <p><Link to={`/clients/${alert.client_id}`}>{alert.client_name}</Link>{alert.node_label ? `, ${alert.node_label}` : ''}: {alert.detail}</p>
      <p className="quiet">Since <Time at={alert.since} />{alert.came_back ? ` · came back ${alert.came_back === 1 ? 'once' : `${alert.came_back} times`}` : ''}</p>
      <p className="quiet">{alert.sure}. Last word <Time at={alert.known_at} /></p>
      {alert.cant_check ? <p className="quiet">{alert.cant_check}.</p> : null}
      {seen.error ? <ErrorBox error={seen.error} /> : null}
      <p className="row">
        <Link to={alert.to}>{LOOK[alert.kind]}</Link>
        {alert.seen ? <span className="quiet">Seen by {alert.seen.by} <Time at={alert.seen.at} /></span>
          : writer ? <button type="button" disabled={seen.isPending} onClick={() => seen.mutate(alert)} aria-label={`Mark as seen: ${alert.title}, ${who}`}>Mark as seen</button> : null}
      </p>
    </li>
  )
}

/** The open alerts, of everybody or of one client or node, and what closed by itself lately. On a client's or node's page only if there's one. */
export function Alerts({ client, node }: { client?: string; node?: string }) {
  const alerts = useAlerts(client, node)
  const role = useSession().data?.person?.role
  const writer = role === 'owner' || role === 'helper'
  const { open = [], closed = [], unchecked = [], open_total = 0 } = alerts.data ?? {}
  if ((client || node) && !alerts.error && !open.length && !closed.length && !unchecked.length) return null
  return (
    <section aria-label="Alerts">
      <h2>Alerts</h2>
      {alerts.error ? <ErrorBox error={alerts.error} onRetry={() => void alerts.refetch()} /> : null}
      {alerts.isPending ? <Skeleton rows={2} /> : null}
      {alerts.data ? (
        <>
          {unchecked.length ? (
            <Notice tone="warn">
              Couldn’t be checked just now, so alerts may be missing or old: {unchecked.map((u) => `${u.client_name}${u.node_label ? `, ${u.node_label}` : ''}`).join('; ')}.
            </Notice>
          ) : null}
          {open.length ? <ul className="cards" aria-label="Open alerts">{open.map((a) => <Card key={a.id} alert={a} writer={writer} />)}</ul>
            : <p className="empty">{unchecked.length ? 'No open alert among what could be checked.' : 'No open alert.'}</p>}
          {open_total > open.length ? <p>{open_total - open.length} more open alerts aren’t shown. They are on the client’s and node’s pages.</p> : null}
          {closed.length ? (
            <details>
              <summary>Closed by themselves in the last 7 days ({closed.length})</summary>
              <ul className="closed" aria-label="Closed alerts">
                {closed.map((a) => (
                  <li key={a.id}>
                    <strong>{a.title}</strong> · <Link to={a.to}>{a.client_name}{a.node_label ? `, ${a.node_label}` : ''}</Link>
                    <span className="sub">Closed <Time at={a.closed!.at} />: {a.closed!.why}{a.seen ? `. Seen by ${a.seen.by}` : ''}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <p className="quiet">From what each node and the site last said. Control asks no node by itself, so one that nobody asked may have changed.</p>
        </>
      ) : null}
    </section>
  )
}
