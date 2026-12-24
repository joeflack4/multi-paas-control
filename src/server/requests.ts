/** Requests from the public site, for people. Everything a customer typed is only passed on as text: it never becomes an id, a name of a file or a command. */
import { z } from 'zod'
import { ClientId, type PublicKeyLine, type SitePaymentLine, type SitePayments, type SiteDeletion, type SiteRequestFull, type SiteRequestGone, type SiteRequestLine, type SiteRequests } from '../shared/api.ts'
import { Payment, SiteRequest, SiteState } from '../shared/site-contract.ts'
import { PAGE } from './caps.ts'
import { tx, type Client, type Db } from './db.ts'
import { Refused, route } from './http.ts'
import { addLine } from './record.ts'
import { line } from './words.ts'

type Row = Kept | Gone
interface Gone extends Omit<Kept, 'customer_id' | 'contents' | 'deleted_at'> { customer_id: string | null; contents: null; deleted_at: Date }
interface Kept {
  request_id: string; customer_id: string; contents: SiteRequest; deleted_at: null; state: SiteRequestLine['state']; message: string; node_url: string | null
  received_at: Date; updated_at: Date; delete_after: Date; client_id: string | null; client_name: string | null; setup_id: string | null
}
const SELECT = `SELECT r.request_id, r.customer_id, r.contents, r.state, r.message, r.node_url, r.received_at, r.updated_at, r.deleted_at, c.id AS client_id, c.name AS client_name, s.id AS setup_id,
  (SELECT l.at + interval '27 months' FROM site_last_sent l WHERE l.customer_id = r.customer_id) AS delete_after
  FROM site_requests r LEFT JOIN site_customers sc ON sc.customer_id = r.customer_id LEFT JOIN clients c ON c.id = sc.client_id LEFT JOIN setups s ON s.request_id = r.request_id`

interface Paid { customer_id: string; event_id: string | null; at: Date; plan: string | null; payment: unknown }
/** Events, and what came with a request, as one list. `where` is written here and never comes from outside. */
const paid = (where: string, limit: string) => `
  (SELECT customer_id, event_id, happened_at AS at, contents->>'plan' AS plan, contents->'payment' AS payment, n FROM site_payments WHERE ${where} ORDER BY happened_at DESC, n DESC ${limit})
  UNION ALL
  (SELECT customer_id, NULL, least(created_at, received_at) AS at, contents->>'plan', contents->'payment', 0 FROM site_requests
    WHERE ${where} AND deleted_at IS NULL AND contents->'payment' <> 'null' ORDER BY least(created_at, received_at) DESC ${limit})`
/** Fails if what is kept isn't what the site may send, such as something from an older version. */
const paidLine = (r: Paid): SitePaymentLine => ({ event_id: r.event_id, at: r.at.toISOString(), plan: r.plan, payment: Payment.parse(r.payment) })

/** How it stands now, for each of these customers. */
async function newestPayments(db: Client, customers: string[]): Promise<Map<string, Paid>> {
  const { rows } = await db.query<Paid>(
    `SELECT p.* FROM unnest($1::text[]) AS c(id) CROSS JOIN LATERAL (${paid('customer_id = c.id', 'LIMIT 1')} ORDER BY at DESC, n DESC LIMIT 1) p`, [customers])
  return new Map(rows.map((r) => [r.customer_id, r]))
}
/** Every word about payment for these customers, newest first, a page at a time. */
async function payments(db: Client, customers: string[], skip = 0): Promise<SitePayments> {
  const { rows } = await db.query<Paid>(`SELECT * FROM (${paid('customer_id = ANY($1)', '')}) p ORDER BY at DESC, n DESC, event_id LIMIT $2 OFFSET $3`, [customers, PAGE.payments + 1, skip])
  return { payments: shown(rows.slice(0, PAGE.payments), paidLine).good, next: rows.length > PAGE.payments ? skip + PAGE.payments : null }
}

/** One bad row never takes a list down. */
function shown<T, L>(rows: T[], make: (row: T) => L): { good: L[]; skipped: number } {
  const good = rows.flatMap((row) => { try { return [make(row)] } catch { return [] } })
  return { good, skipped: rows.length - good.length }
}

function toLine(row: Kept, newest: Paid | undefined): SiteRequestLine {
  const { kind, company, contact_name, contact_email, contact_email_verified, plan, node } = SiteRequest.parse(row.contents)
  return {
    request_id: row.request_id, kind, company, contact_name, contact_email, contact_email_verified, plan, sensitive_data: node?.sensitive_data ?? null, payment: newest ? paidLine(newest).payment : null,
    state: row.state, received_at: row.received_at.toISOString(), updated_at: row.updated_at.toISOString(),
    client: row.client_id ? { id: row.client_id, name: row.client_name! } : null,
    delete_after: row.client_id ? null : row.delete_after.toISOString(),
  }
}

/** Newest first. `before` is the id of the last one that was read. */
export async function readRequests(db: Client, f: { client?: string; state?: SiteRequestLine['state']; before?: string }, limit = PAGE.requests): Promise<SiteRequests> {
  const { rows } = await db.query<Kept>(
    `${SELECT} WHERE r.deleted_at IS NULL AND ($1::text IS NULL OR c.id = $1) AND ($2::text IS NULL OR r.state = $2)
       AND ($3::text IS NULL OR (r.received_at, r.request_id) < (SELECT b.received_at, b.request_id FROM site_requests b WHERE b.request_id = $3))
     ORDER BY r.received_at DESC, r.request_id DESC LIMIT $4`, [f.client, f.state, f.before, limit + 1])
  const page = rows.slice(0, limit)
  const newest = await newestPayments(db, [...new Set(page.map((r) => r.customer_id))])
  const { good, skipped } = shown(page, (r) => toLine(r, newest.get(r.customer_id)))
  return { requests: good, next: rows.length > limit ? page.at(-1)!.request_id : null, skipped }
}

async function full(db: Client, id: string): Promise<SiteRequestFull | SiteRequestGone> {
  const { rows: [row] } = await db.query<Row>(`${SELECT} WHERE r.request_id = $1`, [id])
  if (!row) throw noRequest()
  if (row.contents === null) {
    return { request_id: row.request_id, state: row.state, deleted_at: row.deleted_at.toISOString(), client: row.client_id ? { id: row.client_id, name: row.client_name! } : null, setup_id: row.setup_id }
  }
  const newest = (await newestPayments(db, [row.customer_id])).get(row.customer_id)
  const { good: [line] } = shown([row], (r) => toLine(r, newest))
  if (!line) throw new Refused(500, 'failed', 'What is kept of this request makes no sense, so it can\'t be shown')
  const paid = await payments(db, [row.customer_id])
  return { ...line, deleted_at: null, contents: row.contents, message: row.message, node_url: row.node_url, payments: paid.payments, payments_next: paid.next, setup_id: row.setup_id }
}
const noRequest = () => new Refused(404, 'not_found', 'There is no such request')

/** At start and once a day: old events, and the safety net for what the site never asks to delete, 27 months after it last sent anything about somebody. Returns how many customers. */
export async function cleanIntake(db: Db): Promise<number> {
  const { rows: [row] } = await db.query<{ n: number }>('SELECT site_forget_old() AS n')
  await db.query('SELECT intake_clean()')
  return row!.n
}

export async function readDeletions(db: Client): Promise<{ deletions: SiteDeletion[]; more: boolean }> {
  const { rows } = await db.query<{ delete_id: string; at: Date; request_id: string | null; client_id: string; client_name: string }>(
    `SELECT d.delete_id, d.received_at AS at, d.request_id, c.id AS client_id, c.name AS client_name FROM site_deletes d JOIN clients c ON c.id = d.client_id WHERE d.seen_at IS NULL ORDER BY d.received_at DESC LIMIT $1`, [PAGE.home + 1])
  const deletions = rows.slice(0, PAGE.home).map((r) => ({ delete_id: r.delete_id, at: r.at.toISOString(), request_id: r.request_id, client: { id: r.client_id, name: r.client_name } }))
  return { deletions, more: rows.length > PAGE.home }
}

/** Locked: the site may ask to delete it at the same moment. */
async function there(db: Client, id: string): Promise<{ customer_id: string }> {
  const { rows: [row] } = await db.query<{ customer_id: string; deleted_at: Date | null }>('SELECT customer_id, deleted_at FROM site_requests WHERE request_id = $1 FOR NO KEY UPDATE', [id])
  if (!row) throw noRequest()
  if (row.deleted_at) throw new Refused(409, 'changed', 'The site deleted this request')
  return row
}

const viewer = { role: 'viewer' } as const
const owner = { role: 'owner' } as const
const request = z.string().regex(/^[0-9a-f]{32}$/)
const skip = z.coerce.number().int().min(0).max(1_000_000).default(0)
/** For the customer to read: lines are fine, other control characters aren't. */
const message = z.string().trim().min(1).max(500).refine((text) => !/[^\P{Cc}\n]|\p{Cs}/u.test(text))
const https = z.url({ protocol: /^https$/ }).max(300).refine((text) => { const { username, password } = new URL(text); return !username && !password })

export const requestRoutes = () => [
  route('get', '/api/requests', viewer, z.strictObject({ client: z.string().min(1).max(80).optional(), state: SiteState.optional(), before: request.optional() }), ({ db }, input) => readRequests(db, input)),
  route('get', '/api/requests/:request', viewer, z.strictObject({ request }), ({ db }, input) => full(db, input.request)),
  route('get', '/api/requests/:request/payments', viewer, z.strictObject({ request, skip }), async ({ db }, input) => {
    const { rows: [row] } = await db.query<{ customer_id: string | null }>('SELECT customer_id FROM site_requests WHERE request_id = $1 AND deleted_at IS NULL', [input.request])
    if (!row?.customer_id) throw noRequest()
    return payments(db, [row.customer_id], input.skip)
  }),

  // Saved at once. The record says that it changed, not the words: it's kept forever, and a request isn't
  route('post', '/api/requests/:request/answer', owner, z.strictObject({ request, state: SiteState, message, node_url: https.nullable() })
    .refine((r) => r.node_url === null || r.state === 'ready', { path: ['node_url'] }), ({ db, person }, input) => tx(db, async (client) => {
    await there(client, input.request)
    await client.query('UPDATE site_requests SET state = $2, message = $3, node_url = $4, updated_at = now() WHERE request_id = $1',
      [input.request, input.state, input.message, input.node_url])
    const now = await full(client, input.request)
    await addLine(client, { person, kind: 'request.answer', what: `Told the customer of request ${input.request}: ${input.state.replaceAll('_', ' ')}`, client_id: now.client?.id, outcome: 'ok' })
    return now
  })),

  // The id is what the person typed here. With a name it's a new client, without one it must exist
  route('post', '/api/requests/:request/client', owner, z.strictObject({ request, client_id: ClientId, name: line(120).nullable() }), ({ db, person }, input) => tx(db, async (client) => {
    const row = await there(client, input.request)
    const { rowCount: started } = await client.query('SELECT 1 FROM setups s JOIN site_requests r USING (request_id) WHERE r.customer_id = $1 AND s.client_id <> $2', [row.customer_id, input.client_id])
    if (started) throw new Refused(409, 'changed', 'A setup for this customer has started already, under another client')
    const say = (what: string) => addLine(client, { person, kind: 'client.linked', what, client_id: input.client_id, outcome: 'ok' })
    if (input.name !== null) {
      const { rowCount } = await client.query('INSERT INTO clients (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [input.client_id, input.name])
      if (!rowCount) throw new Refused(422, 'invalid', 'There is a client with this id already', ['client_id'])
      await say(`Made the client ${input.client_id} from a request`)
    } else if (!(await client.query('SELECT 1 FROM clients WHERE id = $1', [input.client_id])).rowCount) throw new Refused(404, 'not_found', 'There is no such client')
    await client.query('INSERT INTO site_customers (customer_id, client_id) VALUES ($1, $2) ON CONFLICT (customer_id) DO UPDATE SET client_id = $2, linked_at = now()', [row.customer_id, input.client_id])
    await say(`Linked request ${input.request} and its customer to the client ${input.client_id}`)
    return full(client, input.request)
  })),

  route('get', '/api/clients/:client/payments', viewer, z.strictObject({ client: z.string().min(1).max(80), skip }), async ({ db }, input) => {
    const { rows } = await db.query<{ customer_id: string }>('SELECT customer_id FROM site_customers WHERE client_id = $1', [input.client])
    return payments(db, rows.map((r) => r.customer_id), input.skip)
  }),
  route('post', '/api/site-deletions/:deletion/seen', owner, z.strictObject({ deletion: request }), ({ db, person }, input) => tx(db, async (client) => {
    const { rows: [row] } = await client.query<{ client_id: string }>('UPDATE site_deletes SET seen_at = now() WHERE delete_id = $1 AND client_id IS NOT NULL AND seen_at IS NULL RETURNING client_id', [input.deletion])
    if (!row) throw new Refused(404, 'not_found', 'There is no such deletion')
    await addLine(client, { person, kind: 'site.seen', what: 'Saw that the site deleted what it had sent about this client', client_id: row.client_id, outcome: 'ok' })
    return { ok: true }
  })),
  route('get', '/api/site-keys', viewer, z.strictObject({}), async ({ db }) => ({
    keys: (await db.query<PublicKeyLine>('SELECT kid, public_key, created_at, retired_at FROM site_keys ORDER BY retired_at IS NOT NULL, created_at DESC')).rows,
  })),
]
