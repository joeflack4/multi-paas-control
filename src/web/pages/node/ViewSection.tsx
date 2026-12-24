/** "What the client sees": one switch for each part that the node sends, and one change for all that were switched. */
import { useState } from 'react'
import type { ActionRequest, NodeLine, View } from '../../../shared/api.ts'
import { own } from '../../../shared/checks.ts'
import { named } from '../../../shared/quote.ts'
import { useSession } from '../../data/auth.ts'
import { blocked } from '../../data/may.ts'
import { can } from '../../data/nodes.ts'
import { useView } from '../../data/view.tsx'
import { ActionDialog } from '../../ui/ActionDialog.tsx'
import { ErrorBox, Skeleton } from '../../ui/basics.tsx'
import { Time } from '../../ui/Time.tsx'

const WHERE = { client: 'at the client', control: 'from Control', node: 'by the node itself' }
const words = (shown: boolean) => (shown ? 'Shown' : 'Hidden')

function Parts({ node, view }: { node: NodeLine; view: View }) {
  const person = useSession().data?.person
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [action, setAction] = useState<ActionRequest | null>(null)
  const why = blocked(node, person, 'view', 'owner')
  const changed = view.parts.filter((p) => (own(picked, p.id) ?? p.shown) !== p.shown)
  // Switched back to what the file says is sent as that, so that the file decides again
  const change = () => setAction({ type: 'view.set', node_id: node.id, parts: Object.fromEntries(changed.map((p) => [p.id, own(picked, p.id) === p.file_shown ? null : own(picked, p.id)!])) })

  return (
    <>
      <ul className="parts">
        {view.parts.map((part) => {
          const on = own(picked, part.id) ?? part.shown
          return (
            <li key={part.id}>
              <button type="button" role="switch" className="switch" aria-checked={on} aria-label={part.name} disabled={!!why}
                onClick={() => setPicked({ ...picked, [part.id]: !on })}>
                <span className="knob" aria-hidden="true" />{words(on)}
              </button>
              <div>
                <p><strong>{named(part.name)}</strong></p>
                <p className="quiet">The file says: {words(part.file_shown).toLowerCase()}{on !== part.shown ? ` · not changed yet, now ${words(part.shown).toLowerCase()}` : ''}</p>
              </div>
            </li>
          )
        })}
      </ul>
      <p className="quiet">{view.changed_at ? <>Last changed by {view.by ? named(view.by) : 'somebody'}{view.via ? `, ${WHERE[view.via]}` : ''}, <Time at={view.changed_at} />.</> : 'Nobody has changed it: it is as the file says.'}</p>
      <div className="actions">
        <button type="button" disabled={!!why || !changed.length} onClick={change}>Change</button>
        {changed.length ? <button type="button" onClick={() => setPicked({})}>Undo</button> : null}
        {why ? <span className="quiet">{why}</span> : !changed.length ? <span className="quiet">Switch a part first.</span> : null}
      </div>
      {action ? <ActionDialog action={action} onClose={() => { setAction(null) }} /> : null}
    </>
  )
}

export function ViewParts({ node }: { node: NodeLine }) {
  const view = useView(node)
  if (node.state === 'switched_off') return <p className="empty">The client switched this node off.</p>
  if (!node.status) return <p className="empty">Not known until the node has answered.</p>
  if (!can(node, 'view')) return <p className="empty">This node’s version can’t choose what the client sees.</p>
  if (node.state === 'unreachable') return <p className="empty">Not known while the node gives no answer.</p>
  if (view.error) return <ErrorBox error={view.error} onRetry={() => void view.refetch()} />
  return view.data ? <Parts node={node} view={view.data} /> : <Skeleton rows={4} />
}

export function ViewSection({ node }: { node: NodeLine }) {
  return (
    <section aria-label="What the client sees">
      <h2>What the client sees</h2>
      <p className="quiet">In their node’s own dashboard. You always see everything here.</p>
      <ViewParts node={node} />
    </section>
  )
}
