import { randomBytes } from 'node:crypto'
import type { Request, Response } from 'express'
import type { PasskeyFor, Person } from '../shared/api.ts'
import { sha256 } from '../shared/pass.ts'
import type { Config } from './config.ts'
import type { Client, Db } from './db.ts'

export const newToken = () => randomBytes(32).toString('base64url')

// __Host- makes the browser insist on Secure, Path=/ and no Domain. It doesn't work over http
const cookieName = (config: Config) => (config.dev ? 'control' : '__Host-control')
const cookieOptions = (config: Config) => ({ httpOnly: true, sameSite: 'strict', secure: !config.dev, path: '/' }) as const

function cookie(req: Request, config: Config) {
  for (const pair of (req.get('cookie') ?? '').split(';')) {
    const [name, value] = pair.trim().split('=', 2)
    if (name === cookieName(config)) return value
  }
}

/** `view`: the client of the call view, or null. */
export interface SessionRow { hash: string; view: string | null }

/** The person as they are now: a role that was taken away counts at once.
 * What an open page asks by itself doesn't renew the session, so it goes idle when nobody is there. */
export async function findSession(db: Db, config: Config, req: Request): Promise<{ person: Person; session: SessionRow } | null> {
  const token = cookie(req, config)
  if (!token) return null
  const auto = req.method === 'GET' && req.get('x-control-auto') === '1'
  const { rows: [row] } = await db.query<Person & { view: string | null }>(
    `UPDATE sessions s SET last_used_at = CASE WHEN $2 THEN s.last_used_at ELSE now() END FROM people p
     WHERE s.token_hash = $1 AND p.id = s.person_id AND p.disabled_at IS NULL
       AND s.created_at > now() - interval '12 hours' AND s.last_used_at > now() - interval '30 minutes'
     RETURNING p.id, p.name, p.role, p.may_read_text, p.may_decide, s.call_view_client_id AS view`, [sha256(token), auto])
  if (!row) return null
  const { view, ...person } = row
  return { person, session: { hash: sha256(token), view } }
}

/** A session that ran out in the call view, which may be in the middle of a shared screen, gives the view to the next one. */
export async function startSession(db: Client, config: Config, res: Response, personId: string, view: string | null = null) {
  const { rows: [ran] } = await db.query<{ view: string }>(
    `SELECT call_view_client_id AS view FROM sessions WHERE person_id = $1 AND call_view_client_id IS NOT NULL
       AND (created_at < now() - interval '12 hours' OR last_used_at < now() - interval '30 minutes') ORDER BY last_used_at DESC LIMIT 1`, [personId])
  // Somebody else's that ran out in the view stays until they sign in, or they would come back without it
  await db.query(`DELETE FROM sessions WHERE (created_at < now() - interval '12 hours' OR last_used_at < now() - interval '30 minutes') AND (call_view_client_id IS NULL OR person_id = $1)`, [personId])
  const token = newToken()
  await db.query('INSERT INTO sessions (token_hash, person_id, call_view_client_id) VALUES ($1, $2, $3)', [sha256(token), personId, view ?? ran?.view ?? null])
  res.cookie(cookieName(config), token, { ...cookieOptions(config), maxAge: 12 * 3600_000 })
  return view ?? ran?.view ?? null
}

export async function endSession(db: Client, config: Config, res: Response, hash: string) {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hash])
  res.clearCookie(cookieName(config), cookieOptions(config))
}

/** What a passkey use is for, as text. */
export const passkeyAbout = (it: PasskeyFor) => ('action' in it ? `action:${it.action}` : `text:${it.text.node_id}:${it.text.run_id}`)

export async function keepPasskeyUse(db: Client, hash: string, about: string) {
  await db.query('INSERT INTO passkey_uses (session_hash, about) VALUES ($1, $2) ON CONFLICT (session_hash, about) DO UPDATE SET at = now()', [hash, about])
}
/** Takes it out, so it counts once. False if the passkey wasn't used for this in the last 5 minutes. */
export async function takePasskeyUse(db: Client, hash: string, it: PasskeyFor) {
  const { rowCount } = await db.query(`DELETE FROM passkey_uses WHERE session_hash = $1 AND about = $2 AND at > now() - interval '5 minutes'`, [hash, passkeyAbout(it)])
  return rowCount === 1
}
