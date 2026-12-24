/** Clients, their contacts, notes and open problems, and the home page. Saved at once, and on record. */
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Client as ClientSql } from './db.ts'
import { tx } from './db.ts'
import { ownCalls, ownWords } from './call-view.ts'
import { callsWhere } from './calls.ts'
import type { ClientDetail, ClientInfo, ClientLine, Contact, Home, Note, Problem } from '../shared/api.ts'
import { Refused, route } from './http.ts'
import { listNodes } from './nodes.ts'
import { addLine } from './record.ts'
import { readDeletions, readRequests } from './requests.ts'
import { PAGE } from './caps.ts'
import { line, lines } from './words.ts'

const viewer = { role: 'viewer' } as const
const helper = { role: 'helper' } as const
const owner = { role: 'owner' } as const

const newId = () => randomBytes(16).toString('hex')
const id = z.string().min(1).max(80)

const timeZone = z.string().max(64).refine((zone) => {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
}).nullable()
/** A link that the page shows: web only, and no name or password in it. */
const address = z.url({ protocol: /^https?$/ }).max(300).refine((value) => {
  const url = URL.parse(value)
  return !!url && !url.username && !url.password
}).nullable()
const details = {
  name: line(120), plan: line(60, 0), state: z.enum(['trial', 'active', 'paused', 'ended']),
  time_zone: timeZone, app_url: address, dashboard_url: address,
}
const contact = { name: line(120), role: line(120, 0), email: z.union([z.literal(''), z.email().max(200)]), phone: line(60, 0), reach: line(200, 0) }
const note = { body: lines(4000) }
const problem = { title: line(200), state: z.enum(['open', 'waiting', 'solved']), node_id: id.nullable() }

const COLUMNS = 'id, name, plan, state, time_zone, app_url, dashboard_url'
const WORDS: Record<string, string> = { name: 'name', plan: 'plan', state: 'state', time_zone: 'time zone', app_url: 'app address', dashboard_url: 'dashboard address' }

export async function getClient(db: ClientSql, clientId: string, lock = false): Promise<ClientInfo> {
  const { rows: [row] } = await db.query<ClientInfo>(`SELECT ${COLUMNS} FROM clients WHERE id = $1 ${lock ? 'FOR NO KEY UPDATE' : ''}`, [clientId])
  if (!row) throw new Refused(404, 'not_found', 'There is no such client')
  return row
}

export async function readProblems(db: ClientSql, client: string | null, openOnly: boolean): Promise<Problem[]> {
  const { rows } = await db.query<Problem>(
    `SELECT p.id, p.client_id, c.name AS client_name, p.title, p.state, p.since, p.solved_at, p.node_id, n.label AS node_label
     FROM problems p JOIN clients c ON c.id = p.client_id LEFT JOIN nodes n ON n.id = p.node_id
     WHERE ($1::text IS NULL OR p.client_id = $1) AND (NOT $2 OR p.state <> 'solved')
     ORDER BY (p.state = 'solved'), p.since, p.id`, [client, openOnly])
  return rows
}

async function ownNode(db: ClientSql, clientId: string, nodeId: string | null) {
  if (nodeId && !(await db.query('SELECT 1 FROM nodes WHERE id = $1 AND client_id = $2', [nodeId, clientId])).rowCount) {
    throw new Refused(422, 'invalid', 'That node isn\'t this client\'s', ['node_id'])
  }
}

const gone = (what: string) => new Refused(404, 'not_found', `There is no such ${what}`)

export function clientRoutes() {
  const one = z.strictObject({ client: id })
  return [
    route('get', '/api/home', viewer, z.strictObject({}), async ({ db, only }): Promise<Home> => {
      const fit = await ownWords(db, only)
      const nodes = await listNodes(db, only)
      const gone = only ? null : await readDeletions(db)
      const requests = only ? null : await readRequests(db, { state: 'received' }, PAGE.home)
      return {
        problems: fit(await readProblems(db, only, true), (p) => [p.title]),
        nodes: nodes.filter((n) => n.state !== 'healthy'),
        waiting: nodes.filter((n) => (n.status?.counts.waiting ?? 0) > 0),
        deletions: gone?.deletions ?? null, deletions_more: gone?.more ?? false,
        requests: requests?.requests ?? null, requests_more: !!requests?.next, requests_skipped: requests?.skipped ?? 0,
        calls: ownCalls(fit, await callsWhere(db, `($1::text IS NULL OR k.client_id = $1) AND k.started_at > now() - interval '7 days'`, [only])),
      }
    }),

    route('get', '/api/clients', viewer, z.strictObject({}), async ({ db, only }): Promise<{ clients: ClientLine[] }> => {
      const { rows } = await db.query<ClientInfo>(`SELECT ${COLUMNS} FROM clients WHERE $1::text IS NULL OR id = $1 ORDER BY name, id`, [only])
      const nodes = await listNodes(db, only)
      const problems = (await ownWords(db, only))(await readProblems(db, only, true), (p) => [p.title])
      return {
        clients: rows.map((c) => ({ ...c, nodes: nodes.filter((n) => n.client_id === c.id), open_problems: problems.filter((p) => p.client_id === c.id).length })),
      }
    }),

    route('get', '/api/clients/:client', viewer, one, async ({ db, only }, { client }): Promise<ClientDetail> => {
      const fit = await ownWords(db, only)
      const info = await getClient(db, client)
      const contacts = await db.query<Contact>('SELECT id, name, role, email, phone, reach FROM contacts WHERE client_id = $1 ORDER BY created_at, id', [client])
      const notes = await db.query<Note>('SELECT id, body, person, created_at, changed_at FROM notes WHERE client_id = $1 ORDER BY created_at DESC, id', [client])
      return {
        client: info, contacts: fit(contacts.rows, (c) => [c.name, c.role, c.email, c.phone, c.reach]), notes: fit(notes.rows, (n) => [n.body]), problems: fit(await readProblems(db, client, false), (p) => [p.title]),
        nodes: await listNodes(db, client), calls: ownCalls(fit, await callsWhere(db, 'k.client_id = $1', [client])),
      }
    }),

    route('post', '/api/clients', owner, z.strictObject({ ...details, plan: details.plan.default(''), state: details.state.default('trial'), time_zone: timeZone.default(null), app_url: address.default(null), dashboard_url: address.default(null) }),
      async ({ db, person }, input) => tx(db, async (sql) => {
        // The id is in addresses, so it's made of plain letters
        const slug = input.name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'client'
        const values = [input.name, input.plan, input.state, input.time_zone, input.app_url, input.dashboard_url]
        for (let n = 1; n <= 20; n++) {
          const clientId = n === 1 ? slug : n < 20 ? `${slug}-${n}` : `${slug}-${newId()}`
          const { rowCount } = await sql.query(`INSERT INTO clients (${COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`, [clientId, ...values])
          if (!rowCount) continue
          await addLine(sql, { person, kind: 'client.added', what: `Added the client ${input.name}`, client_id: clientId, outcome: 'ok' })
          return { id: clientId }
        }
        throw new Refused(409, 'changed', 'Somebody added that client just now. Look again')
      })),

    route('post', '/api/clients/:client', owner, z.strictObject({ client: id, ...details }), async ({ db, person }, { client, ...next }) => tx(db, async (sql) => {
      const before = await getClient(sql, client, true)
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((key) => next[key] !== before[key])
      if (!changed.length) return { ok: true }
      await sql.query('UPDATE clients SET name = $2, plan = $3, state = $4, time_zone = $5, app_url = $6, dashboard_url = $7 WHERE id = $1',
        [client, next.name, next.plan, next.state, next.time_zone, next.app_url, next.dashboard_url])
      const said = changed.map((key) => (key === 'state' ? `state (${before.state} → ${next.state})` : WORDS[key]))
      await addLine(sql, { person, kind: 'client.changed', what: `${next.name}: changed ${said.join(', ')}`, client_id: client, outcome: 'ok' })
      return { ok: true }
    })),

    route('post', '/api/clients/:client/contacts', owner, z.strictObject({ client: id, ...contact }), async ({ db, person }, { client, ...c }) => tx(db, async (sql) => {
      const { name } = await getClient(sql, client)
      const contactId = newId()
      await sql.query('INSERT INTO contacts (id, client_id, name, role, email, phone, reach) VALUES ($1, $2, $3, $4, $5, $6, $7)', [contactId, client, c.name, c.role, c.email, c.phone, c.reach])
      await addLine(sql, { person, kind: 'contact.added', what: `${name}: added a contact`, client_id: client, outcome: 'ok' })
      return { id: contactId }
    })),
    route('post', '/api/clients/:client/contacts/:contact', owner, z.strictObject({ client: id, contact: id, ...contact }), async ({ db, person }, { client, contact: contactId, ...c }) => tx(db, async (sql) => {
      const { name } = await getClient(sql, client)
      const { rows: [before] } = await sql.query<Contact>('SELECT id, name, role, email, phone, reach FROM contacts WHERE id = $1 AND client_id = $2 FOR UPDATE', [contactId, client])
      if (!before) throw gone('contact')
      const changed = (Object.keys(c) as (keyof typeof c)[]).filter((key) => c[key] !== before[key])
      if (!changed.length) return { ok: true }
      await sql.query('UPDATE contacts SET name = $2, role = $3, email = $4, phone = $5, reach = $6 WHERE id = $1', [contactId, c.name, c.role, c.email, c.phone, c.reach])
      // Which fields, and not what was in them: the record can never be cleaned
      await addLine(sql, { person, kind: 'contact.changed', what: `${name}: changed a contact's ${changed.join(', ')}`, client_id: client, outcome: 'ok' })
      return { ok: true }
    })),
    route('post', '/api/clients/:client/contacts/:contact/remove', owner, z.strictObject({ client: id, contact: id }), async ({ db, person }, input) => tx(db, async (sql) => {
      const { name } = await getClient(sql, input.client)
      if (!(await sql.query('DELETE FROM contacts WHERE id = $1 AND client_id = $2', [input.contact, input.client])).rowCount) throw gone('contact')
      await addLine(sql, { person, kind: 'contact.removed', what: `${name}: removed a contact`, client_id: input.client, outcome: 'ok' })
      return { ok: true }
    })),

    route('post', '/api/clients/:client/notes', helper, z.strictObject({ client: id, ...note }), async ({ db, person }, input) => tx(db, async (sql) => {
      const { name } = await getClient(sql, input.client)
      const noteId = newId()
      await sql.query('INSERT INTO notes (id, client_id, body, person) VALUES ($1, $2, $3, $4)', [noteId, input.client, input.body, person.name])
      await addLine(sql, { person, kind: 'note.added', what: `${name}: added a note`, client_id: input.client, outcome: 'ok' })
      return { id: noteId }
    })),
    route('post', '/api/clients/:client/notes/:note', helper, z.strictObject({ client: id, note: id, ...note }), async ({ db, person }, input) => tx(db, async (sql) => {
      const { name } = await getClient(sql, input.client)
      const { rowCount } = await sql.query('UPDATE notes SET body = $3, person = $4, changed_at = now() WHERE id = $1 AND client_id = $2', [input.note, input.client, input.body, person.name])
      if (!rowCount) throw gone('note')
      await addLine(sql, { person, kind: 'note.changed', what: `${name}: changed a note`, client_id: input.client, outcome: 'ok' })
      return { ok: true }
    })),
    route('post', '/api/clients/:client/notes/:note/remove', helper, z.strictObject({ client: id, note: id }), async ({ db, person }, input) => tx(db, async (sql) => {
      const { name } = await getClient(sql, input.client)
      if (!(await sql.query('DELETE FROM notes WHERE id = $1 AND client_id = $2', [input.note, input.client])).rowCount) throw gone('note')
      await addLine(sql, { person, kind: 'note.removed', what: `${name}: removed a note`, client_id: input.client, outcome: 'ok' })
      return { ok: true }
    })),

    route('post', '/api/clients/:client/problems', helper, z.strictObject({ client: id, ...problem }), async ({ db, person }, input) => tx(db, async (sql) => {
      const { name } = await getClient(sql, input.client)
      await ownNode(sql, input.client, input.node_id)
      const problemId = newId()
      await sql.query(`INSERT INTO problems (id, client_id, node_id, title, state, solved_at) VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'solved' THEN now() END)`,
        [problemId, input.client, input.node_id, input.title, input.state])
      await addLine(sql, { person, kind: 'problem.added', what: `${name}: added a problem`, client_id: input.client, outcome: 'ok' })
      return { id: problemId }
    })),
    route('post', '/api/clients/:client/problems/:problem', helper, z.strictObject({ client: id, problem: id, ...problem }), async ({ db, person }, input) => tx(db, async (sql) => {
      const { name } = await getClient(sql, input.client)
      await ownNode(sql, input.client, input.node_id)
      const { rows: [before] } = await sql.query<Problem>('SELECT title, state, node_id FROM problems WHERE id = $1 AND client_id = $2 FOR UPDATE', [input.problem, input.client])
      if (!before) throw gone('problem')
      const said = [
        before.state !== input.state ? `state (${before.state} → ${input.state})` : null,
        before.title !== input.title ? 'title' : null, before.node_id !== input.node_id ? 'node' : null,
      ].filter(Boolean)
      if (!said.length) return { ok: true }
      await sql.query(
        `UPDATE problems SET node_id = $2, title = $3, state = $4, solved_at = CASE WHEN $4 = 'solved' THEN coalesce(solved_at, now()) END WHERE id = $1`,
        [input.problem, input.node_id, input.title, input.state])
      await addLine(sql, { person, kind: 'problem.changed', what: `${name}: changed a problem's ${said.join(', ')}`, client_id: input.client, outcome: 'ok' })
      return { ok: true }
    })),
  ]
}
