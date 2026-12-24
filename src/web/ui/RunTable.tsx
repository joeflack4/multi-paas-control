import { Link } from 'react-router'
import type { RunLine } from '../../shared/api.ts'
import { reason, usd } from '../data/format.ts'
import { RunBadge } from './Badge.tsx'
import { ClientTime, Time } from './Time.tsx'

export function RunTable({ node, runs, label, zone = null }: { node: string; runs: RunLine[]; label: string; zone?: string | null }) {
  return (
    <table className="list runs" aria-label={label}>
      <thead><tr><th>Run</th><th>Status</th><th>Agent</th><th>Company</th><th>Why</th><th>Cost</th><th>Started</th></tr></thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.id}>
            <td className="title"><Link to={`/nodes/${node}/runs/${run.id}`}><code>{run.id.slice(0, 8)}</code></Link></td>
            <td data-label="Status"><RunBadge status={run.status} stopping={run.stopping} /></td>
            <td data-label="Agent">{run.agent}</td>
            <td data-label="Company">{run.org_id}</td>
            <td data-label="Why" className="why">{run.reason_code ? reason(run.reason_code) : run.waiting_for ? <>Approve <code>{run.waiting_for}</code></> : '—'}</td>
            <td data-label="Cost" className="number">{usd(run.cost_usd)}</td>
            <td data-label="Started"><Time at={run.created_at} /><ClientTime at={run.created_at} zone={zone} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
