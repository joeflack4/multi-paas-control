/** What can be done about one run: stop it, approve or refuse what waits, try it again. */
import { useState } from 'react'
import type { ActionRequest, NodeLine, Run } from '../../shared/api.ts'
import { useSession } from '../data/auth.ts'
import { blocked } from '../data/may.ts'
import { can } from '../data/nodes.ts'
import { Says } from '../ui/Says.tsx'
import { ActionDialog } from '../ui/ActionDialog.tsx'
import { AskClient, switchedOn } from './node/AskClient.tsx'

export function RunActions({ node, run }: { node: NodeLine; run: Run }) {
  const person = useSession().data?.person
  const [action, setAction] = useState<ActionRequest | null>(null)
  if (node.state === 'switched_off') return null
  const live = run.status === 'running' || run.status === 'waiting_for_approval'
  const waiting = run.status === 'waiting_for_approval' && !!run.approval
  const ended = run.status === 'failed' || run.status === 'stopped'
  const paused = node.status?.pauses.some((p) => p.agent === null || p.agent === run.agent) ? 'The agent is paused. Resume it first.' : null
  const of = { node_id: node.id, run_id: run.id }

  const whyStop = run.stopping ? 'It was already asked to stop.' : blocked(node, person, 'stop', 'helper')
  const allowed = switchedOn(node, 'decisions')
  const whyDecide = blocked(node, person, 'decide', 'helper')
    ?? (!person?.may_decide ? 'You haven’t been allowed to approve or refuse.' : !allowed ? 'The client doesn’t allow Control to approve or refuse for them.' : paused)
  const whyRetry = blocked(node, person, 'retry', 'owner') ?? paused

  const decide = (approve: boolean) => setAction({ type: 'run.decide', ...of, approval_id: run.approval!.id, approve })
  return (
    <>
      {live ? (
        <div className="actions">
          {can(node, 'stop') ? (
            <>
              <button type="button" className="danger" disabled={!!whyStop} aria-describedby={whyStop ? 'why-not' : undefined} onClick={() => setAction({ type: 'run.stop', ...of })}>Stop this run</button>
              {whyStop ? <span id="why-not" className="quiet">{whyStop}</span> : null}
            </>
          ) : <span className="quiet">This node’s version can’t stop runs.</span>}
        </div>
      ) : null}
      {waiting ? (
        <div className="actions">
          {can(node, 'decide') ? (
            <>
              <button type="button" disabled={!!whyDecide} aria-describedby={whyDecide ? 'why-decide' : undefined} onClick={() => decide(true)}>Approve</button>
              <button type="button" disabled={!!whyDecide} aria-describedby={whyDecide ? 'why-decide' : undefined} onClick={() => decide(false)}>Refuse</button>
              {whyDecide ? <span id="why-decide" className="quiet">{whyDecide}</span> : null}
            </>
          ) : <span className="quiet">This node’s version can’t approve or refuse.</span>}
        </div>
      ) : null}
      {waiting && can(node, 'decide') && person?.may_decide && node.status && node.state !== 'unreachable' ? <AskClient node={node} what="decisions" /> : null}
      {ended ? (
        <div className="actions">
          {!can(node, 'retry') ? <span className="quiet">This node’s version can’t try runs again.</span>
            : !run.retry.ok ? <span className="quiet">Can’t be tried again. {run.retry.why ? <Says>{run.retry.why}</Says> : 'The node doesn’t say why.'}</span>
            : (
              <>
                <button type="button" disabled={!!whyRetry} aria-describedby={whyRetry ? 'why-retry' : undefined} onClick={() => setAction({ type: 'run.retry', ...of })}>Try this run again</button>
                {whyRetry ? <span id="why-retry" className="quiet">{whyRetry}</span> : null}
              </>
            )}
        </div>
      ) : null}
      {action ? <ActionDialog action={action} onClose={() => setAction(null)} /> : null}
    </>
  )
}
