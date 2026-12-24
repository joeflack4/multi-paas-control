import { useState } from 'react'
import { Link, useParams } from 'react-router'
import type { NodeLine, Run, RunText } from '../../shared/api.ts'
import { named, quote } from '../../shared/quote.ts'
import { chars, duration, reason, sentence, usd, whole } from '../data/format.ts'
import { useNode, useRefresh } from '../data/nodes.ts'
import { Mark, useHidden } from '../data/view.tsx'
import { useRun } from '../data/runs.ts'
import { ErrorBox, Facts, Skeleton } from '../ui/basics.tsx'
import { Badge, RunBadge } from '../ui/Badge.tsx'
import { Says } from '../ui/Says.tsx'
import { ClientTime, Time } from '../ui/Time.tsx'
import { NodeBanners } from './node/Banners.tsx'
import { useFreshNode } from './node/Node.tsx'
import { RunActions } from './RunActions.tsx'
import { TextLook, UsersText } from './RunText.tsx'

function Step({ step, words }: { step: Run['steps'][number]; words: RunText['steps'][number] | undefined }) {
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
          {step.refused ? <Badge tone="bad" icon="cross">Refused{step.by ? ` by ${named(step.by)}` : ''}</Badge> : null}
          {step.approved === true ? <Badge tone="good" icon="check">Approved{step.by ? ` by ${named(step.by)}` : ''}</Badge> : null}
          {step.approved === false && !step.refused ? <Badge tone="bad" icon="cross">Not approved{step.by ? `, by ${named(step.by)}` : ''}</Badge> : null}
          {step.error ? <Badge tone="bad" icon="alert">Error</Badge> : null}
          <span className="quiet when"><Time at={step.at} /></span>
        </p>
        {step.rule ? <p><Says words="The rule, as the node says">{step.rule}</Says></p> : null}
        {step.outcome ? <p>Outcome: {named(sentence(step.outcome))}</p> : null}
        {lengths.length ? <p className="quiet">{lengths.join(' · ')}</p> : null}
        {numbers.length ? <p className="quiet">{numbers.join(' · ')}</p> : null}
        <UsersText label="The model’s words" value={words?.text} />
        <UsersText label="Arguments" value={words?.arguments} />
        <UsersText label="Result" value={words?.result} />
      </div>
    </li>
  )
}

function Body({ node, run }: { node: NodeLine; run: Run }) {
  const restricted = Object.entries(run.tools)
  const hidden = useHidden(node)
  const [text, setText] = useState<RunText | null>(null) // Only here, so that leaving the page forgets it
  const facts = run.approval?.evidence ?? []
  const yes = facts.filter((e) => e.ok).length
  return (
    <>
      <div className="statusline">
        <RunBadge status={run.status} stopping={run.stopping} />
        {run.reason_code ? <strong>{reason(run.reason_code)}</strong> : null}
        {run.waiting_for ? <span>A person has to decide about <code>{run.waiting_for}</code></span> : null}
      </div>
      <RunActions node={node} run={run} />
      <TextLook node={node} run={run} text={text} onText={setText} />
      {text ? (
        <section className="box" aria-label="Message and answer">
          <h2>Message and answer</h2>
          <UsersText label="Message" value={text.message} />
          <UsersText label="Answer" value={text.answer} />
          <UsersText label="Why it ended" value={text.reason} />
        </section>
      ) : null}
      {run.approval ? (
        <section className="box">
          <h2>Waiting for approval</h2>
          <p><Says words="The node says what it wants to do">{run.approval.title}</Says> · tool <code>{run.approval.tool}</code></p>
          <p className="quiet">
            {chars('Arguments', run.approval.arguments_chars)}
          </p>
          <p>{facts.length ? <><strong>{yes}</strong> {yes === 1 ? 'fact supports' : 'facts support'} it, <strong>{facts.length - yes}</strong> {facts.length - yes === 1 ? 'doesn’t' : 'don’t'}.</> : 'The node gave no facts about it.'}</p>
          <UsersText label="Arguments" value={text?.approval?.arguments} />
          {text?.approval?.evidence.map((e, i) => <UsersText key={i} label={`${e.ok ? 'Supports' : 'Does not support'}: ${quote(e.check)}`} value={e.detail} />)}
        </section>
      ) : null}
      <Facts items={[
        ['Agent', `${named(run.agent)} ${named(run.agent_version)}`],
        ['Model', run.model],
        ['Company', run.org_id],
        ['User', run.user_id],
        ['Started', <><Time at={run.created_at} /><ClientTime at={run.created_at} zone={node.time_zone} /></>],
        ['Ended', run.ended_at ? <Time at={run.ended_at} /> : 'Not yet'],
        ['Took', run.ended_at ? duration(Date.parse(run.ended_at) - Date.parse(run.created_at)) : '—'],
        ['Cost', <>{usd(run.cost_usd)} <Mark show={hidden('cost_run')} /></>],
        ['Tokens', <>{whole(run.tokens_in)} in, {whole(run.tokens_out)} out <Mark show={hidden('tokens')} /></>],
        ['Model calls', run.model_calls],
        ['Outcome', run.outcome ? named(sentence(run.outcome)) : '—'],
        ['Confirmed', run.confirmed === null ? '—' : run.confirmed ? 'Yes' : 'No'],
        ['Text', <>{chars('Message', run.message_chars)}{run.answer_chars !== null ? <span className="sub">{chars('Answer', run.answer_chars)}</span> : null}</>],
        ['Tools made stricter', restricted.length ? restricted.map(([tool, mode]) => `${tool}: ${mode}`).join(', ') : 'None'],
        ['Run id', <code>{run.id}</code>],
        ['Request id', <code>{run.request_id}</code>],
      ]} />
      <h2>Step by step</h2>
      {hidden('cost_run') || hidden('tokens') ? (
        <p>{[hidden('cost_run') ? 'Cost' : null, hidden('tokens') ? (hidden('cost_run') ? 'tokens' : 'Tokens') : null].filter(Boolean).join(' and ')} of each step: <Mark show /></p>
      ) : null}
      {run.steps.length ? <ol className="steps">{run.steps.map((step) => <Step key={step.n} step={step} words={text?.steps.find((s) => s.n === step.n)} />)}</ol> : <p className="empty">No steps yet.</p>}
    </>
  )
}

export function RunPage() {
  const { node: nodeId = '', run: runId = '' } = useParams()
  const node = useNode(nodeId)
  const off = node.data?.state === 'switched_off'
  useFreshNode(node.data, useRefresh(nodeId).check) // What the node can and allows decides the buttons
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
      {node.data && !off && run.data ? <Body key={`${nodeId}/${runId}`} node={node.data} run={run.data} /> : null}
    </>
  )
}
