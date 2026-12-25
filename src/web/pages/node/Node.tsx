import { useEffect, useRef } from 'react'
import { Link, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router'
import type { NodeLine } from '../../../shared/api.ts'
import { named } from '../../../shared/quote.ts'
import { sentence, whole } from '../../data/format.ts'
import { useNode, useRefresh } from '../../data/nodes.ts'
import { Mark, useHidden } from '../../data/view.tsx'
import { Alerts } from '../../ui/Alerts.tsx'
import { ErrorBox, Facts, Skeleton } from '../../ui/basics.tsx'
import { Badge, StateBadge } from '../../ui/Badge.tsx'
import { Boundary } from '../../ui/Boundary.tsx'
import { CallControls } from '../../ui/Calls.tsx'
import { Cost } from '../../ui/Cost.tsx'
import { Hint } from '../../ui/Hint.tsx'
import { Says } from '../../ui/Says.tsx'
import { Time } from '../../ui/Time.tsx'
import { ConnectionWords } from '../Nodes.tsx'
import { NodeBanners } from './Banners.tsx'

// A new tab is a line here and a route in app.tsx.
const TABS = [
  { to: '.', label: 'Overview', end: true },
  { to: 'runs', label: 'Runs', end: false },
  { to: 'charts', label: 'Charts', end: false },
  { to: 'agents', label: 'Agents and tools', end: false },
  { to: 'limits', label: 'Limits and cost', end: false },
  { to: 'record', label: 'Record', end: false },
]

export const useNodeContext = () => useOutletContext<NodeLine>()

/** Once when a page about a node is opened, if its answer is older than a minute. The old answer stays meanwhile. */
export function useFreshNode(node: NodeLine | undefined, check: () => void) {
  const asked = useRef<string | null>(null)
  useEffect(() => {
    if (!node || asked.current === node.id) return
    asked.current = node.id
    const last = Math.max(Date.parse(node.seen_at ?? '') || 0, Date.parse(node.tried_at ?? '') || 0)
    if (Date.now() - last > 60_000) check()
  }, [node?.id])
}

function Top({ node }: { node: NodeLine }) {
  const refresh = useRefresh(node.id)
  const status = node.state === 'switched_off' ? null : node.status
  const hidden = useHidden(node)
  useFreshNode(node, refresh.check)

  return (
    <section className="top" aria-label="State of the node">
      <div className="statusline">
        <StateBadge state={node.state} />
        {node.why ? <span>{node.why}</span> : null}
        <span className="age">
          <span>{node.seen_at ? <>Answered <Time at={node.seen_at} /></> : 'Never answered'}</span>
          <button type="button" onClick={refresh.check} disabled={refresh.asking}>Check now</button>
        </span>
      </div>
      <Hint node={node} />
      {/* Always here, so that asking moves nothing. */}
      <p className="asking" role="status">{refresh.asking ? 'Asking the node… it may be waking up' : ''}</p>
      {refresh.error ? <ErrorBox error={refresh.error} onRetry={refresh.check} title="Check failed." /> : null}
      <NodeBanners node={node} />
      {status ? (
        <>
          <ul className="services" aria-label="Services">
            {status.services.map((service) => (
              <li key={service.name}>
                <span><strong>{named(service.name)}</strong> <span className="quiet">{service.kind}</span></span>
                <Badge tone={service.health === 'healthy' ? 'good' : service.health === 'unhealthy' ? 'bad' : 'off'}
                  icon={service.health === 'healthy' ? 'check' : service.health === 'unhealthy' ? 'cross' : 'question'}>
                  {sentence(service.health)}
                </Badge>
                {service.detail ? <span className="sub"><Says>{service.detail}</Says></span> : null}
              </li>
            ))}
          </ul>
          <Facts items={[
            ['Cost today', <><Cost used={status.today.usd} limit={status.today.usd_limit} />
              <Mark show={hidden('cost_total') || hidden('limit')} words={hidden('cost_total') ? undefined : 'limit hidden from the client'} /></>],
            ['Failed, 24 h', `${whole(status.counts.failed_24h)} of ${whole(status.counts.runs_24h)}`],
            ['Waiting for a person', <>{status.counts.waiting}{status.counts.oldest_waiting_at ? <span className="sub">oldest from <Time at={status.counts.oldest_waiting_at} /></span> : null}</>],
            ['Running', status.counts.running],
            ['Connection', <ConnectionWords node={node} />],
            ['Version', <>{status.version}{status.deployed_at ? <span className="sub">deployed <Time at={status.deployed_at} /></span> : null}</>],
            ['Model', status.model],
            ['Database', node.database],
          ]} />
        </>
      ) : null}
    </section>
  )
}

export function NodePage() {
  const { node: id = '' } = useParams()
  const { pathname } = useLocation()
  const node = useNode(id)
  return (
    <>
      <p className="crumbs"><Link to="/nodes">Nodes</Link> /</p>
      {node.data ? (
        <>
          <div className="head">
            <h1>{node.data.client_name}</h1>
            <p className="quiet">
              {node.data.label} · {node.data.environment} · {node.data.host}{node.data.region ? `, ${node.data.region}` : ''}
            </p>
          </div>
          <CallControls clientId={node.data.client_id} clientName={node.data.client_name} nodeId={node.data.id} />
          <Boundary what="Alerts"><Alerts client={node.data.client_id} node={node.data.id} /></Boundary>
          <Boundary what="The state of the node" on={node.data}><Top key={id} node={node.data} /></Boundary>
          <nav className="tabs" aria-label="Parts of this node">
            {TABS.map((tab) => <NavLink key={tab.to} to={tab.to} end={tab.end}>{tab.label}</NavLink>)}
          </nav>
          <Boundary on={`${pathname} ${node.dataUpdatedAt}`}><Outlet context={node.data} /></Boundary>
        </>
      ) : null}
      {node.isPending ? <Skeleton rows={6} /> : null}
      {node.error ? <ErrorBox error={node.error} onRetry={() => void node.refetch()} /> : null}
    </>
  )
}
