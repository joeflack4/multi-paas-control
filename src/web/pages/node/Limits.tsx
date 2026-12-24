/** Each limit: what holds, what the file says, the most it can be, and what is used. The owner changes it. */
import { useState, type FormEvent } from 'react'
import type { ActionRequest, Limits as Data, NodeLine } from '../../../shared/api.ts'
import { own } from '../../../shared/checks.ts'
import { useSession } from '../../data/auth.ts'
import { LIMITS, useLimits } from '../../data/limits.ts'
import { whole } from '../../data/format.ts'
import { blocked } from '../../data/may.ts'
import { can } from '../../data/nodes.ts'
import { Mark, useLimitHidden } from '../../data/view.tsx'
import { ActionDialog } from '../../ui/ActionDialog.tsx'
import { ErrorBox, Facts, Skeleton } from '../../ui/basics.tsx'
import { useNodeContext } from './Node.tsx'

type Limit = Data['limits'][number]
const WHOLE = ['model_calls_per_run', 'runs_per_minute']

function One({ limit, node, why, ask }: { limit: Limit; node: NodeLine; why: string | null; ask: (action: ActionRequest) => void }) {
  const [label, format] = own(LIMITS, limit.name) ?? [limit.name, whole]
  const [value, setValue] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const limitHidden = useLimitHidden(node)
  const set = (next: number | null) => ask({ type: 'limit.set', node_id: node.id, limit: limit.name, value: next })
  const share = limit.used === null || limit.value <= 0 ? 0 : limit.used / limit.value

  function change(event: FormEvent) {
    event.preventDefault()
    const next = Number(value)
    if (!value.trim() || !(next > 0)) return setProblem('Give a number above 0.')
    if (WHOLE.includes(limit.name) && !Number.isInteger(next)) return setProblem('Give a whole number.')
    if (next > limit.ceiling) return setProblem(`At most ${format(limit.ceiling)}: that is the ceiling set at the node.`)
    setProblem(null)
    set(next)
  }

  return (
    <section className="agent" aria-label={label}>
      <h2>{label} <Mark show={limitHidden(limit.name)} /></h2>
      <Facts items={[
        [limit.used === null ? 'Used now' : 'Used now, of the limit', limit.used === null ? 'Not counted: it holds for each run' : <>
          {format(limit.used)} of {format(limit.value)}
          {share >= 0.8 ? <span className="sub problem">{share >= 1 ? 'This limit is reached' : 'Close to this limit'}</span> : null}
        </>],
        ['Limit now', format(limit.value)],
        ['The file says', format(limit.file_value)],
        ['Ceiling at the node', format(limit.ceiling)],
      ]} />
      {can(node, 'set_limits') ? (
        <form autoComplete="off" className="filters" onSubmit={change} noValidate>
          <label><span>New value</span>
            <input inputMode="decimal" value={value} disabled={!!why} aria-label={`New value: ${label}`} onChange={(e) => setValue(e.target.value)} />
          </label>
          <button type="submit" disabled={!!why} aria-label={`Change: ${label}`}>Change…</button>
          {limit.value !== limit.file_value ? <button type="button" disabled={!!why} onClick={() => set(null)}>Back to the file’s value</button> : null}
        </form>
      ) : null}
      {problem ? <p className="problem" role="alert">{problem}</p> : null}
    </section>
  )
}

export function Limits() {
  const node = useNodeContext()
  const person = useSession().data?.person
  const [action, setAction] = useState<ActionRequest | null>(null)
  const off = node.state === 'switched_off'
  const limits = useLimits(node.id, !off && can(node, 'limits'))
  if (off) return <p className="empty">The client switched this node off, so its limits can’t be read or changed.</p>
  if (!can(node, 'limits')) return <p className="empty">This node’s version can’t tell its limits, so there is nothing to change here.</p>
  const why = blocked(node, person, 'set_limits', 'owner')
  return (
    <>
      <p className="quiet">A day runs from midnight to midnight UTC.</p>
      {!can(node, 'set_limits') ? <p>This node’s version can’t change limits from Control.</p> : why ? <p>{why}</p> : null}
      {limits.error ? <ErrorBox error={limits.error} onRetry={() => void limits.refetch()} /> : null}
      {limits.isPending ? <Skeleton rows={5} /> : null}
      {limits.data?.limits.map((limit) => <One key={`${limit.name}:${limit.value}`} limit={limit} node={node} why={why} ask={setAction} />)}
      {action ? <ActionDialog action={action} onClose={() => setAction(null)} /> : null}
    </>
  )
}
