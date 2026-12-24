/** The first two minutes of a call, from top to bottom (docs/plan.md). "Is it up?" is above, in the node's top part. */
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { NodeLine, Overview as Data, Part, TimelineLine } from '../../../shared/api.ts'
import { own } from '../../../shared/checks.ts'
import { named, quote } from '../../../shared/quote.ts'
import { unusualChange } from '../../../shared/unusual.ts'
import { useSession } from '../../data/auth.ts'
import { duration, reason, sentence, whole } from '../../data/format.ts'
import { LIMITS } from '../../data/limits.ts'
import { blocked } from '../../data/may.ts'
import { useOverview } from '../../data/call.ts'
import { can } from '../../data/nodes.ts'
import { Mark, useLimitHidden } from '../../data/view.tsx'
import { ErrorBox, Facts, Skeleton } from '../../ui/basics.tsx'
import { OutcomeBadge } from '../../ui/Badge.tsx'
import { Boundary } from '../../ui/Boundary.tsx'
import { Says } from '../../ui/Says.tsx'
import { ClientTime, Time, useNow } from '../../ui/Time.tsx'
import { ClientSummary, FindFault } from './CallTools.tsx'
import { useNodeContext } from './Node.tsx'
import { NoRuns } from './Runs.tsx'
import { ViewSection } from './ViewSection.tsx'

const WHY: Record<string, string> = {
  unreachable: 'The node didn’t answer.', switched_off: 'The client switched this node off.', unsupported: 'This node’s version can’t tell.',
}

/** So that a fault while it's drawn stays in its own part. */
const Inside = <T,>({ of, show }: { of: T; show: (value: T) => ReactNode }) => show(of)

/** A part of the overview: its title, and either what it holds or why it can't be told. */
function Section<T>({ title, part, more, children }: { title: string; part?: Part<T>; more?: ReactNode; children: (value: T) => ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="sectionhead"><h2>{title}</h2>{more}</div>
      {!part ? <Skeleton rows={2} /> : part.ok ? <Boundary on={part}><Inside of={part.value} show={children} /></Boundary> : <p className="empty">{own(WHY, part.why) ?? 'This couldn’t be read.'}</p>}
    </section>
  )
}

function Reaches({ node }: { node: NodeLine }) {
  const status = node.state === 'switched_off' ? null : node.status
  const last = status?.counts.last_run_at
  const refused = status?.app_refused_24h
  return (
    <section aria-label="Does the client’s app reach it?">
      <h2>Does the client’s app reach it?</h2>
      {last || refused ? (
        <Facts items={[
          ...(last ? [['Last run started', <><Time at={last} /><ClientTime at={last} zone={node.time_zone} /></>] as [string, ReactNode]] : []),
          ...(refused ? [['Refused requests, 24 h', refused.wrong_key + refused.too_many + refused.invalid
            ? <>{whole(refused.wrong_key + refused.too_many + refused.invalid)}<span className="sub">{refused.wrong_key} wrong key · {refused.too_many} too many · {refused.invalid} not valid</span></>
            : 'None'] as [string, ReactNode]] : []),
        ]} />
      ) : <p className="empty">{status ? 'This node’s version doesn’t say when the last run started, or what it refused.' : 'Not known while the node gives no answer.'}</p>}
    </section>
  )
}

/** The node's own words are quoted. What Control did is in ours. */
function Line({ line, zone }: { line: TimelineLine; zone: string | null }) {
  const node = line.from === 'node'
  return (
    <li>
      <span className="when"><Time at={line.at} /><ClientTime at={line.at} zone={zone} /></span>
      <div>
        <p>{node ? <Says>{line.what}</Says> : <strong>{line.what}</strong>}{line.before !== null && line.after !== null ? <span className="quiet"> {node ? named(line.before) : line.before} → {node ? named(line.after) : line.after}</span> : null}
          {line.outcome && line.outcome !== 'ok' ? <> <OutcomeBadge outcome={line.outcome} /></> : null}</p>
        <p className="quiet">{node ? named(line.by) : line.by} · {line.via === 'client' ? 'at the client' : line.via === 'control' ? 'from Control' : 'the node itself'}{line.reason ? ` · ${node ? `Why, it says: ${quote(line.reason)}` : line.reason}` : ''}</p>
      </div>
    </li>
  )
}

function Changed({ node, data }: { node: NodeLine; data: Data | undefined }) {
  const timeline = data?.timeline
  const lines = timeline?.lines ?? []
  return (
    <section aria-label="What changed?">
      <h2>What changed?</h2>
      {!timeline ? <Skeleton rows={3} /> : null}
      {timeline && !timeline.node.ok ? <p className="quiet">{own(WHY, timeline.node.why) ?? 'The node’s changes couldn’t be read.'} Only what was done from Control is shown.</p> : null}
      {timeline && !lines.length ? <p className="empty">No changes are known.</p> : null}
      {lines.length ? (
        <ul className="timeline">
          {lines.slice(0, 6).map((line, i) => <Line key={i} line={line} zone={node.time_zone} />)}
        </ul>
      ) : null}
      {lines.length > 6 ? (
        <details>
          <summary>{lines.length - 6} older</summary>
          <ul className="timeline">{lines.slice(6).map((line, i) => <Line key={i} line={line} zone={node.time_zone} />)}</ul>
        </details>
      ) : null}
    </section>
  )
}

function Waited({ since }: { since: string }) {
  const now = useNow()
  return <>{duration(Math.max(0, Math.round((now - Date.parse(since)) / 60_000)) * 60_000).replace(/ 0 s$/, '')}</>
}

/** Links to what can be done at this node. What can't be done now says why, and isn't a link. */
function CanDo({ node }: { node: NodeLine }) {
  const person = useSession().data?.person
  const status = node.state === 'switched_off' ? null : node.status
  const running = status && !status.counts.running ? 'No run is working.' : null
  const waiting = status && !status.counts.waiting ? 'Nothing is waiting.' : null
  const resume = status && !status.pauses.some((p) => p.via === 'control')
    ? (status.pauses.length ? 'Only the client can resume what the client paused.' : 'Nothing is paused.') : null
  const text = node.state === 'switched_off' ? 'The client switched this node off.' : !can(node, 'text') ? 'This node’s version can’t show text.'
    : !person?.may_read_text ? 'You haven’t been allowed to read text.' : status && !status.connection.text ? 'The client doesn’t allow it. Open a run to see what to ask them.' : null
  const decide = blocked(node, person, 'decide', 'helper') ?? waiting ?? (!person?.may_decide ? 'You haven’t been allowed to approve or refuse.'
    : status && status.connection.decisions !== true ? 'The client doesn’t allow it. Open a run to see what to ask them.' : null)
  // A reason that only needs words with the client still leads to the page that has them
  const items: [string, string, string | null, boolean?][] = [
    ['Stop a working run', 'runs?status=running', blocked(node, person, 'stop', 'helper') ?? running],
    ['Stop a waiting run', 'runs?status=waiting_for_approval', blocked(node, person, 'stop', 'helper') ?? waiting],
    ['Approve or refuse what waits', 'runs?status=waiting_for_approval', decide, !!decide?.includes('Open a run')],
    ['Try a failed run again', 'runs?status=failed', blocked(node, person, 'retry', 'owner')],
    ['Pause an agent', 'agents', blocked(node, person, 'pause', 'helper')],
    ['Make a tool stricter', 'agents', blocked(node, person, 'tools', 'helper')],
    ['Resume what is paused', 'agents', blocked(node, person, 'pause', 'owner') ?? resume],
    ['Change a limit', 'limits', blocked(node, person, 'set_limits', 'owner')],
    ['Look at a run’s text', 'runs', text, !!text?.includes('Open a run')],
  ]
  return (
    <section aria-label="What can I do now?">
      <h2>What can I do now?</h2>
      <ul>
        {items.map(([words, to, why, link]) => (
          <li key={words}>
            {why && !link ? <span aria-disabled="true">{words}</span> : <Link to={to}>{words}</Link>}
            {why ? <span className="quiet"> · {why}</span> : null}
          </li>
        ))}
        <li><Link to="record">See what was done from Control</Link></li>
      </ul>
    </section>
  )
}

export function Overview() {
  const node = useNodeContext()
  const overview = useOverview(node.id)
  const data = overview.data
  const limitHidden = useLimitHidden(node)
  const off = node.state === 'switched_off'
  const gone = node.state === 'unreachable'
  return (
    <>
      <Boundary what="Find the fault"><FindFault key={node.id} node={node} /></Boundary>
      {overview.error ? <ErrorBox error={overview.error} onRetry={() => void overview.refetch()} /> : null}
      <Boundary on={node}><Reaches node={node} /></Boundary>
      <Boundary on={data}><Changed node={node} data={data} /></Boundary>
      {gone ? <p className="empty">Runs can’t be read while the node doesn’t answer. Press “Check now” to try again.</p> : off || !can(node, 'runs') ? <NoRuns node={node} /> : (
        <>
          <Section title="Failures, last 24 hours" part={data?.failures} more={<Link to="runs?status=failed&time=24h">All of these</Link>}>
            {({ groups, total, more }) => groups.length ? (
              <>
                <p>{more ? 'At least ' : ''}{whole(total)} failed.</p>
                <table className="list runs failures" aria-label="Failures by reason">
                  <thead><tr><th>Why</th><th>Runs</th><th>Began</th><th>Newest</th></tr></thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={g.reason_code}>
                        <td className="title"><Link to={`runs?status=failed&reason_code=${encodeURIComponent(g.reason_code)}&time=24h`}>{reason(g.reason_code)}</Link></td>
                        <td data-label="Runs" className="number">{whole(g.count)}</td>
                        <td data-label="Began"><Time at={g.began_at} /><ClientTime at={g.began_at} zone={node.time_zone} /></td>
                        <td data-label="Newest"><Link to={`runs/${g.latest_run}`}><code>{g.latest_run.slice(0, 8)}</code></Link> <Time at={g.latest_at} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : <p className="empty">No failed runs in the last 24 hours.</p>}
          </Section>
          <Section title="What is unusual" part={data?.unusual} more={<Link to="charts">Charts</Link>}>
            {(unusual) => unusual.length ? (
              <ul className="unusual">
                {unusual.map((u) => (
                  <li key={u.metric + (u.since?.at ?? '')}>
                    <strong>{unusualChange(u)}</strong>{' '}
                    {u.since ? <>since {u.since.kind === 'version' ? 'the update' : `the ${sentence(u.since.kind).toLowerCase()} change`} <Time at={u.since.at} /></> : 'this week, against the week before'}
                  </li>
                ))}
              </ul>
            ) : <p className="empty">Nothing unusual against the week before: refusals, failures, time and cost.</p>}
          </Section>
          <section aria-label="Which run does the client mean?">
            <h2>Which run does the client mean?</h2>
            <p><Link to="runs">Find a run</Link> by user, request id, run id or time.</p>
          </section>
          <Section title="Waiting for a person" part={data?.waiting} more={<Link to="runs?status=waiting_for_approval">All of these</Link>}>
            {(waiting) => waiting.length ? (
              <table className="list runs" aria-label="Waiting for a person">
                <thead><tr><th>Run</th><th>Waits to</th><th>Agent</th><th>For</th></tr></thead>
                <tbody>
                  {waiting.slice(0, 5).map((w) => (
                    <tr key={w.id}>
                      <td className="title"><Link to={`runs/${w.id}`}><code>{w.id.slice(0, 8)}</code></Link></td>
                      <td data-label="Waits to">{w.tool ? <>Approve <code>{w.tool}</code></> : '—'}</td>
                      <td data-label="Agent">{named(w.agent)}</td>
                      <td data-label="For"><Waited since={w.since} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="empty">Nothing is waiting.</p>}
          </Section>
        </>
      )}
      {off || gone ? null : (
        <Section title="Limits and cost" part={data?.limits}>
          {(limits) => (
            <Facts items={limits.map((l) => {
              const [label, format] = own(LIMITS, l.name) ?? [l.name, whole]
              const share = l.used === null || l.value <= 0 ? 0 : l.used / l.value
              return [label, <>
                {l.used === null ? `At most ${format(l.value)}` : `${format(l.used)} of ${format(l.value)}`}
                {share >= 0.8 ? <span className="sub problem">{share >= 1 ? 'This limit is reached' : 'Close to this limit'}</span> : null}
                <Mark show={limitHidden(l.name)} />
              </>]
            })} />
          )}
        </Section>
      )}
      <Boundary on={node}><CanDo node={node} /></Boundary>
      <Boundary what="What the client sees" on={node}><ViewSection key={`view-${node.id}`} node={node} /></Boundary>
      <ClientSummary key={`summary-${node.id}`} node={node} />
    </>
  )
}
