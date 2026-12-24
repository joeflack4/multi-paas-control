import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { NodeLine } from '../../shared/api.ts'
import { plainWords } from '../data/api.ts'
import { useSession } from '../data/auth.ts'
import { useNodes, useRefresh, worstFirst } from '../data/nodes.ts'
import { ErrorBox, Skeleton } from '../ui/basics.tsx'
import { Badge, StateBadge } from '../ui/Badge.tsx'
import { Boundary } from '../ui/Boundary.tsx'
import { Hint } from '../ui/Hint.tsx'
import { Cost } from '../ui/Cost.tsx'
import { Time } from '../ui/Time.tsx'

export function ConnectionWords({ node }: { node: NodeLine }) {
  const mode = node.state === 'switched_off' ? 'off' : node.status?.connection.mode
  if (mode === 'off') return <Badge tone="off" icon="pause">Off</Badge>
  if (mode === 'read') return <Badge tone="warn" icon="alert">Changes off</Badge>
  if (mode === 'full') return <>Full</>
  return <>—</>
}

function Row({ node }: { node: NodeLine }) {
  const refresh = useRefresh(node.id)
  // A switched off node tells nothing, so its old numbers aren't shown as today's.
  const status = node.state === 'switched_off' ? null : node.status
  return (
    <tr>
      <td className="title">
        <Link to={`/nodes/${node.id}`}>{node.client_name}</Link>
        <span className="sub">{node.label}{node.environment === 'test' && node.label.toLowerCase() !== 'test' ? ' · test' : ''} · {node.host}</span>
      </td>
      <td className="state" data-label="State">
        <StateBadge state={node.state} />
        {node.why ? <span className="sub">{node.why}</span> : null}
        <Hint node={node} />
        {refresh.asking ? <span className="sub" role="status">Asking the node… it may be waking up</span> : null}
        {refresh.error ? <span className="sub problem" role="alert">{plainWords(refresh.error)}</span> : null}
      </td>
      <td data-label="Version">{node.status?.version ?? '—'}</td>
      <td data-label="Cost today">{status ? <Cost used={status.today.usd} limit={status.today.usd_limit} /> : '—'}</td>
      <td data-label="Failed, 24 h" className="number">{status ? `${status.counts.failed_24h} of ${status.counts.runs_24h}` : '—'}</td>
      <td data-label="Waiting" className="number">{status ? status.counts.waiting : '—'}</td>
      <td data-label="Connection"><ConnectionWords node={node} /></td>
      <td data-label="Answered">{node.seen_at ? <Time at={node.seen_at} /> : 'Never'}</td>
      <td className="act">
        <button type="button" disabled={refresh.asking} onClick={refresh.check} aria-label={`Check now: ${node.client_name}, ${node.label}`}>
          {refresh.asking ? 'Asking…' : 'Check now'}
        </button>
      </td>
    </tr>
  )
}

export function Nodes() {
  const nodes = useNodes()
  const [params, setParams] = useSearchParams()
  // In the call view an address with a filter isn't kept: it could be an old one with another client's name
  const inView = !!useSession().data?.call_view
  const [typed, setTyped] = useState('')
  const text = inView ? typed : params.get('q') ?? ''
  const needle = text.trim().toLowerCase()
  const shown = nodes.data
    ?.filter((n) => [n.client_name, n.label, n.id, n.host, n.region, n.why, n.status?.version, n.state.replace('_', ' ')]
      .join(' ').toLowerCase().includes(needle))
    .sort(worstFirst)

  return (
    <>
      <div className="head">
        <h1>Nodes</h1>
        <input type="search" aria-label="Filter nodes" placeholder="Filter: client, host, version, state" value={text} autoComplete="off"
          onChange={(e) => inView ? setTyped(e.target.value) : setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })} />
      </div>
      {nodes.error ? <ErrorBox error={nodes.error} onRetry={() => void nodes.refetch()} /> : null}
      {nodes.isPending ? <Skeleton rows={7} /> : null}
      {shown && !shown.length ? <p className="empty">{needle ? 'No node matches the filter.' : 'There are no nodes yet.'}</p> : null}
      {shown?.length ? (
        <table className="list nodes">
          <thead>
            <tr>
              <th>Node</th><th>State</th><th>Version</th><th>Cost today</th><th>Failed, 24 h</th><th>Waiting</th><th>Connection</th><th>Answered</th>
              <th><span className="hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>{shown.map((node) => <Boundary key={node.id} row={9} what={`${node.client_name}, ${node.label}`} on={node}><Row node={node} /></Boundary>)}</tbody>
        </table>
      ) : null}
    </>
  )
}
