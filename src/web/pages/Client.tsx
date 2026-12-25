import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import type { ClientDetail, ClientState, Contact, NodeLine, Note, Problem } from '../../shared/api.ts'
import { useSession } from '../data/auth.ts'
import { Alerts } from '../ui/Alerts.tsx'
import { CLIENT_STATES, localTime, PROBLEM_STATES, save, useClient } from '../data/clients.ts'
import { ErrorBox, Facts, Skeleton } from '../ui/basics.tsx'
import { Badge, StateBadge, type Icon, type Tone } from '../ui/Badge.tsx'
import { Boundary } from '../ui/Boundary.tsx'
import { CallList } from '../ui/CallList.tsx'
import { CallControls } from '../ui/Calls.tsx'
import { FormDialog, type Field, type Values } from '../ui/FormDialog.tsx'
import { ClientPayments } from '../ui/Payment.tsx'
import { Time, useNow } from '../ui/Time.tsx'
import { ViewParts } from './node/ViewSection.tsx'

const STATES: Record<ClientState, [Tone, Icon]> = { trial: ['info', 'dot'], active: ['good', 'check'], paused: ['warn', 'pause'], ended: ['off', 'cross'] }
export function ClientBadge({ state }: { state: ClientState }) {
  const [tone, icon] = STATES[state]
  return <Badge tone={tone} icon={icon}>{CLIENT_STATES[state]}</Badge>
}

interface Editing { title: string; submit: string; fields: Field[]; initial?: Values; path: string; body?: (values: Values) => unknown; words?: ReactNode }

const zones = () => Intl.supportedValuesOf('timeZone')
const clientFields = (): Field[] => [
  { name: 'name', label: 'Name', required: true, max: 120 },
  { name: 'plan', label: 'Plan', max: 60 },
  { name: 'state', label: 'State', type: 'select', options: Object.entries(CLIENT_STATES) },
  { name: 'time_zone', label: 'Time zone', suggest: zones(), hint: 'such as Europe/Dublin' },
  { name: 'app_url', label: 'Their app’s address', type: 'url', max: 300, hint: 'https://…' },
  { name: 'dashboard_url', label: 'Their node’s own dashboard', type: 'url', max: 300, hint: 'https://…' },
]
const CONTACT: Field[] = [
  { name: 'name', label: 'Name', required: true, max: 120 }, { name: 'role', label: 'Role', max: 120 }, { name: 'email', label: 'Email', type: 'email', max: 200 },
  { name: 'phone', label: 'Phone', max: 60 }, { name: 'reach', label: 'How they like to be reached', max: 200 },
]
const NOTE: Field[] = [{ name: 'body', label: 'Note', type: 'textarea', required: true, max: 4000 }]
const problemFields = (nodes: NodeLine[]): Field[] => [
  { name: 'title', label: 'Problem', required: true, max: 200 },
  { name: 'state', label: 'State', type: 'select', options: Object.entries(PROBLEM_STATES) },
  { name: 'node_id', label: 'Node', type: 'select', options: [['', 'None'], ...nodes.map((n): [string, string] => [n.id, n.label])] },
]

const orNull = (v: Values[string] | undefined) => String(v ?? '').trim() || null
const clientBody = (v: Values) => ({ ...v, time_zone: orNull(v.time_zone), app_url: orNull(v.app_url), dashboard_url: orNull(v.dashboard_url) })
const problemBody = (v: Values) => ({ ...v, node_id: orNull(v.node_id) })

/** As the node said the last time. Only the client can change these. */
function Allowed({ nodes }: { nodes: NodeLine[] }) {
  if (!nodes.length) return <p className="empty">No node yet.</p>
  return (
    <ul className="cards">
      {nodes.map((node) => {
        const c = node.state === 'switched_off' ? { mode: 'off' as const, text: false, decisions: false } : node.status?.connection
        return (
          <li key={node.id}>
            <p><Link to={`/nodes/${node.id}`}><strong>{node.label}</strong></Link> <StateBadge state={node.state} /></p>
            {c ? (
              <Facts items={[
                ['Connection', { full: 'Looking and changes', read: 'Looking only', off: 'Switched off' }[c.mode]],
                ['Text of their users', c.text ? 'Allowed' : 'Not allowed'],
                ['Approving runs for them', c.decisions ? 'Allowed' : 'Not allowed'],
              ]} />
            ) : null}
            <p className="quiet">{node.seen_at ? <>As answered <Time at={node.seen_at} /></> : 'Never answered, so not known.'}</p>
          </li>
        )
      })}
    </ul>
  )
}

/** Reading it wakes a node, so it's asked for with a button. */
function Sees({ node, named }: { node: NodeLine; named: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div aria-label={`What the client sees: ${node.label}`} role="group">
      {named ? <h3>{node.label}</h3> : null}
      {open ? <ViewParts node={node} /> : <p><button type="button" onClick={() => setOpen(true)}>Show what they see{named ? `: ${node.label}` : ''}</button></p>}
    </div>
  )
}

function Body({ data }: { data: ClientDetail }) {
  const { client, contacts, notes, problems, nodes, calls } = data
  const role = useSession().data?.person?.role
  const owner = role === 'owner'
  const writer = owner || role === 'helper'
  const now = useNow()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [removing, setRemoving] = useState<{ what: string; path: string } | null>(null)
  const base = `/clients/${encodeURIComponent(client.id)}`
  const link = (url: string | null) => (url ? <a href={url} target="_blank" rel="noreferrer noopener">{url}</a> : '—')

  const editClient = (initial: Values, title: string, submit: string) =>
    setEditing({ title, submit, fields: clientFields(), initial, path: base, body: clientBody })
  const asValues: Values = {
    name: client.name, plan: client.plan, state: client.state, time_zone: client.time_zone ?? '', app_url: client.app_url ?? '', dashboard_url: client.dashboard_url ?? '',
  }
  const head = (title: string, button: string | null, onClick: () => void) => (
    <div className="sectionhead"><h2>{title}</h2>{button ? <button type="button" onClick={onClick}>{button}</button> : null}</div>
  )
  const editContact = (c?: Contact) => setEditing({ title: c ? `Change ${c.name}` : 'Add a contact', submit: 'Save the contact', fields: CONTACT, initial: c ? { ...c } : {}, path: c ? `${base}/contacts/${c.id}` : `${base}/contacts` })
  const editNote = (n?: Note) => setEditing({ title: n ? 'Change the note' : 'Add a note', submit: 'Save the note', fields: NOTE, initial: n ? { body: n.body } : {}, path: n ? `${base}/notes/${n.id}` : `${base}/notes` })
  const editProblem = (p?: Problem) => setEditing({
    title: p ? 'Change the problem' : 'Add a problem', submit: 'Save the problem', fields: problemFields(nodes), body: problemBody,
    initial: p ? { title: p.title, state: p.state, node_id: p.node_id ?? '' } : {}, path: p ? `${base}/problems/${p.id}` : `${base}/problems`,
  })

  return (
    <>
      <div className="head">
        <h1>{client.name}</h1>
        <p><ClientBadge state={client.state} /></p>
      </div>
      <CallControls clientId={client.id} clientName={client.name} />
      <Boundary what="Alerts"><Alerts client={client.id} /></Boundary>
      <Facts items={[
        ['Plan', client.plan || '—'],
        ['Time there', client.time_zone ? <>{localTime(client.time_zone, now)}<span className="sub">{client.time_zone}</span></> : '—'],
        ['Their app', link(client.app_url)],
        ['Their node’s own dashboard', link(client.dashboard_url)],
      ]} />
      {owner ? (
        <div className="actions">
          <button type="button" onClick={() => editClient(asValues, `Change ${client.name}`, 'Save the client')}>Edit</button>
          {client.state !== 'ended' ? <button type="button" className="danger" onClick={() => setRemoving({ what: 'end', path: base })}>End this client</button> : null}
        </div>
      ) : null}

      <Boundary on={data}><section>
        {head('Open problems', writer ? 'Add a problem' : null, () => editProblem())}
        {problems.length ? (
          <ul className="cards">
            {problems.map((p) => (
              <li key={p.id}>
                <p><strong>{p.title}</strong></p>
                <p>
                  <Badge tone={p.state === 'solved' ? 'good' : p.state === 'waiting' ? 'off' : 'warn'} icon={p.state === 'solved' ? 'check' : p.state === 'waiting' ? 'pause' : 'alert'}>{PROBLEM_STATES[p.state]}</Badge>
                  <span className="quiet"> since <Time at={p.since} />{p.node_id ? <> · <Link to={`/nodes/${p.node_id}`}>{p.node_label}</Link></> : null}</span>
                </p>
                {writer ? <p><button type="button" onClick={() => editProblem(p)} aria-label={`Change the problem: ${p.title}`}>Change</button></p> : null}
              </li>
            ))}
          </ul>
        ) : <p className="empty">No open problem.</p>}
      </section></Boundary>

      <Boundary on={data}><section>
        <h2>What they allowed</h2>
        <Allowed nodes={nodes} />
      </section></Boundary>

      <Boundary on={data}><section aria-label="What the client sees">
        <h2>What the client sees</h2>
        {nodes.length ? nodes.map((node) => <Sees key={node.id} node={node} named={nodes.length > 1} />) : <p className="empty">No node yet.</p>}
      </section></Boundary>

      <Boundary on={data}><section>
        {head('Contacts', owner ? 'Add a contact' : null, () => editContact())}
        {contacts.length ? (
          <ul className="cards">
            {contacts.map((c) => (
              <li key={c.id}>
                <p><strong>{c.name}</strong> <span className="quiet">{c.role}</span></p>
                {c.email ? <p><a href={`mailto:${c.email}`}>{c.email}</a></p> : null}
                {c.phone ? <p>{c.phone}</p> : null}
                {c.reach ? <p className="quiet">{c.reach}</p> : null}
                {owner ? (
                  <p className="row">
                    <button type="button" onClick={() => editContact(c)} aria-label={`Change ${c.name}`}>Change</button>
                    <button type="button" onClick={() => setRemoving({ what: c.name, path: `${base}/contacts/${c.id}/remove` })} aria-label={`Remove ${c.name}`}>Remove</button>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="empty">No contacts yet.</p>}
      </section></Boundary>

      <Boundary on={data}><section>
        {head('Notes', writer ? 'Add a note' : null, () => editNote())}
        {notes.length ? (
          <ul className="cards">
            {notes.map((n) => (
              <li key={n.id}>
                <p className="typed">{n.body}</p>
                <p className="quiet">{n.person} · <Time at={n.changed_at ?? n.created_at} />{n.changed_at ? ' (changed)' : ''}</p>
                {writer ? (
                  <p className="row">
                    <button type="button" onClick={() => editNote(n)}>Change</button>
                    <button type="button" onClick={() => setRemoving({ what: 'this note', path: `${base}/notes/${n.id}/remove` })}>Remove</button>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="empty">No notes yet.</p>}
      </section></Boundary>

      <Boundary what="Payments"><ClientPayments client={data.client.id} /></Boundary>

      <Boundary on={data}><section>
        <h2>Calls and fixes</h2>
        {calls.length ? <CallList calls={calls} /> : <p className="empty">No calls yet.</p>}
      </section></Boundary>

      {editing ? (
        <FormDialog key={editing.path} title={editing.title} submit={editing.submit} fields={editing.fields} initial={editing.initial} onClose={() => setEditing(null)}
          onSave={(v) => save(editing.path, editing.body ? editing.body(v) : v)} />
      ) : null}
      {removing ? (
        removing.what === 'end' ? (
          <FormDialog title={`End ${client.name}?`} submit="End this client" fields={[]} onClose={() => setRemoving(null)}
            onSave={() => save(base, clientBody({ ...asValues, state: 'ended' }))}>
            <p>Their state becomes “Ended”. Nothing is deleted, and no node is touched.</p>
          </FormDialog>
        ) : (
          <FormDialog title={`Remove ${removing.what}?`} submit="Remove" fields={[]} onClose={() => setRemoving(null)} onSave={() => save(removing.path, {})}>
            <p>It can’t be brought back.</p>
          </FormDialog>
        )
      ) : null}
    </>
  )
}

export function ClientPage() {
  const { client: id = '' } = useParams()
  const client = useClient(id)
  return (
    <>
      <p className="crumbs"><Link to="/clients">Clients</Link> /</p>
      {client.isPending ? <Skeleton rows={8} /> : null}
      {client.error ? <ErrorBox error={client.error} onRetry={() => void client.refetch()} /> : null}
      {client.data ? <Body data={client.data} /> : null}
    </>
  )
}
