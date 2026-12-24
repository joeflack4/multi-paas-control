import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useSession } from '../data/auth.ts'
import { localTime, save, useClients } from '../data/clients.ts'
import { ErrorBox, Skeleton } from '../ui/basics.tsx'
import { StateBadge } from '../ui/Badge.tsx'
import { FormDialog } from '../ui/FormDialog.tsx'
import { useNow } from '../ui/Time.tsx'
import { ClientBadge } from './Client.tsx'

export function Clients() {
  const clients = useClients()
  const session = useSession().data
  const [adding, setAdding] = useState(false)
  const navigate = useNavigate()
  const now = useNow()
  return (
    <>
      <div className="head">
        <h1>Clients</h1>
        {session?.person?.role === 'owner' && !session.call_view ? <button type="button" onClick={() => setAdding(true)}>Add a client</button> : null}
      </div>
      {clients.error ? <ErrorBox error={clients.error} onRetry={() => void clients.refetch()} /> : null}
      {clients.isPending ? <Skeleton rows={7} /> : null}
      {clients.data && !clients.data.length ? <p className="empty">There are no clients yet.</p> : null}
      {clients.data?.length ? (
        <ul className="cards" aria-label="Clients">
          {clients.data.map((c) => (
            <li key={c.id}>
              <p><Link to={`/clients/${c.id}`}><strong>{c.name}</strong></Link> <ClientBadge state={c.state} /></p>
              <p className="quiet">
                {[c.plan ? `${c.plan} plan` : null, c.time_zone ? `${localTime(c.time_zone, now) ?? ''} there (${c.time_zone})` : null].filter(Boolean).join(' · ')}
              </p>
              <p>{c.open_problems ? <strong>{c.open_problems === 1 ? '1 open problem' : `${c.open_problems} open problems`}</strong> : <span className="quiet">No open problem</span>}</p>
              {c.nodes.map((n) => <p key={n.id}><Link to={`/nodes/${n.id}`}>{n.label}</Link> <StateBadge state={n.state} /></p>)}
              {c.nodes.length ? null : <p className="quiet">No node yet</p>}
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <FormDialog title="Add a client" submit="Add the client" fields={[{ name: 'name', label: 'Name', required: true, max: 120 }]} onClose={() => setAdding(false)}
          onSave={async (v) => { const { id } = await save<{ id: string }>('/clients', v); await navigate(`/clients/${id}`) }} />
      ) : null}
    </>
  )
}
