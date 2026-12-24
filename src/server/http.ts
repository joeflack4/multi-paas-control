import type { Express, NextFunction, Request, RequestHandler, Response } from 'express'
import type { z } from 'zod'
import type { ApiError, Code, Person } from '../shared/api.ts'
import { network } from './addresses.ts'
import { checkCallView } from './call-view.ts'
import type { Config } from './config.ts'
import type { Client, Db } from './db.ts'
import { addLine, type NewLine } from './record.ts'
import { mayUse, type Rule } from './rights.ts'
import { findSession, type SessionRow } from './sessions.ts'

/** An answer that isn't the good one. `message` has no full stop at the end: that's added.
 * It's for the person, so it never holds what a node or a user wrote. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: z.infer<typeof Code>, message: string, readonly fields?: string[]) { super(message) }
}

/** Writes a refusal in the record. At most a few a minute for each person and kind, so that nobody can fill it. */
export type Note = (line: Omit<NewLine, 'outcome'>, db?: Client) => Promise<void>
const NOTES_PER_MINUTE = 5
function notes(db: Db): Note {
  const count = counter()
  return async (line, client = db) => {
    const n = count(`${line.person.id} ${line.kind}`)
    if (n > NOTES_PER_MINUTE) return
    await addLine(client, { ...line, what: n === NOTES_PER_MINUTE ? `${line.what}. More refusals in this minute aren't written down` : line.what, outcome: 'refused' })
  }
}

export interface Context { config: Config; db: Db; req: Request; res: Response; person: Person | null; session: SessionRow | null; ip: string; note: Note
  /** The client of the call view, if this session is in it. A route that lists things of many clients narrows to it. */
  only: string | null }
type SignedIn = Context & { person: Person; session: SessionRow }

export interface Route {
  method: 'get' | 'post'; path: string; rule: Rule
  run: (ctx: Context, input: Record<string, unknown>) => Promise<unknown>
  input: z.ZodType
}
/**
 * `input` checks the address, the query (GET) and the body (POST) together. Names must differ, and an unknown one is refused.
 * For every rule but 'anyone', `run` gets a person.
 */
export function route<S extends z.ZodType, R extends Rule>(
  method: Route['method'], path: string, rule: R, input: S,
  run: (ctx: R extends 'anyone' ? Context : SignedIn, input: z.output<S>) => Promise<unknown>,
): Route {
  return { method, path, rule, input, run: run as unknown as Route['run'] }
}

const fail = (res: Response, status: number, body: ApiError) => { res.status(status).json({ ...body, error: `${body.error}.` }) }

/** Everything that isn't a GET must come from our own page. */
export function sameSite(config: Config): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next()
    if (req.get('origin') === config.origin && req.get('x-control') === '1') return next()
    fail(res, 403, { error: 'This request did not come from Control\'s own page', code: 'not_allowed' })
  }
}

export function mount(app: Express, routes: Route[], config: Config, db: Db) {
  const note = notes(db)
  for (const { method, path, rule, input, run } of routes) {
    if (rule !== 'anyone' && !rule?.role) throw new Error(`${method} ${path} has no rule`)
    app[method](path, async (req, res) => {
      const found = await findSession(db, config, req)
      const person = found?.person ?? null
      if (!mayUse(rule, person)) {
        if (person) {
          await note({ person, kind: 'access.refused', what: `Not allowed for this person: ${method.toUpperCase()} ${path}` })
          throw new Refused(403, 'not_allowed', 'You may not do this')
        }
        throw new Refused(401, 'signed_out', 'Sign in first')
      }
      const sent = method === 'get' ? req.query : req.body ?? {}
      if (typeof sent !== 'object' || Array.isArray(sent) || Object.keys(sent).some((key) => Object.hasOwn(req.params, key))) throw new Refused(422, 'invalid', 'This was not understood')
      const parsed = input.safeParse({ ...sent, ...req.params })
      if (!parsed.success) {
        throw new Refused(422, 'invalid', 'Something is missing or wrong', [...new Set(parsed.error.issues.map((i) => i.path.join('.')).filter(Boolean))])
      }
      const only = found?.session.view ?? null
      if (only && rule !== 'anyone') await checkCallView(db, only, method, path, parsed.data as Record<string, unknown>)
      const ctx: Context = { config, db, req, res, person, session: found?.session ?? null, ip: req.ip ?? '', note, only }
      res.json(await run(ctx, parsed.data as Record<string, unknown>))
    })
  }
}

/** Says what went wrong without the words of the error: those may hold somebody's data. */
export function onError(config: Config) {
  return (error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error)
    if (error instanceof Refused) return fail(res, error.status, { error: error.message, code: error.code, ...(error.fields?.length ? { fields: error.fields } : {}) })
    const { status, type, name, code } = error as { status?: number; type?: string; name?: string; code?: string }
    if (type === 'entity.too.large') return fail(res, 413, { error: 'That is too long', code: 'invalid' })
    if (status && status >= 400 && status < 500) return fail(res, status, { error: 'This was not understood', code: 'invalid' })
    console.error('failed', req.method, req.route?.path ?? 'no route', name ?? 'Error', code ?? '')
    if (config.dev) console.error(error)
    fail(res, 500, { error: 'Something went wrong in Control', code: 'failed' })
  }
}

/** Counts for each key, from 1, again every minute. In memory: Control is one process. */
function counter() {
  let start = 0
  const seen = new Map<string, number>()
  return (key: string) => {
    const now = Date.now()
    if (now - start >= 60_000) { start = now; seen.clear() }
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return count
  }
}
/** So many tries in a minute for each address. */
export function limiter(perMinute: number) {
  const count = counter()
  return (ip: string) => {
    if (count(network(ip)) > perMinute) throw new Refused(429, 'too_many', 'Too many tries. Wait a minute')
  }
}
