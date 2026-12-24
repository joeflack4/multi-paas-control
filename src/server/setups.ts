/** Setups: a checklist for bringing a node to life. Most steps are done by hand and ticked off. Control does a few itself. */
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { Agreed, type ClientName, type PublicKeyLine, type Setup, type SetupFinding, type SetupLine } from '../shared/api.ts'
import { Check, type Status } from '../shared/node-protocol.ts'
import { named } from '../shared/quote.ts'
import { NODE } from './caps.ts'
import type { Config } from './config.ts'
import { tx, type Client, type Db } from './db.ts'
import { Refused, route } from './http.ts'
import { within, type NodeAnswer, type NodeClient } from './node-client.ts'
import { nodeState } from './node-state.ts'
import { getNode, problemWords, readStatus, type NodeRow } from './nodes.ts'
import { addLine } from './record.ts'
import { STEPS, withState, type StepRow } from './setup-steps.ts'

interface Row {
  id: string; client_id: string; client_name: string; request_id: string | null; node_id: string | null; connection: Agreed['connection']; database: Agreed['database']
  created_at: Date; created_by: string; finished_at: Date | null; steps: (Omit<StepRow, 'done_at'> & { done_at: string | null })[]
}
const SELECT = `SELECT s.*, c.name AS client_name, coalesce((SELECT jsonb_agg(t) FROM setup_steps t WHERE t.setup_id = s.id), '[]') AS steps FROM setups s JOIN clients c ON c.id = s.client_id`

function toLine(row: Row): { line: SetupLine; steps: Setup['steps'] } {
  const steps = withState(row.steps.map((s) => ({ ...s, done_at: s.done_at ? new Date(s.done_at) : null })))
  return {
    steps,
    line: {
      id: row.id, client: { id: row.client_id, name: row.client_name }, request_id: row.request_id, node_id: row.node_id, connection: row.connection, database: row.database,
      created_at: row.created_at.toISOString(), created_by: row.created_by, finished_at: row.finished_at?.toISOString() ?? null,
      done: steps.filter((s) => s.state !== 'open').length, steps_total: steps.length, next: steps.find((s) => s.state === 'open' && !s.waits_for.length)?.title ?? null,
    },
  }
}

/** The shape is clients/example.json in MultiPaaS. Made only of the client's id, which a person here chose, and fixed words. */
const clientFile = (client: string, database: string) => `${JSON.stringify({
  client, enabled: false, host: 'cloudrun', database, version: 'main', model: { name: 'set-per-client', backup_providers: [] }, limits: { usd_per_day: 1, runs_per_minute: 10 },
  secrets: { DATABASE_URL: `${client}-agents-database-url:latest`, MODEL_API_KEY: `${client}-agents-model-key:latest`, APP_KEY: `${client}-agents-app-key:latest` },
}, null, 2)}\n`

async function full(db: Client, config: Config, id: string): Promise<Setup> {
  const { rows: [row] } = await db.query<Row>(`${SELECT} WHERE s.id = $1`, [id])
  if (!row) throw new Refused(404, 'not_found', 'There is no such setup')
  const { line, steps } = toLine(row)
  const node = row.node_id ? await getNode(db, row.node_id) : null
  // Only the public halves are asked for
  const keys = node ? (await db.query<{ kid: string; public_key: string }>('SELECT kid, public_key FROM node_keys WHERE node_id = $1 AND retired_at IS NULL ORDER BY created_at', [node.id])).rows : []
  const eventKeys = node ? (await db.query<PublicKeyLine>('SELECT kid, public_key, created_at, retired_at FROM node_event_keys WHERE node_id = $1 ORDER BY retired_at IS NOT NULL, created_at DESC', [node.id])).rows : []
  return {
    ...line, steps, node: node && { label: node.label, base_url: node.base_url },
    settings: node && [
      { name: 'AGENTS_CONTROL_PUBLIC_KEYS', value: JSON.stringify(Object.fromEntries(keys.map((k) => [k.kid, k.public_key]))) },
      { name: 'AGENTS_CONTROL_NODE', value: node.id },
      { name: 'AGENTS_CONTROL_URL', value: config.origin },
      { name: 'AGENTS_CONTROL_CONNECTION', value: row.connection },
    ],
    file: clientFile(row.client_id, row.database), event_keys: eventKeys,
  }
}

export async function markDone(db: Client, setupId: string, step: string, by: string) {
  await db.query(`UPDATE setup_steps SET state = 'done', done_at = now(), done_by = $3 WHERE setup_id = $1 AND step = $2`, [setupId, step, by])
}

/** Locked, so that two people ticking at once don't pass each other. */
async function open(db: Client, id: string): Promise<Row> {
  const { rowCount } = await db.query('SELECT 1 FROM setups WHERE id = $1 FOR UPDATE', [id])
  const { rows: [row] } = rowCount ? await db.query<Row>(`${SELECT} WHERE s.id = $1`, [id]) : { rows: [] }
  if (!row) throw new Refused(404, 'not_found', 'There is no such setup')
  if (row.finished_at) throw new Refused(409, 'changed', 'This setup is finished')
  return row
}

const waits = (titles: string[]) => new Refused(409, 'changed', `First: ${titles.slice(0, 3).join(', ')}${titles.length > 3 ? ` and ${titles.length - 3} more` : ''}`)

/** Is the answer from the node we mean, and with the connection that was agreed? */
function contact(agreed: Row['connection'], answer: NodeAnswer<Status>): SetupFinding[] {
  if (!answer.ok && answer.code === 'switched_off') {
    return [{ ok: agreed === 'off', words: agreed === 'off' ? 'The node answers, and the connection is off, as agreed' : `The node answers, but the connection is off. Agreed was: ${agreed}` }]
  }
  if (!answer.ok) return [{ ok: false, words: answer.other ? 'Another node answers at this address' : problemWords(answer.code) }]
  const { mode } = answer.value.connection
  return [
    { ok: true, words: 'The right node answers' },
    { ok: mode === agreed, words: mode === agreed ? `The connection is as agreed: ${mode}` : `The connection is ${mode}. Agreed was: ${agreed}` },
  ]
}

async function look(db: Db, ask: NodeClient, node: NodeRow, person: { id: string; name: string }, agreed: Row['connection'], last: boolean): Promise<SetupFinding[]> {
  const answer = await readStatus(db, ask, node, person)
  const findings = contact(agreed, answer)
  if (!last || !answer.ok) return findings
  const { state, why } = nodeState({ status: answer.value, seen_at: new Date(), tried_at: new Date(), problem: null })
  findings.push({ ok: state === 'healthy', words: state === 'healthy' ? 'The node is healthy' : why ?? 'The node isn\'t healthy' })
  if (answer.value.can.includes('check')) {
    const own = await ask({ node, person, use: 'read', method: 'GET', path: '/control/v1/check', schema: Check })
    if (!own.ok) findings.push({ ok: false, words: `Its own check didn't work: ${problemWords(own.code)}` })
    else findings.push(...own.value.checks.map((c) => ({ ok: c.ok !== false, words: `Its own check of ${named(c.name)}: ${c.ok ? 'fine' : c.ok === null ? 'not known' : 'failed'}` })))
  }
  return findings
}

const viewer = { role: 'viewer' } as const
const owner = { role: 'owner' } as const
const setup = z.string().regex(/^[0-9a-f]{32}$/)
const note = z.string().trim().max(2000).refine((text) => !/[^\P{Cc}\n]|\p{Cs}/u.test(text))

export const setupRoutes = (ask: NodeClient) => [
  route('get', '/api/setups', viewer, z.strictObject({}), async ({ db }) => ({
    setups: (await db.query<Row>(`${SELECT} ORDER BY s.finished_at IS NOT NULL, s.created_at DESC`)).rows.map((r) => toLine(r).line),
    clients: (await db.query<ClientName>('SELECT id, name FROM clients ORDER BY name')).rows,
  })),
  route('get', '/api/setups/:setup', viewer, z.strictObject({ setup }), ({ db, config }, input) => full(db, config, input.setup)),

  route('post', '/api/setups', owner, Agreed.extend({ client_id: z.string().min(1).max(80), request_id: setup.nullable() }), ({ db, config, person }, input) => tx(db, async (client) => {
    if (!(await client.query('SELECT 1 FROM clients WHERE id = $1', [input.client_id])).rowCount) throw new Refused(404, 'not_found', 'There is no such client')
    if (input.request_id) {
      const { rowCount } = await client.query('SELECT 1 FROM site_requests r JOIN site_customers c USING (customer_id) WHERE r.request_id = $1 AND c.client_id = $2 AND r.deleted_at IS NULL', [input.request_id, input.client_id])
      if (!rowCount) throw new Refused(409, 'changed', 'Link the request to this client first')
    }
    const id = randomBytes(16).toString('hex')
    const { rowCount } = await client.query('INSERT INTO setups (id, client_id, request_id, connection, database, created_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING',
      [id, input.client_id, input.request_id, input.connection, input.database, person.name])
    if (!rowCount) throw new Refused(409, 'changed', 'This request has a setup already')
    await client.query('INSERT INTO setup_steps (setup_id, step) SELECT $1, unnest($2::text[])', [id, STEPS.map((s) => s.step)])
    await addLine(client, { person, kind: 'setup.started', what: `Started the setup ${id}`, client_id: input.client_id, outcome: 'ok' })
    return full(client, config, id)
  })),

  route('post', '/api/setups/:setup/agreed', owner, Agreed.extend({ setup }), ({ db, config, person }, input) => tx(db, async (client) => {
    const row = await open(client, input.setup)
    if (row.node_id && input.database !== row.database) throw new Refused(409, 'changed', 'The node is made already, so its database can\'t be changed here')
    await client.query('UPDATE setups SET connection = $2, database = $3 WHERE id = $1', [row.id, input.connection, input.database])
    await addLine(client, { person, kind: 'setup.changed', what: `Setup ${row.id}: connection ${input.connection}, database ${input.database}`, client_id: row.client_id, outcome: 'ok' })
    return full(client, config, row.id)
  })),

  route('post', '/api/setups/:setup/steps/:step', owner, z.strictObject({ setup, step: z.string().max(40), state: z.enum(['open', 'done', 'skipped']).optional(), note: note.optional() }), ({ db, config, person }, input) => tx(db, async (client) => {
    const row = await open(client, input.setup)
    const step = toLine(row).steps.find((s) => s.step === input.step)
    if (!step) throw new Refused(404, 'not_found', 'There is no such step')
    if (input.note !== undefined && input.note !== step.note) {
      await client.query('UPDATE setup_steps SET note = $3 WHERE setup_id = $1 AND step = $2', [row.id, step.step, input.note])
      await addLine(client, { person, kind: 'setup.step', what: `Setup ${row.id}: changed the note of "${step.title}"`, client_id: row.client_id, outcome: 'ok' })
    }
    if (input.state !== undefined && input.state !== step.state) {
      // Control's own steps are done by doing them. One that was skipped can be opened again
      if (input.state === 'skipped' ? !step.may_skip : step.who === 'control' && !(step.state === 'skipped' && input.state === 'open')) throw new Refused(409, 'not_allowed', 'Control does this step itself')
      if (input.state === 'done' && step.waits_for.length) throw waits(step.waits_for)
      const done = input.state !== 'open'
      await client.query('UPDATE setup_steps SET state = $3, done_at = $4, done_by = $5 WHERE setup_id = $1 AND step = $2', [row.id, step.step, input.state, done ? new Date() : null, done ? person.name : null])
      await addLine(client, { person, kind: 'setup.step', what: `Setup ${row.id}: "${step.title}" is ${{ open: 'open again', done: 'done', skipped: 'not needed' }[input.state]}`, client_id: row.client_id, outcome: 'ok' })
    }
    return full(client, config, row.id)
  })),

  // Asks the node, and ticks the step only if everything is fine. Changes nothing at the node
  route('post', '/api/setups/:setup/check', owner, z.strictObject({ setup, step: z.enum(['contact', 'last']) }), async ({ db, config, person }, input) => {
    const ready = (row: Row) => {
      const { waits_for } = toLine(row).steps.find((s) => s.step === input.step)!
      if (waits_for.length) throw waits(waits_for)
      return row
    }
    const before = ready(await tx(db, (client) => open(client, input.setup)))
    const node = await getNode(db, before.node_id!)
    const findings = await look(db, within(ask, NODE.allMs), node, person, before.connection, input.step === 'last')
    const fine = findings.every((f) => f.ok)
    return tx(db, async (client) => {
      const row = ready(await open(client, input.setup))
      if (row.connection !== before.connection) throw new Refused(409, 'changed', 'What was agreed changed in between. Check again')
      if (fine) {
        await markDone(client, row.id, input.step, person.name)
        if (input.step === 'last') await client.query('UPDATE setups SET finished_at = now() WHERE id = $1', [row.id])
      }
      await addLine(client, { person, kind: 'setup.check', what: `Setup ${row.id}: ${input.step === 'last' ? 'last check' : 'first contact'}`, node, outcome: fine ? 'ok' : 'failed' })
      return { findings, setup: await full(client, config, row.id) }
    })
  }),
]
