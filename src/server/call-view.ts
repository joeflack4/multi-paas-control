/**
 * The call view: Joe may be sharing his screen, so a session in it gets nothing of any other client.
 * Closed by default: a route that isn't named here, and whose address names no client or node, is refused.
 * Every route passes here (http.ts), also ones that are added later.
 */
import type { Client } from './db.ts'
import { Refused } from './http.ts'

/** Hold nothing about any client. */
const OPEN = new Set([
  'post /api/auth/again/options', 'post /api/auth/again/verify', 'get /api/record/check', 'post /api/call-view/leave',
])
/** Answer for many clients, so each of these gets `ctx.only` and answers for that one. Add a route here only if it does. */
const NARROWED = new Set([
  'get /api/nodes', 'get /api/clients', 'get /api/home', 'get /api/record',
  'get /api/calls/current', 'post /api/calls/current/notes', 'post /api/calls/current/end', 'get /api/alerts',
])

const ofNode = async (db: Client, node: unknown) =>
  (await db.query<{ client_id: string }>('SELECT client_id FROM nodes WHERE id = $1', [node])).rows[0]?.client_id

/**
 * Another client's thing is answered like one that doesn't exist.
 * An address with `:client` or `:node` is about that one and nothing else: keep it so.
 */
export async function checkCallView(db: Client, only: string, method: string, path: string, input: Record<string, unknown>) {
  const key = `${method} ${path}`
  if (OPEN.has(key) || NARROWED.has(key)) return
  const parts = path.split('/')
  let thing: string
  let client: unknown
  if (parts.includes(':client')) [thing, client] = ['client', input.client]
  else if (parts.includes(':node')) [thing, client] = ['node', await ofNode(db, input.node)]
  else if (key === 'post /api/actions/preview') [thing, client] = ['node', await ofNode(db, (input.action as { node_id?: unknown }).node_id)]
  else if (key === 'post /api/actions/:id/confirm') {
    const { rows: [row] } = await db.query<{ client_id: string }>('SELECT n.client_id FROM actions a JOIN nodes n ON n.id = a.node_id WHERE a.id = $1', [input.id])
    ;[thing, client] = ['action', row?.client_id]
  } else throw new Refused(403, 'call_view', 'Leave the call view first')
  if (client !== only) throw new Refused(404, 'not_found', `There is no such ${thing}`)
}
