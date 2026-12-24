import { useState } from 'react'
import { Link, useParams } from 'react-router'
import type { NodeLine, Person, Run } from '../../shared/api.ts'
import { useSession } from '../data/auth.ts'
import { chars, duration, reason, sentence, usd, whole } from '../data/format.ts'
import { can, useNode } from '../data/nodes.ts'
import { useRun } from '../data/runs.ts'
import { ActionDialog } from '../ui/ActionDialog.tsx'
import { ErrorBox, Facts, Skeleton } from '../ui/basics.tsx'
import { Badge, RunBadge } from '../ui/Badge.tsx'
import { ClientTime, Time } from '../ui/Time.tsx'
import { NodeBanners } from './node/Banners.tsx'

/** Why stopping isn't possible, or null. The server decides again in any case. */
function whyNot(node: NodeLine, person: Person | null | undefined): string | null {
  if (node.status?.connection.mode === 'read') return 'The client turned changes off at the node.'
  if (node.state === 'unreachable') return 'The node is unreachable.'
  if (person?.role === 'viewer') return 'Your role can only look.'
  return null
}

function Actions({ node, run }: { node: NodeLine; run: Run }) {
  const person = useSession().data?.person
  const [open, setOpen] = useState(false)
  const live = run.status === 'running' || run.status === 'waiting_for_approval'
  if (node.state === 'switched_off' || (!live && !open)) return null
  if (!can(node, 'stop')) return <p className="quiet">This node’s version can’t stop runs.</p>
  const why = run.stopping ? 'It was already asked to stop.' : whyNot(node, person)
  return (
    <div className="actions">
      {live ? <button type="button" className="danger" disabled={!!why} aria-describedby={why ? 'why-not' : undefined} onClick={() => setOpen(true)}>Stop this run</button> : null}
      {why && live ? <span id="why-not" className="quiet">{why}</span> : null}
      {open ? <ActionDialog action={{ type: 'run.stop', node_id: node.id, run_id: run.id }} onClose={() => setOpen(false)} /> : null}
    </div>
  )
}

function Step({ step }: { step: Run['steps'][number] }) {
  const lengths = [
    step.arguments_chars !== null ? chars('Arguments', step.arguments_chars) : null,
    step.result_chars !== null ? chars('Result', step.result_chars) : null,
    step.text_chars !== null ? chars('Text', step.text_chars) : null,
  ].filter(Boolean)
  const numbers = [
    step.tokens_in !== null || step.tokens_out !== null ? `${whole(step.tokens_in ?? 0)} tokens in, ${whole(step.tokens_out ?? 0)} out` : null,
    step.cost_usd !== null ? usd(step.cost_usd) : null,
    step.ms !== null ? duration(step.ms) : null,
  ].filter(Boolean)
  return (
    <li>
      <span className="n">{step.n}</span>
      <div>
        <p className="what">
          <strong>{sentence(step.kind)}</strong>
          {step.tool ? <code>{step.tool}</code> : null}
          {step.refused ? <Badge tone="bad" icon="cross">Refused{step.by ? ` by ${step.by}` : ''}</Badge> : null}
          {step.approved === true ? <Badge tone="good" icon="check">Approved{step.by ? ` by ${step.by}` : ''}</Badge> : null}
          {step.approved === false && !step.refused ? <Badge tone="bad" icon="cross">Not approved{step.by ? `, by ${step.by}` : ''}</Badge> : null}
          {step.error ? <Badge tone="bad" icon="alert">Error</Badge> : null}
          <span className="quiet when"><Time at={step.at} /></span>
        </p>
        {step.rule ? <p>Rule: {step.rule}</p> : null}
        {step.outcome ? <p>Outcome: {sentence(step.outcome)}</p> : null}
        {lengths.length ? <p className="quiet">{lengths.join(' · ')}</p> : null}
        {numbers.length ? <p className="quiet">{numbers.join(' · ')}</p> : null}
      </div>
    </li>
  )
}

function Body({ node, run }: { node: NodeLine; run: Run }) {
  const restricted = Object.entries(run.tools)
  return (
    <>
      <div className="statusline">
        <RunBadge status={run.status} stopping={run.stopping} />
        {run.reason_code ? <strong>{reason(run.reason_code)}</strong> : null}
        {run.waiting_for ? <span>A person has to decide about <code>{run.waiting_for}</code></span> : null}
      </div>
      <Actions node={node} run={run} />
      {run.approval ? (
        <section className="box">
          <h2>Waiting for approval</h2>
          <p><strong>{run.approval.title}</strong> · tool <code>{run.approval.tool}</code></p>
          <p className="quiet">
            {chars('Arguments', run.approval.arguments_chars)}
            {run.approval.evidence.length ? ` · ${run.approval.evidence.filter((e) => e.ok).length} of ${run.approval.evidence.length} checks passed` : ''}
          </p>
        </section>
      ) : null}
      <Facts items={[
        ['Agent', `${run.agent} ${run.agent_version}`],
        ['Model', run.model],
        ['Company', run.org_id],
        ['User', run.user_id],
        ['Started', <><Time at={run.created_at} /><ClientTime at={run.created_at} zone={node.time_zone} /></>],
        ['Ended', run.ended_at ? <Time at={run.ended_at} /> : 'Not yet'],
        ['Took', run.ended_at ? duration(Date.parse(run.ended_at) - Date.parse(run.created_at)) : '—'],
        ['Cost', usd(run.cost_usd)],
        ['Tokens', `${whole(run.tokens_in)} in, ${whole(run.tokens_out)} out`],
        ['Model calls', run.model_calls],
        ['Outcome', run.outcome ? sentence(run.outcome) : '—'],
        ['Confirmed', run.confirmed === null ? '—' : run.confirmed ? 'Yes' : 'No'],
        ['Text', <>{chars('Message', run.message_chars)}{run.answer_chars !== null ? <span className="sub">{chars('Answer', run.answer_chars)}</span> : null}</>],
        ['Tools made stricter', restricted.length ? restricted.map(([tool, mode]) => `${tool}: ${mode}`).join(', ') : 'None'],
        ['Run id', <code>{run.id}</code>],
        ['Request id', <code>{run.request_id}</code>],
      ]} />
      <h2>Step by step</h2>
      {run.steps.length ? <ol className="steps">{run.steps.map((step) => <Step key={step.n} step={step} />)}</ol> : <p className="empty">No steps yet.</p>}
    </>
  )
}

export function RunPage() {
  const { node: nodeId = '', run: runId = '' } = useParams()
  const node = useNode(nodeId)
  const off = node.data?.state === 'switched_off'
  const run = useRun(nodeId, runId, !!node.data && !off)
  const error = node.error ?? run.error
  return (
    <>
      <p className="crumbs">
        <Link to="/nodes">Nodes</Link> / <Link to={`/nodes/${nodeId}`}>{node.data?.client_name ?? nodeId}</Link> / <Link to={`/nodes/${nodeId}/runs`}>Runs</Link> /
      </p>
      <div className="head"><h1>Run <code>{runId.slice(0, 8)}</code></h1></div>
      {error ? <ErrorBox error={error} onRetry={() => { void node.refetch(); if (node.data && !off) void run.refetch() }} /> : null}
      {node.data ? <NodeBanners node={node.data} /> : null}
      {!error && !off && (node.isPending || run.isPending) ? <><p role="status">Asking the node… it may be waking up</p><Skeleton rows={8} /></> : null}
      {node.data && !off && run.data ? <Body node={node.data} run={run.data} /> : null}
    </>
  )
}
