/** Requests from the public site, for people. Everything a customer typed is only passed on as text: it never becomes an id, a name of a file or a command. */
import { z } from 'zod'
import { ClientId, type PublicKeyLine, type SitePaymentLine, type SiteRequestFull, type SiteRequestLine } from '../shared/api.ts'
import { SiteState, type SitePayment, type SiteRequest } from '../shared/site-contract.ts'
import { tx, type Client, type Db } from './db.ts'
import { Refused, route } from './http.ts'
import { addLine } from './record.ts'
import { line } from './words.ts'

/** Requests of people who never became a client, and what the site said about their payments, are deleted after this. */
export const KEEP_DAYS = 90

interface Row {
  request_id: string; customer_id: string; contents: SiteRequest; state: SiteRequestLine['state']; message: string; node_url: string | null
  received_at: Date; updated_at: Date; client_id: string | null; client_name: string | null; setup_id: string | null
}
const SELECT = `SELECT r.request_id, r.customer_id, r.contents, r.state, r.message, r.node_url, r.received_at, r.updated_at, c.id AS client_id, c.name AS client_name, s.id AS setup_id
  FROM site_requests r LEFT JOIN site_customers sc ON sc.customer_id = r.customer_id LEFT JOIN clients c ON c.id = sc.client_id LEFT JOIN setups s ON s.request_id = r.request_id`

/** Every word about payment for these customers, newest first: events, and what came with a request. */
async function payments(db: Client, customers: string[]): Promise<Map<string, SitePaymentLine[]>> {
  const { rows } = await db.query<{ customer_id: string; event_id: string | null; at: Date; contents: Pick<SitePayment, 'plan'> & { payment: SiteRequest['payment'] } }>(
    `SELECT customer_id, event_id, happened_at AS at, contents, n FROM site_payments WHERE customer_id = ANY($1)
     UNION ALL SELECT customer_id, NULL, least((contents->>'created_at')::timestamptz, received_at), contents, 0 FROM site_requests WHERE customer_id = ANY($1) AND contents->'payment' <> 'null'
     ORDER BY at DESC, n DESC`, [customers])
  const found = new Map<string, SitePaymentLine[]>(customers.map((c) => [c, []]))
  for (const r of rows) found.get(r.customer_id)!.push({ event_id: r.event_id, at: r.at.toISOString(), plan: r.contents.plan, payment: r.contents.payment })
  return found
}

function toLine(row: Row, paid: SitePaymentLine[]): SiteRequestLine {
  const { kind, company, contact_name, contact_email, contact_email_verified, plan, node } = row.contents
  return {
    request_id: row.request_id, kind, company, contact_name, contact_email, contact_email_verified, plan, sensitive_data: node?.sensitive_data ?? null, payment: paid[0]?.payment ?? null,
    state: row.state, received_at: row.received_at.toISOString(), updated_at: row.updated_at.toISOString(),
    client: row.client_id ? { id: row.client_id, name: row.client_name! } : null,
    deleted_at: row.client_id ? null : new Date(row.received_at.getTime() + KEEP_DAYS * 86_400_000).toISOString(),
  }
}

/** Newest first. */
export async function readRequests(db: Client, f: { client?: string; state?: SiteRequestLine['state'] }): Promise<SiteRequestLine[]> {
  const { rows } = await db.query<Row>(`${SELECT} WHERE ($1::text IS NULL OR c.id = $1) AND ($2::text IS NULL OR r.state = $2) ORDER BY r.received_at DESC, r.request_id LIMIT 500`, [f.client, f.state])
  const paid = await payments(db, [...new Set(rows.map((r) => r.customer_id))])
  return rows.map((r) => toLine(r, paid.get(r.customer_id)!))
}

async function full(db: Client, id: string): Promise<SiteRequestFull> {
  const { rows: [row] } = await db.query<Row>(`${SELECT} WHERE r.request_id = $1`, [id])
  if (!row) throw new Refused(404, 'not_found', 'There is no such request')
  const paid = (await payments(db, [row.customer_id])).get(row.customer_id)!
  return { ...toLine(row, paid), contents: row.contents, message: row.message, node_url: row.node_url, payments: paid, setup_id: row.setup_id }
}

/** At start and once a day. Also forgets passes that have ended. */
export async function cleanIntake(db: Db): Promise<{ requests: number; payments: number }> {
  const old = (table: string) => `DELETE FROM ${table} t WHERE t.received_at < now() - make_interval(days => $1) AND NOT EXISTS (SELECT 1 FROM site_customers c WHERE c.customer_id = t.customer_id)`
  const requests = await db.query(old('site_requests'), [KEEP_DAYS])
  const paid = await db.query(old('site_payments'), [KEEP_DAYS])
  await db.query(`DELETE FROM intake_passes WHERE ends_at < now() - interval '10 minutes'`)
  return { requests: requests.rowCount ?? 0, payments: paid.rowCount ?? 0 }
}

const viewer = { role: 'viewer' } as const
const owner = { role: 'owner' } as const
const request = z.string().regex(/^[0-9a-f]{32}$/)
/** For the customer to read: lines are fine, other control characters aren't. */
const message = z.string().trim().min(1).max(500).refine((text) => !/[^\P{Cc}\n]|\p{Cs}/u.test(text))
const https = z.url({ protocol: /^https$/ }).max(300).refine((text) => { const { username, password } = new URL(text); return !username && !password })

export const requestRoutes = () => [
  route('get', '/api/requests', viewer, z.strictObject({ client: z.string().min(1).max(80).optional() }), async ({ db }, input) => {
    return { requests: await readRequests(db, input) }
  }),
  route('get', '/api/requests/:request', viewer, z.strictObject({ request }), ({ db }, input) => full(db, input.request)),

  // Saved at once. The record says that it changed, not the words: it's kept forever, and a request isn't
  route('post', '/api/requests/:request/answer', owner, z.strictObject({ request, state: SiteState, message, node_url: https.nullable() })
    .refine((r) => r.node_url === null || r.state === 'ready', { path: ['node_url'] }), ({ db, person }, input) => tx(db, async (client) => {
    const { rowCount } = await client.query('UPDATE site_requests SET state = $2, message = $3, node_url = $4, updated_at = now() WHERE request_id = $1',
      [input.request, input.state, input.message, input.node_url])
    if (!rowCount) throw new Refused(404, 'not_found', 'There is no such request')
    const now = await full(client, input.request)
    await addLine(client, { person, kind: 'request.answer', what: `Told the customer of request ${input.request}: ${input.state.replaceAll('_', ' ')}`, client_id: now.client?.id, outcome: 'ok' })
    return now
  })),

  // The id is what the person typed here. With a name it's a new client, without one it must exist
  route('post', '/api/requests/:request/client', owner, z.strictObject({ request, client_id: ClientId, name: line(120).nullable() }), ({ db, person }, input) => tx(db, async (client) => {
    const { rows: [row] } = await client.query<{ customer_id: string }>('SELECT customer_id FROM site_requests WHERE request_id = $1', [input.request])
    if (!row) throw new Refused(404, 'not_found', 'There is no such request')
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

  route('get', '/api/clients/:client/payments', viewer, z.strictObject({ client: z.string().min(1).max(80) }), async ({ db }, input) => {
    const { rows } = await db.query<{ customer_id: string }>('SELECT customer_id FROM site_customers WHERE client_id = $1', [input.client])
    const all = [...(await payments(db, rows.map((r) => r.customer_id))).values()].flat()
    return { payments: all.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) }
  }),
  route('get', '/api/site-keys', viewer, z.strictObject({}), async ({ db }) => ({
    keys: (await db.query<PublicKeyLine>('SELECT kid, public_key, created_at, retired_at FROM site_keys ORDER BY retired_at IS NOT NULL, created_at DESC')).rows,
  })),
]
