import { randomBytes } from 'node:crypto'
import type { Request, Response } from 'express'
import type { Person } from '../shared/api.ts'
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

export interface SessionRow { hash: string; passkey_at: Date }

/** The person as they are now: a role that was taken away counts at once. */
export async function findSession(db: Db, config: Config, req: Request): Promise<{ person: Person; session: SessionRow } | null> {
  const token = cookie(req, config)
  if (!token) return null
  const { rows: [row] } = await db.query<Person & { passkey_at: Date }>(
    `UPDATE sessions s SET last_used_at = now() FROM people p
     WHERE s.token_hash = $1 AND p.id = s.person_id AND p.disabled_at IS NULL
       AND s.created_at > now() - interval '12 hours' AND s.last_used_at > now() - interval '30 minutes'
     RETURNING p.id, p.name, p.role, p.may_read_text, p.may_decide, s.passkey_at`, [sha256(token)])
  if (!row) return null
  const { passkey_at, ...person } = row
  return { person, session: { hash: sha256(token), passkey_at } }
}

export async function startSession(db: Client, config: Config, res: Response, personId: string) {
  await db.query(`DELETE FROM sessions WHERE created_at < now() - interval '12 hours' OR last_used_at < now() - interval '30 minutes'`)
  const token = newToken()
  await db.query('INSERT INTO sessions (token_hash, person_id) VALUES ($1, $2)', [sha256(token), personId])
  res.cookie(cookieName(config), token, { ...cookieOptions(config), maxAge: 12 * 3600_000 })
}

export async function endSession(db: Client, config: Config, res: Response, hash: string) {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hash])
  res.clearCookie(cookieName(config), cookieOptions(config))
}
