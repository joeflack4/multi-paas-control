import { Link } from 'react-router'
import type { NodeLine } from '../../../shared/api.ts'
import { can } from '../../data/nodes.ts'
import { useRuns } from '../../data/runs.ts'
import { ErrorBox, Skeleton } from '../../ui/basics.tsx'
import { RunTable } from '../../ui/RunTable.tsx'
import { NoRuns } from './Runs.tsx'
import { useNodeContext } from './Node.tsx'

function Latest({ node, status, title, empty }: { node: NodeLine; status: string; title: string; empty: string }) {
  const runs = useRuns(node.id, { status }, 5)
  const lines = runs.data?.pages[0]?.runs
  return (
    <section>
      <div className="sectionhead">
        <h2>{title}</h2>
        <Link to={`runs?status=${status}`}>All of these</Link>
      </div>
      {runs.error ? <ErrorBox error={runs.error} onRetry={() => void runs.refetch()} /> : null}
      {runs.isPending ? <Skeleton rows={3} /> : null}
      {lines ? (lines.length ? <RunTable node={node.id} runs={lines} label={title} /> : <p className="empty">{empty}</p>) : null}
    </section>
  )
}

export function Overview() {
  const node = useNodeContext()
  if (node.state === 'switched_off' || !can(node, 'runs')) return <NoRuns node={node} />
  if (node.state === 'unreachable') return <p className="empty">Runs can’t be read while the node doesn’t answer. Press “Check now” to try again.</p>
  return (
    <>
      <Latest node={node} status="failed" title="Latest failed runs" empty="No failed runs." />
      <Latest node={node} status="waiting_for_approval" title="Waiting for a person" empty="Nothing is waiting." />
    </>
  )
}
