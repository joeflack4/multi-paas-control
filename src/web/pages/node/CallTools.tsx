/** "Find the fault" and the summary for the client. */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Faults, Finding, NodeLine } from '../../../shared/api.ts'
import { useSession } from '../../data/auth.ts'
import { useFaults, useSummary } from '../../data/call.ts'
import { ErrorBox, Skeleton } from '../../ui/basics.tsx'
import { Badge, type Icon, type Tone } from '../../ui/Badge.tsx'
import { Time } from '../../ui/Time.tsx'

const SEVERITY: Record<Finding['severity'], [Tone, Icon, string]> = {
  critical: ['bad', 'cross', 'Serious'], warning: ['warn', 'alert', 'Look at this'], info: ['info', 'dot', 'Good to know'],
}

function Result({ node, faults }: { node: NodeLine; faults: Faults }) {
  return (
    <>
      {faults.findings.length ? (
        <ol className="findings" aria-label="Findings, worst first">
          {faults.findings.map((f) => {
            const [tone, icon, word] = SEVERITY[f.severity]
            return (
              <li key={f.id}>
                <p className="what"><Badge tone={tone} icon={icon}>{word}</Badge><strong>{f.title}</strong></p>
                <p>{f.means}{f.at ? <> <span className="quiet">Since <Time at={f.at} />.</span></> : null}</p>
                <p><strong>Next:</strong> {f.next}.{f.to ? <> <Link to={`/nodes/${node.id}/${f.to}`}>Show the runs</Link></> : null}</p>
              </li>
            )
          })}
        </ol>
      ) : <p className="empty">Nothing wrong found. Ask the client for a time and a user, and look at that run.</p>}
      <p className="quiet">
        Checked <Time at={faults.checked_at} />.{faults.not_checked.length ? ` Not checked, because the node doesn’t have it or gave no answer in time: ${faults.not_checked.join(', ')}.` : ''}
      </p>
    </>
  )
}

export function FindFault({ node }: { node: NodeLine }) {
  const faults = useFaults(node.id)
  return (
    <section aria-label="Find the fault">
      <div className="actions">
        <button type="button" className="primary" disabled={faults.isPending} onClick={() => faults.mutate()}>Find the fault</button>
        <span className="quiet" role="status">{faults.isPending ? 'Running all checks… the node may be waking up' : 'Runs all checks at once. Changes nothing.'}</span>
      </div>
      {faults.error ? <ErrorBox error={faults.error} onRetry={() => faults.mutate()} /> : null}
      {faults.isPending ? <Skeleton rows={3} /> : null}
      {faults.data && !faults.isPending ? <Result node={node} faults={faults.data} /> : null}
    </section>
  )
}

export function ClientSummary({ node }: { node: NodeLine }) {
  const person = useSession().data?.person
  const summary = useSummary(node.id)
  const [text, setText] = useState('')
  const [copied, setCopied] = useState<boolean | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (summary.data) { setText(summary.data.text); setCopied(null) } }, [summary.data])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      field.current?.select()
      setCopied(false)
    }
  }
  return (
    <section>
      <h2>What to tell them</h2>
      {person?.role === 'viewer' ? <p className="quiet">Your role can only look. A helper or the owner can make the summary.</p> : (
        <div className="actions">
          <button type="button" disabled={summary.isPending} onClick={() => summary.mutate()}>{summary.data ? 'Make it again' : 'Make a summary'}</button>
          <span className="quiet" role="status">{summary.isPending ? 'Writing it…' : 'From counts only: no message text, no names. Making one is on record.'}</span>
        </div>
      )}
      {summary.error ? <ErrorBox error={summary.error} onRetry={() => summary.mutate()} /> : null}
      {summary.data ? (
        <div className="summary">
          <label className="field">
            <span>Summary for {node.client_name} <span className="quiet">(edit it before you copy it)</span></span>
            <textarea ref={field} rows={14} autoComplete="off" value={text} onChange={(e) => { setText(e.target.value); setCopied(null) }} />
          </label>
          <div className="actions">
            <button type="button" onClick={() => void copy()}>Copy</button>
            <span role="status">{copied === null ? '' : copied ? 'Copied.' : 'Copying didn’t work. It is selected: copy it by hand.'}</span>
          </div>
        </div>
      ) : null}
    </section>
  )
}
