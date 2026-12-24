/**
 * The only part that strangers can reach: requests and payments from the public site, events from nodes. It takes signed passes and nothing else.
 * It knows no session and no person, and has its own database user (`control_intake`), so it can later run as its own process.
 * What a sender wrote never goes into a log or an error.
 */
import { Router, type NextFunction, type Request, type Response } from 'express'
import { NodeEvents } from '../shared/node-protocol.ts'
import { CONTROL, sha256, SITE, verifyPass, type PassClaims } from '../shared/pass.ts'
import { SiteDelete, SitePayment, SiteRequest, type SiteRequestState } from '../shared/site-contract.ts'
import { connect, tx, type Client, type Db } from './db.ts'
import { knownData } from './event-words.ts'
import { limiter, Refused } from './http.ts'

export interface IntakeOptions {
  db: Db // Connected as control_intake
  now?: () => number // For tests, in milliseconds
  perAddress?: number; perKey?: number // Requests a minute
}

const MAX_REQUEST = 32 * 1024
const MAX_EVENTS = 64 * 1024
const READ_MS = 10_000

class No extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields?: string[]) { super(message) }
}
// One answer for every kind of wrong pass, so that it tells nothing
const wrongPass = () => new No(401, 'wrong_pass', 'This pass is not valid')
const notFound = () => new No(404, 'not_found', 'There is nothing here')

/** The bytes as they arrived. Looks at the announced length first, and stops at the limit: Express's own reader would take in the rest before it answers. */
function read(req: Request, limit: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const tooLong = () => { req.pause(); fail(new No(413, 'too_long', 'That is too long')) }
    if (Number(req.get('content-length') ?? 0) > limit) return tooLong()
    const parts: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => req.destroy(), READ_MS)
    req.on('data', (part: Buffer) => {
      size += part.length
      if (size > limit) { clearTimeout(timer); return tooLong() }
      parts.push(part)
    })
    req.on('end', () => { clearTimeout(timer); done(Buffer.concat(parts)) })
    req.on('error', (error) => { clearTimeout(timer); fail(error) })
  })
}

/** The key id that a token names. Only used to look for keys: the signature decides. */
function kidOf(token: string): string | null {
  if (token.length > 8192) return null
  try {
    const { kid } = JSON.parse(Buffer.from(token.split('.', 1)[0]!, 'base64url').toString('utf8')) as { kid?: unknown }
    return typeof kid === 'string' && /^[\w.-]{1,64}$/.test(kid) ? kid : null
  } catch { return null }
}

/** Postgres can't keep these two in JSON, and no honest sender writes them. */
function storable(value: unknown): boolean {
  if (typeof value === 'string') return !/[\0\p{Cs}]/u.test(value)
  if (typeof value !== 'object' || value === null) return true
  return Object.entries(value).every(([key, v]) => storable(key) && storable(v))
}

function understood<T>(body: Buffer, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[] }[] } } }): T {
  let json: unknown
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) } catch { throw new No(422, 'invalid', 'This is not JSON') }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    // Unknown names come from the sender, and zod gives those only in its message. A path has names of ours, and numbers
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.map(String).join('.')).filter((f) => /^[\w.]{1,80}$/.test(f)))].slice(0, 20)
    throw new No(422, 'invalid', 'Something is missing or wrong', fields)
  }
  if (!storable(parsed.data)) throw new No(422, 'invalid', 'A text has characters that can\'t be kept')
  return parsed.data
}
/** Also keeps out years that Postgres can't write. */
const year = (at: string) => {
  if (Date.parse(at) < Date.UTC(2020)) throw new No(422, 'invalid', 'A time is too long ago', ['at'])
  return new Date(at)
}
/** The same for the same contents, whatever the order of the fields was: the schema puts them in its own order. */
const contentsHash = (value: unknown) => sha256(JSON.stringify(value))

interface Pass { claims: PassClaims; from: string }
type Who = 'site' | 'node'

async function keysFor(db: Db, who: Who, kid: string): Promise<{ iss: string; key: string }[]> {
  const { rows } = who === 'site'
    ? await db.query<{ iss: string; key: string }>('SELECT $2::text AS iss, public_key AS key FROM site_keys WHERE kid = $1 AND retired_at IS NULL', [kid, SITE])
    : await db.query<{ iss: string; key: string }>('SELECT node_id AS iss, public_key AS key FROM node_event_keys WHERE kid = $1 AND retired_at IS NULL LIMIT 20', [kid])
  return rows
}

const STATE = 'SELECT request_id, state, updated_at, message, node_url FROM site_requests WHERE request_id = $1 AND deleted_at IS NULL'
async function stateOf(db: Client, requestId: string): Promise<SiteRequestState> {
  const { rows: [row] } = await db.query<Omit<SiteRequestState, 'updated_at'> & { updated_at: Date }>(STATE, [requestId])
  if (!row) throw notFound()
  return { ...row, updated_at: row.updated_at.toISOString() }
}

type Answer = [status: number, body: unknown]

async function takeRequest(db: Db, body: Buffer): Promise<Answer> {
  const request = understood(body, SiteRequest)
  const hash = contentsHash(request)
  const { rowCount } = await db.query(
    'INSERT INTO site_requests (request_id, customer_id, kind, contents, contents_sha256) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [request.request_id, request.customer_id, request.kind, request, hash])
  if (!rowCount) {
    const { rows: [old] } = await db.query<{ contents_sha256: string }>('SELECT contents_sha256 FROM site_requests WHERE request_id = $1', [request.request_id])
    if (old?.contents_sha256 !== hash) throw new No(409, 'different', 'This request_id was sent before with other contents')
  }
  return [rowCount ? 201 : 200, await stateOf(db, request.request_id)]
}

async function takePayment(db: Db, body: Buffer): Promise<Answer> {
  const sent = understood(body, SitePayment)
  const hash = contentsHash(sent)
  const at = year(sent.at)
  const answer = { event_id: sent.event_id, taken: true }
  const before = async (): Promise<Answer | null> => {
    const { rows: [old] } = await db.query<{ contents_sha256: string }>('SELECT contents_sha256 FROM site_payments WHERE event_id = $1', [sent.event_id])
    if (!old) return null
    if (old.contents_sha256 !== hash) throw new No(409, 'different', 'This event_id was sent before with other contents')
    return [200, answer]
  }
  const known = await before()
  if (known) return known
  const { rowCount: customer } = await db.query('SELECT 1 FROM site_requests WHERE customer_id = $1 LIMIT 1', [sent.customer_id])
  if (!customer) throw new No(404, 'not_found', 'This customer is not known')
  const { rowCount } = await db.query(
    'INSERT INTO site_payments (event_id, customer_id, contents, contents_sha256, at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [sent.event_id, sent.customer_id, sent, hash, at])
  return rowCount ? [201, answer] : (await before())!
}

/** Only writes down the wish. The database deletes in the same step (migrations/005_site_delete.sql), so this user can't. */
async function takeDelete(db: Db, body: Buffer): Promise<Answer> {
  const sent = understood(body, SiteDelete)
  const hash = contentsHash(sent)
  const { rowCount } = await db.query('INSERT INTO site_deletes (delete_id, contents_sha256, customer_id, request_id, at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [sent.delete_id, hash, sent.customer_id, sent.request_id, year(sent.at)])
  if (!rowCount) {
    const { rows: [old] } = await db.query<{ contents_sha256: string }>('SELECT contents_sha256 FROM site_deletes WHERE delete_id = $1', [sent.delete_id])
    if (old?.contents_sha256 !== hash) throw new No(409, 'different', 'This delete_id was sent before with other contents')
  }
  return [200, { delete_id: sent.delete_id, taken: true }]
}

/** Keeps each event once. With the connection off, only word of the connection itself is taken. Nothing here ever asks or changes a node. */
async function takeEvents(db: Db, body: Buffer, node: string): Promise<Answer> {
  const { events } = understood(body, NodeEvents)
  return tx(db, async (client): Promise<Answer> => {
    const { rows: [row] } = await client.query<{ off: boolean }>('SELECT off FROM intake_nodes WHERE node_id = $1', [node])
    let off = row?.off ?? true
    let taken = 0, refused = 0
    for (const event of events) {
      if (off && event.type !== 'connection_changed') { refused++; continue }
      const data = knownData(event.type, event.data)
      const { rowCount } = await client.query('INSERT INTO node_events (node_id, id, type, data, at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [node, event.id, event.type, data, new Date(event.at)])
      taken += rowCount ?? 0
      if (rowCount && event.type === 'connection_changed') off = data.mode === 'off'
    }
    if (refused === events.length) throw new No(403, 'switched_off', 'The connection of this node is switched off')
    return [200, { taken, refused }]
  })
}

export function intakeRoutes({ db, now = Date.now, perAddress = 600, perKey = 300 }: IntakeOptions): Router {
  const router = Router({ caseSensitive: true, strict: true })
  const limitAddress = limiter(perAddress)
  const limitKey = limiter(perKey)

  /** On the bytes as they arrived, before anything of them is read. */
  async function pass(req: Request, body: Buffer, who: Who, use: string): Promise<Pass> {
    const [, token] = /^Bearer ([^\s]+)$/.exec(req.get('authorization') ?? '') ?? []
    const kid = token && kidOf(token)
    if (!token || !kid) throw wrongPass()
    for (const { iss, key } of await keysFor(db, who, kid)) {
      const claims = verifyPass({ token, keys: { [kid]: key }, iss, aud: CONTROL, use, method: req.method, path: req.originalUrl, body, now: now() / 1000 })
      if (!claims) continue
      // Counted only now: somebody without the key can't use up the owner's share
      limitKey(`${iss} ${kid}`)
      const { rowCount } = await db.query('INSERT INTO intake_passes (iss, jti, ends_at) VALUES ($1, $2, to_timestamp($3)) ON CONFLICT DO NOTHING', [iss, claims.jti, claims.exp])
      if (!rowCount) throw wrongPass()
      return { claims, from: iss }
    }
    throw wrongPass()
  }
  const signed = (who: Who, use: string, limit: number, work: (body: Buffer, from: string, req: Request) => Promise<Answer>) => async (req: Request, res: Response) => {
    const body = await read(req, limit)
    const { from } = await pass(req, body, who, use)
    const [status, answer] = await work(body, from, req)
    res.status(status).json(answer)
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    limitAddress(req.ip ?? '')
    next()
  })
  router.post('/v1/site/requests', signed('site', 'request', MAX_REQUEST, (body) => takeRequest(db, body)))
  router.get('/v1/site/requests/:id', signed('site', 'state', MAX_REQUEST, async (_body, _from, req) => {
    const id = String(req.params.id)
    if (!/^[0-9a-f]{32}$/.test(id)) throw notFound()
    return [200, await stateOf(db, id)]
  }))
  router.post('/v1/site/payment', signed('site', 'request', MAX_REQUEST, (body) => takePayment(db, body)))
  router.post('/v1/site/delete', signed('site', 'request', MAX_REQUEST, (body) => takeDelete(db, body)))
  router.post('/v1/node-events', signed('node', 'event', MAX_EVENTS, (body, node) => takeEvents(db, body, node)))
  // There is nothing to read here, and only a node gets to know that
  router.get('/v1/node-events', signed('node', 'read', MAX_EVENTS, async () => { throw notFound() }))
  router.use(() => { throw notFound() })

  router.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.destroy()
    const say = (status: number, code: string, words: string, fields?: string[]) => void res.status(status).json({ error: `${words}.`, code, ...(fields?.length ? { fields } : {}) })
    if (error instanceof No && error.status === 413) res.set('Connection', 'close') // The rest of it isn't read
    if (error instanceof No) return say(error.status, error.code, error.message, error.fields)
    if (error instanceof Refused) return say(error.status, error.code, error.message)
    const { status, name, code } = error as { status?: number; name?: string; code?: string }
    if (status && status >= 400 && status < 500) return say(422, 'invalid', 'This was not understood')
    // Only names of ours: an error of the database can hold what was sent
    console.error('intake failed', req.method, req.route?.path ?? 'no route', name ?? 'Error', code ?? '')
    say(500, 'failed', 'Something went wrong in Control')
  })
  return router
}

/** Connects the intake, once it's sure that its user can't read what isn't its business. */
export async function openIntake(url: string): Promise<Db> {
  const db = connect(url)
  try {
    const { rows: [may] } = await db.query<{ much: boolean }>(
      `SELECT has_table_privilege('people', 'SELECT') OR has_any_column_privilege('node_keys', 'SELECT') OR has_any_column_privilege('record', 'SELECT, INSERT') AS much`)
    if (may?.much) throw new Error('CONTROL_INTAKE_DATABASE_URL is a user that may do too much. Use control_intake')
    return db
  } catch (error) {
    await db.end()
    throw error
  }
}
