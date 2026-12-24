/** Calls and the call view. A call's "what was done" is read from the record, so nothing has to be added by hand. */
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Call, RecordLine } from '../shared/api.ts'
import { ownLines, ownWords } from './call-view.ts'
import { tx, type Client } from './db.ts'
import { Refused, route } from './http.ts'
import { addLine } from './record.ts'
import { line, lines } from './words.ts'

const viewer = { role: 'viewer' } as const
const helper = { role: 'helper' } as const
const id = z.string().min(1).max(80)

/** `where` is written here and never comes from outside. `k` is the call. Newest first. */
export async function callsWhere(db: Client, where: string, values: unknown[]): Promise<Call[]> {
  const { rows } = await db.query<Omit<Call, 'done'>>(
    `SELECT k.id, k.client_id, c.name AS client_name, k.node_id, k.person, k.started_at, k.ended_at, k.notes, k.outcome, k.left_to_do
     FROM calls k JOIN clients c ON c.id = k.client_id WHERE ${where} ORDER BY k.started_at DESC, k.id LIMIT 50`, values)
  if (!rows.length) return []
  const done = await db.query<RecordLine & { call_id: string }>(
    `SELECT k.id AS call_id, r.n, r.at, r.person, r.kind, r.node_id, r.node_label, r.client_id, r.what, r.reason, r.outcome
     FROM calls k JOIN record r ON r.client_id = k.client_id AND r.person_id = k.person_id AND r.n > k.from_n AND (k.to_n IS NULL OR r.n < k.to_n)
     WHERE k.id = ANY($1) AND NOT starts_with(r.kind, 'call.') AND NOT starts_with(r.kind, 'view.') ORDER BY r.n`, [rows.map((r) => r.id)])
  return rows.map((call) => ({ ...call, done: done.rows.filter((l) => l.call_id === call.id).map(({ call_id: _, ...l }) => l) }))
}

/** A look at a node is on record only while the person is on a call with its client, so that the call's history has it. */
export async function noteOnCall(db: Client, person: { id: string; name: string }, node: { id: string; label: string; client_id: string }, what: string) {
  const { rowCount } = await db.query('SELECT 1 FROM calls WHERE person_id = $1 AND client_id = $2 AND ended_at IS NULL', [person.id, node.client_id])
  if (rowCount) await addLine(db, { person, kind: 'node.checked', what, node, outcome: 'ok' })
}

/** The person's running call, if this session may see it. */
async function current(db: Client, personId: string, only: string | null): Promise<Call | null> {
  const [call] = await callsWhere(db, 'k.person_id = $1 AND k.ended_at IS NULL AND ($2::text IS NULL OR k.client_id = $2)', [personId, only])
  // Its notes stay as they are: they are being written in the call itself, and saving them must not lose any
  return call ? { ...call, done: ownLines(await ownWords(db, only), call.done) } : null
}

async function clientName(db: Client, clientId: string) {
  const { rows: [row] } = await db.query<{ name: string }>('SELECT name FROM clients WHERE id = $1', [clientId])
  if (!row) throw new Refused(404, 'not_found', 'There is no such client')
  return row.name
}

/** Turns the call view on. Not while on a call with somebody else: its bar would name them. */
async function view(db: Client, person: { id: string; name: string }, session: string, clientId: string) {
  const name = await clientName(db, clientId)
  const other = await db.query('SELECT 1 FROM calls WHERE person_id = $1 AND client_id <> $2 AND ended_at IS NULL', [person.id, clientId])
  if (other.rowCount) throw new Refused(409, 'changed', 'You are on a call with another client. End it first')
  await db.query('UPDATE sessions SET call_view_client_id = $2 WHERE token_hash = $1', [session, clientId])
  await addLine(db, { person, kind: 'view.on', what: `Turned the call view on for ${name}`, client_id: clientId, outcome: 'ok' })
}

export function callHistoryRoutes() {
  const running = z.strictObject({ call_id: id, notes: lines(4000, 0) })
  return [
    route('post', '/api/clients/:client/call-view', viewer, z.strictObject({ client: id }), async ({ db, person, session }, { client }) =>
      tx(db, async (sql) => { await view(sql, person, session.hash, client); return { ok: true } })),

    route('post', '/api/call-view/leave', viewer, z.strictObject({}), async ({ db, person, session, only }) => {
      if (!only) return { ok: true }
      return tx(db, async (sql) => {
        await sql.query('UPDATE sessions SET call_view_client_id = NULL WHERE token_hash = $1', [session.hash])
        await addLine(sql, { person, kind: 'view.off', what: `Left the call view for ${await clientName(sql, only)}`, client_id: only, outcome: 'ok' })
        return { ok: true }
      })
    }),

    route('get', '/api/calls/current', viewer, z.strictObject({}), async ({ db, person, only }) => ({ call: await current(db, person.id, only) })),

    route('post', '/api/clients/:client/calls', helper, z.strictObject({ client: id, node_id: id.nullable().default(null), call_view: z.boolean().default(false) }),
      async ({ db, person, session }, input) => tx(db, async (sql) => {
        const name = await clientName(sql, input.client)
        if (input.node_id && !(await sql.query('SELECT 1 FROM nodes WHERE id = $1 AND client_id = $2', [input.node_id, input.client])).rowCount) {
          throw new Refused(422, 'invalid', 'That node isn\'t this client\'s', ['node_id'])
        }
        if (input.call_view) await view(sql, person, session.hash, input.client)
        const callId = randomBytes(16).toString('hex')
        const { rowCount } = await sql.query(
          `INSERT INTO calls (id, client_id, node_id, person_id, person) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (person_id) WHERE ended_at IS NULL DO NOTHING`,
          [callId, input.client, input.node_id, person.id, person.name])
        if (!rowCount) throw new Refused(409, 'changed', 'You are on a call already. End it first')
        const from = await addLine(sql, { person, kind: 'call.started', what: `Started a call with ${name}`, client_id: input.client, outcome: 'ok' })
        await sql.query('UPDATE calls SET from_n = $2 WHERE id = $1', [callId, from])
        return { id: callId }
      })),

    route('post', '/api/calls/current/notes', helper, running, async ({ db, person, only }, input) => tx(db, async (sql) => {
      const call = await current(sql, person.id, only)
      if (call?.id !== input.call_id) throw new Refused(409, 'changed', 'That call has ended')
      if (call.notes === input.notes) return { ok: true }
      await sql.query('UPDATE calls SET notes = $2 WHERE id = $1', [call.id, input.notes])
      await addLine(sql, { person, kind: 'call.notes', what: `${call.client_name}: wrote notes for the call`, client_id: call.client_id, outcome: 'ok' })
      return { ok: true }
    })),

    route('post', '/api/calls/current/end', helper, running.extend({ outcome: line(200, 3), left_to_do: line(200, 0), add_problem: z.boolean() }),
      async ({ db, person, only }, input) => tx(db, async (sql) => {
        const call = await current(sql, person.id, only)
        if (call?.id !== input.call_id) throw new Refused(409, 'changed', 'That call has ended')
        const about = { person, client_id: call.client_id, outcome: 'ok' as const }
        if (input.add_problem && input.left_to_do) {
          await sql.query('INSERT INTO problems (id, client_id, node_id, title) VALUES ($1, $2, $3, $4)', [randomBytes(16).toString('hex'), call.client_id, call.node_id, input.left_to_do])
          await addLine(sql, { ...about, kind: 'problem.added', what: `${call.client_name}: added a problem` })
        }
        const to = await addLine(sql, { ...about, kind: 'call.ended', what: `Ended the call with ${call.client_name}` })
        const { rowCount } = await sql.query('UPDATE calls SET ended_at = now(), notes = $2, outcome = $3, left_to_do = $4, to_n = $5 WHERE id = $1 AND ended_at IS NULL',
          [call.id, input.notes, input.outcome, input.left_to_do, to])
        if (!rowCount) throw new Refused(409, 'changed', 'That call has ended')
        return { ok: true }
      })),
  ]
}
