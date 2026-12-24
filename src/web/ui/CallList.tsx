import { Link } from 'react-router'
import type { Call } from '../../shared/api.ts'
import { OutcomeBadge } from './Badge.tsx'
import { Time } from './Time.tsx'

/** Calls, newest first, each with what was done during it. */
export function CallList({ calls, named = false }: { calls: Call[]; named?: boolean }) {
  return (
    <ul className="cards" aria-label="Calls">
      {calls.map((call) => (
        <li key={call.id}>
          <p>
            {named ? <><Link to={`/clients/${call.client_id}`}><strong>{call.client_name}</strong></Link> · </> : null}
            <strong>{call.ended_at ? call.outcome : 'Still going on'}</strong>
          </p>
          <p className="quiet"><Time at={call.started_at} /> · {call.person}{call.ended_at ? ` · ${Math.max(1, Math.round((Date.parse(call.ended_at) - Date.parse(call.started_at)) / 60_000))} min` : ''}</p>
          {call.left_to_do ? <p>Left to do: {call.left_to_do}</p> : null}
          {call.notes ? <p className="typed">{call.notes}</p> : null}
          <details>
            <summary>Done during the call ({call.done.length})</summary>
            {call.done.length ? (
              <ul className="done">
                {call.done.map((line) => (
                  <li key={line.n}>
                    <OutcomeBadge outcome={line.outcome} /> {line.what}
                    <span className="sub">{line.reason ? `Reason: ${line.reason} · ` : ''}<Time at={line.at} /></span>
                  </li>
                ))}
              </ul>
            ) : <p className="quiet">Nothing that goes in the record.</p>}
          </details>
        </li>
      ))}
    </ul>
  )
}
