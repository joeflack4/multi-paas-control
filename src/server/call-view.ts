/**
 * The call view: Joe may be sharing his screen, so a session in it gets nothing of any other client.
 * Closed by default: a route that isn't named here, and whose address names no client or node, is refused.
 * Every route passes here (http.ts), also ones that are added later.
 */
import type { Call, RecordLine } from '../shared/api.ts'
import type { Client } from './db.ts'
import { Refused } from './http.ts'

/** Hold nothing about any client. */
export const OPEN = new Set([
  'post /api/auth/again/options', 'post /api/auth/again/verify', 'get /api/record/check', 'post /api/call-view/leave',
])
/** Answer for many clients, so each of these gets `ctx.only` and answers for that one. Add a route here only if it does. */
export const NARROWED = new Set([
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
  else if (key === 'post /api/actions/preview') {
    const { type, node_id } = input.action as { type: string; node_id?: unknown }
    // The id for a new node is only a wish, about a setup that may be anybody's
    ;[thing, client] = ['node', type === 'node.create' ? undefined : await ofNode(db, node_id)]
  } else if (key === 'post /api/actions/:id/confirm') {
    const { rows: [row] } = await db.query<{ client_id: string }>('SELECT n.client_id FROM actions a JOIN nodes n ON n.id = a.node_id WHERE a.id = $1', [input.id])
    ;[thing, client] = ['action', row?.client_id]
  } else throw new Refused(403, 'call_view', 'Leave the call view first')
  if (client !== only) throw new Refused(404, 'not_found', `There is no such ${thing}`)
}

/** Each word stands between two spaces of its own, so that a name is only found as whole words. "Pine-Dental" and "pine dental" are the same. */
const plain = (text: string) => (text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => ` ${word} `).join('')

/**
 * What people typed about this client may name another one, by its name, its id or the id of a node. In the call view such a thing is left out whole:
 * with a part taken out, somebody could save it like that. Outside the view everything stays.
 */
export async function ownWords(db: Client, only: string | null) {
  if (!only) return <T>(rows: T[], _words: (row: T) => (string | null)[]) => rows
  const { rows } = await db.query<{ own: boolean; word: string }>(
    `SELECT id = $1 AS own, unnest(ARRAY[id, name]) AS word FROM clients UNION ALL SELECT client_id = $1, id FROM nodes`, [only])
  const words = (own: boolean) => rows.filter((r) => r.own === own).map((r) => plain(r.word)).filter(Boolean)
  // The longest first. Its own name goes out before the look, as another's may be a part of it
  const own = words(true).sort((a, b) => b.length - a.length)
  const others = words(false)
  const names = (text: string) => {
    const rest = own.reduce((left, word) => left.replaceAll(word, '|'), plain(text))
    return others.some((word) => rest.includes(word))
  }
  return <T>(rows: T[], words: (row: T) => (string | null)[]) => rows.filter((row) => !words(row).some((text) => text && names(text)))
}
type OwnWords = Awaited<ReturnType<typeof ownWords>>
export const ownLines = <L extends Pick<RecordLine, 'what' | 'reason'>>(fit: OwnWords, lines: L[]) => fit(lines, (l) => [l.what, l.reason])
export const ownCalls = (fit: OwnWords, calls: Call[]) =>
  fit(calls, (k) => [k.notes, k.outcome, k.left_to_do]).map((k) => ({ ...k, done: ownLines(fit, k.done) }))
