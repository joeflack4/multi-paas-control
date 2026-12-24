/**
 * The only part that strangers can reach: requests and payments from the public site, events from nodes. It takes signed passes and nothing else.
 * It knows no session and no person, and its database user (`control_intake`) has a few functions and no table (migrations/006_hardening.sql). Online it runs as its own process (intake-app.ts).
 * What a sender wrote never goes into a log or an error.
 */
import { Router, type NextFunction, type Request, type Response } from 'express'
import { withoutReordering } from '../shared/checks.ts'
import { NodeEvents } from '../shared/node-protocol.ts'
import { claimed, CONTROL, isBodyOf, sha256, SITE, verifyBeforeBody, type PassClaims } from '../shared/pass.ts'
import { SiteDelete, SitePayment, SiteRequest, type SiteRequestState } from '../shared/site-contract.ts'
import { INTAKE } from './caps.ts'
import { connect, type Db } from './db.ts'
import { knownData } from './event-words.ts'
import { limiter, openLimit } from './limiter.ts'
import { Refused } from './refused.ts'

export interface IntakeOptions {
  db: Db // Connected as control_intake
  now?: () => number // For tests, in milliseconds
  perAddress?: number; perKey?: number; openPerAddress?: number // Instead of the ones in caps.ts
}

class No extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields?: string[]) { super(message) }
}
// One answer for every kind of wrong pass, so that it tells nothing
const wrongPass = () => new No(401, 'wrong_pass', 'This pass is not valid')
const notFound = () => new No(404, 'not_found', 'There is nothing here')
const invalid = (message: string, fields?: string[]) => new No(422, 'invalid', message, fields)
const tooLong = () => new No(413, 'too_long', 'That is too long')

/** The bytes as they arrived. Stops at the limit: Express's own reader would take in the rest before it answers. */
function read(req: Request, limit: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const parts: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => req.destroy(), INTAKE.bodyMs)
    req.on('data', (part: Buffer) => {
      size += part.length
      if (size > limit) { clearTimeout(timer); req.pause(); return fail(tooLong()) }
      parts.push(part)
    })
    req.on('end', () => { clearTimeout(timer); done(Buffer.concat(parts)) })
    req.on('error', (error) => { clearTimeout(timer); fail(error) })
  })
}

/** What was sent, and a hash of it to know a repeat by. */
function understood<T>(body: Buffer, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[] }[] } } }): { sent: T; hash: string } {
  let json: unknown, before: string | undefined
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body)
    const cleaned = withoutReordering(text)
    json = JSON.parse(cleaned)
    if (cleaned !== text) before = JSON.stringify(sorted(JSON.parse(text)))
  } catch { throw invalid('This is not JSON') }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    // Unknown names come from the sender, and zod gives those only in its message. A path has names of ours, and numbers
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.map(String).join('.')).filter((f) => /^[\w.]{1,80}$/.test(f)))].slice(0, 20)
    throw invalid('Something is missing or wrong', fields)
  }
  // The same for the same contents, whatever the order of the fields was: the schema puts them in its own order.
  // If something was removed, it's of what came: two that differ only in that are not the same
  return { sent: parsed.data, hash: sha256(before ?? JSON.stringify(parsed.data)) }
}
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, part]) => [key, sorted(part)])) : value

type Who = 'site' | 'node'
interface From { iss: string; kid: string }

/** One function of the database, with one row as its answer. */
async function call<T extends object>(db: Db, sql: string, values: unknown[]): Promise<T | undefined> {
  try {
    return (await db.query<T>(sql, values)).rows[0]
  } catch (error) {
    const { code } = error as { code?: string }
    if (code === 'CT429') throw new No(429, 'too_many', 'That is more than Control keeps. Try again tomorrow')
    if (code === 'CT401') throw wrongPass() // Ended a moment ago
    throw error
  }
}
const theKey = async (db: Db, who: Who, { iss, kid }: From) => (who === 'site'
  ? iss === SITE && await call<{ key: string | null }>(db, 'SELECT intake_site_key($1) AS key', [kid])
  : await call<{ key: string | null }>(db, 'SELECT intake_node_key($1, $2) AS key', [iss, kid])) || { key: null }

async function stateOf(db: Db, requestId: string): Promise<SiteRequestState> {
  const row = await call<Omit<SiteRequestState, 'updated_at'> & { updated_at: Date }>(db, 'SELECT * FROM intake_state($1)', [requestId])
  if (!row) throw notFound()
  return { ...row, updated_at: row.updated_at.toISOString() }
}

type Answer = [status: number, body: unknown]
type Kept = { was: 'new' | 'same' | 'different' | 'unknown' }
const different = (what: string) => new No(409, 'different', `This ${what} was sent before with other contents`)

async function takeRequest(db: Db, body: Buffer, { kid }: From): Promise<Answer> {
  const { sent, hash } = understood(body, SiteRequest)
  const kept = await call<Kept>(db, 'SELECT intake_request($1, $2, $3, $4, $5, $6, $7) AS was',
    [kid, sent.request_id, sent.customer_id, sent.kind, sent, hash, new Date(sent.created_at)])
  if (kept!.was === 'different') throw different('request_id')
  return [kept!.was === 'new' ? 201 : 200, await stateOf(db, sent.request_id)]
}

async function takePayment(db: Db, body: Buffer, { kid }: From): Promise<Answer> {
  const { sent, hash } = understood(body, SitePayment)
  const kept = await call<Kept>(db, 'SELECT intake_payment($1, $2, $3, $4, $5, $6) AS was', [kid, sent.event_id, sent.customer_id, sent, hash, new Date(sent.at)])
  if (kept!.was === 'different') throw different('event_id')
  if (kept!.was === 'unknown') throw new No(404, 'not_found', 'This customer is not known')
  return [kept!.was === 'new' ? 201 : 200, { event_id: sent.event_id, taken: true }]
}

/** Only writes down the wish. The database deletes in the same step (migrations/005_site_delete.sql). */
async function takeDelete(db: Db, body: Buffer, { kid }: From): Promise<Answer> {
  const { sent, hash } = understood(body, SiteDelete)
  const kept = await call<Kept>(db, 'SELECT intake_delete($1, $2, $3, $4, $5, $6) AS was', [kid, sent.delete_id, sent.customer_id, sent.request_id, hash, new Date(sent.at)])
  if (kept!.was === 'different') throw different('delete_id')
  return [200, { delete_id: sent.delete_id, taken: true }]
}

/** Keeps each event once. With the connection off, only word of the connection itself is taken. Nothing here ever asks or changes a node. */
async function takeEvents(db: Db, body: Buffer, { iss, kid }: From): Promise<Answer> {
  const { sent: { events } } = understood(body, NodeEvents)
  const known = events.map(({ id, at, type, data }, i) => {
    const kept = knownData(type, data)
    if (!kept) throw invalid('Something is missing or wrong', [`events.${i}.data`])
    return { id, type, data: kept, at: new Date(at).toISOString() }
  })
  const answer = await call<{ taken: number; refused: number }>(db, 'SELECT * FROM intake_events($1, $2, $3)', [iss, kid, JSON.stringify(known)])
  if (answer!.refused === events.length) throw new No(403, 'switched_off', 'The connection of this node is switched off')
  return [200, answer]
}

export function intakeRoutes({ db, now = Date.now, perAddress = INTAKE.perAddress, perKey = INTAKE.perKey, openPerAddress = INTAKE.openPerAddress }: IntakeOptions): Router {
  const router = Router({ caseSensitive: true, strict: true })
  const limitAddress = limiter(perAddress)
  const limitKey = limiter(perKey)

  /** Before anything of the body is read, so that nobody without a key can make this server wait. */
  async function pass(req: Request, who: Who, use: string): Promise<{ claims: PassClaims; from: From }> {
    const [, token] = /^Bearer ([^\s]+)$/.exec(req.get('authorization') ?? '') ?? []
    const from = token ? claimed(token) : null
    if (!token || !from) throw wrongPass()
    const { key } = await theKey(db, who, from)
    const claims = key && verifyBeforeBody({ token, keys: { [from.kid]: key }, iss: from.iss, aud: CONTROL, use, method: req.method, path: req.originalUrl, now: now() / 1000 })
    if (!claims) throw wrongPass()
    // Counted only now: somebody without the key can't use up the owner's share
    limitKey(`${from.iss} ${from.kid}`)
    return { claims, from }
  }
  const signed = (who: Who, use: string, limit: number, work: (body: Buffer, from: From, req: Request) => Promise<Answer>) => async (req: Request, res: Response) => {
    if (Number(req.get('content-length') ?? 0) > limit) throw tooLong()
    const { claims, from } = await pass(req, who, use)
    const body = await read(req, limit)
    if (!isBodyOf(claims, body)) throw wrongPass()
    const once = await call<{ first: boolean }>(db, 'SELECT intake_pass($1, $2, to_timestamp($3)) AS first', [from.iss, claims.jti, claims.exp])
    if (!once!.first) throw wrongPass()
    const [status, answer] = await work(body, from, req)
    res.status(status).json(answer)
  }

  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next() }, openLimit(openPerAddress), (req, _res, next) => { limitAddress(req.ip ?? ''); next() })
  router.post('/v1/site/requests', signed('site', 'request', INTAKE.requestBytes, (body, from) => takeRequest(db, body, from)))
  router.get('/v1/site/requests/:id', signed('site', 'state', INTAKE.requestBytes, async (_body, _from, req) => {
    const id = String(req.params.id)
    if (!/^[0-9a-f]{32}$/.test(id)) throw notFound()
    return [200, await stateOf(db, id)]
  }))
  router.post('/v1/site/payment', signed('site', 'request', INTAKE.requestBytes, (body, from) => takePayment(db, body, from)))
  router.post('/v1/site/delete', signed('site', 'request', INTAKE.requestBytes, (body, from) => takeDelete(db, body, from)))
  router.post('/v1/node-events', signed('node', 'event', INTAKE.eventBytes, (body, from) => takeEvents(db, body, from)))
  // There is nothing to read here, and only a node gets to know that
  router.get('/v1/node-events', signed('node', 'read', INTAKE.eventBytes, async () => { throw notFound() }))
  router.use(() => { throw notFound() })

  router.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.destroy()
    const say = (status: number, code: string, words: string, fields?: string[]) => void res.status(status).json({ error: `${words}.`, code, ...(fields?.length ? { fields } : {}) })
    if (!req.complete) res.set('Connection', 'close') // The rest of it isn't read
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

/** Connects the intake, once it's sure that its user can use no table at all. */
export async function openIntake(url: string): Promise<Db> {
  const db = connect(url)
  try {
    const { rows: [may] } = await db.query<{ much: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v')
         AND (has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE'))) AS much`)
    if (may?.much) throw new Error('CONTROL_INTAKE_DATABASE_URL is a user that may do too much. Use control_intake, and run: npm run control -- migrate')
    return db
  } catch (error) {
    await db.end()
    throw error
  }
}
