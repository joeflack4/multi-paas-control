/** Sign-in with passkeys. There are no passwords. */
import { randomBytes } from 'node:crypto'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { z } from 'zod'
import type { Session } from '../shared/api.ts'
import { sha256 } from '../shared/pass.ts'
import { tx, type Client, type Db } from './db.ts'
import { limiter, Refused, route, type Context } from './http.ts'
import { addLine } from './record.ts'
import { endSession, newToken, startSession } from './sessions.ts'
import { line } from './words.ts'

type Purpose = 'register' | 'login' | 'again'
type Transports = NonNullable<NonNullable<Parameters<typeof generateRegistrationOptions>[0]['excludeCredentials']>[number]['transports']>

const nothing = z.strictObject({})
const token = z.string().min(20).max(100)
const b64 = z.string().max(20_000).regex(/^[\w-]*$/)
const credential = { id: b64.min(1), rawId: b64, type: z.literal('public-key'), clientExtensionResults: z.looseObject({}).default({}), authenticatorAttachment: z.string().max(40).nullish() }
const Registration = z.object({ ...credential, response: z.object({ clientDataJSON: b64, attestationObject: b64, transports: z.array(z.string().max(20)).max(10).optional() }) })
const Assertion = z.object({ ...credential, response: z.object({ clientDataJSON: b64, authenticatorData: b64, signature: b64, userHandle: b64.nullish() }) })

const badPasskey = () => new Refused(403, 'not_allowed', 'That passkey did not work')
const badLink = () => new Refused(403, 'not_allowed', 'This link was used already or has ended. Make a new one')

interface Challenge { bound_to: string; person_id: string | null; person_name: string | null }
async function keepChallenge(db: Db, challenge: string, purpose: Purpose, about: Challenge) {
  await db.query('DELETE FROM challenges WHERE expires_at < now()')
  await db.query(`INSERT INTO challenges (challenge, purpose, bound_to, person_id, person_name, expires_at) VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')`,
    [challenge, purpose, about.bound_to, about.person_id, about.person_name])
}
/** Takes it out, whatever comes next: a challenge works once, for what it was made for. */
async function takeChallenge(db: Db, clientData: string, purpose: Purpose, boundTo: string) {
  let challenge: unknown
  try { challenge = JSON.parse(Buffer.from(clientData, 'base64url').toString()).challenge } catch { throw badPasskey() }
  if (typeof challenge !== 'string') throw badPasskey()
  const { rows: [row] } = await db.query<Challenge>(
    'DELETE FROM challenges WHERE challenge = $1 AND purpose = $2 AND bound_to = $3 AND expires_at > now() RETURNING bound_to, person_id, person_name', [challenge, purpose, boundTo])
  if (!row) throw badPasskey()
  return { ...row, challenge }
}

const nobody = async (db: Client) => (await db.query('SELECT 1 FROM people LIMIT 1')).rowCount === 0

async function openLink(db: Client, hash: string, lock = false) {
  const { rows: [link] } = await db.query<{ person_id: string | null; name: string | null }>(
    `SELECT l.person_id, p.name FROM links l LEFT JOIN people p ON p.id = l.person_id
     WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now() AND p.disabled_at IS NULL ${lock ? 'FOR UPDATE OF l' : ''}`, [hash])
  if (!link || (!link.person_id && !(await nobody(db)))) throw badLink()
  return link
}

async function session(db: Db, config: Context['config'], personId?: string): Promise<Session> {
  const { rows: [person] } = await db.query('SELECT id, name, role, may_read_text, may_decide FROM people WHERE id = $1', [personId])
  return { person: person ?? null, setup: !person && (await nobody(db)), demo: config.dev }
}

/** Checks the answer of a passkey that signs in, or that is asked again. */
async function checkPasskey(ctx: Context, response: z.output<typeof Assertion>, purpose: 'login' | 'again', boundTo: string) {
  const { db, config } = ctx
  const { challenge } = await takeChallenge(db, response.response.clientDataJSON, purpose, boundTo)
  const { rows: [key] } = await db.query<{ id: string; name: string; public_key: Buffer; counter: number }>(
    'SELECT p.id, p.name, k.public_key, k.counter FROM passkeys k JOIN people p ON p.id = k.person_id WHERE k.id = $1 AND p.disabled_at IS NULL', [response.id])
  if (!key) throw badPasskey()
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON, expectedChallenge: challenge, expectedOrigin: config.origin, expectedRPID: config.rpId, requireUserVerification: true,
      credential: { id: response.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
    })
    if (!verified) throw badPasskey()
    // The counter only goes up, also when two arrive at once
    const { rowCount } = await db.query('UPDATE passkeys SET counter = $2, last_used_at = now() WHERE id = $1 AND (counter < $2 OR $2 = 0)', [response.id, authenticationInfo.newCounter])
    if (!rowCount) throw badPasskey()
  } catch {
    await addLine(db, { person: key, kind: `auth.${purpose}`, what: 'A passkey was refused', outcome: 'refused' })
    throw badPasskey()
  }
  return key
}

export function authRoutes(perMinute: number) {
  const limit = limiter(perMinute)
  return [
    route('get', '/api/session', 'anyone', nothing, async ({ db, config, person }) => session(db, config, person?.id)),

    route('post', '/api/auth/register/options', 'anyone', z.strictObject({ token, name: line(120).optional() }), async ({ db, config, ip }, input) => {
      limit(ip)
      const hash = sha256(input.token)
      const link = await openLink(db, hash)
      const personId = link.person_id ?? randomBytes(16).toString('hex')
      const name = link.name ?? input.name ?? 'Owner'
      const { rows } = await db.query<{ id: string; transports: Transports }>('SELECT id, transports FROM passkeys WHERE person_id = $1', [personId])
      const options = await generateRegistrationOptions({
        rpName: 'MultiPaaS Control', rpID: config.rpId, userName: name, userDisplayName: name, userID: new Uint8Array(Buffer.from(personId)),
        excludeCredentials: rows, attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      })
      await keepChallenge(db, options.challenge, 'register', { bound_to: hash, person_id: personId, person_name: name })
      return options
    }),

    route('post', '/api/auth/register/verify', 'anyone', z.strictObject({ token, response: Registration }), async ({ db, config, ip, res }, input) => {
      limit(ip)
      const hash = sha256(input.token)
      await openLink(db, hash)
      const kept = await takeChallenge(db, input.response.response.clientDataJSON, 'register', hash)
      const checked = await verifyRegistrationResponse({
        response: input.response as RegistrationResponseJSON, expectedChallenge: kept.challenge, expectedOrigin: config.origin, expectedRPID: config.rpId, requireUserVerification: true,
      }).catch(() => null)
      if (!checked?.verified) throw badPasskey()
      const { credential } = checked.registrationInfo
      const person = { id: kept.person_id!, name: kept.person_name! }
      await tx(db, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(4300, 2)') // Two setup links can't both make a first owner
        const link = await openLink(client, hash, true)
        if (!link.person_id) await client.query(`INSERT INTO people (id, name, role, may_read_text, may_decide) VALUES ($1, $2, 'owner', true, true)`, [person.id, person.name])
        await client.query('INSERT INTO passkeys (id, person_id, public_key, counter, transports) VALUES ($1, $2, $3, $4, $5)',
          [credential.id, person.id, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? []])
        await client.query('UPDATE links SET used_at = now() WHERE token_hash = $1', [hash])
        // After a recovery, whoever was signed in as this person has to sign in again
        await client.query('DELETE FROM sessions WHERE person_id = $1', [person.id])
        await addLine(client, { person, kind: link.person_id ? 'auth.recovered' : 'auth.first_owner', what: link.person_id ? 'Added a passkey with a recovery link' : 'Became the first owner', outcome: 'ok' })
        await startSession(client, config, res, person.id)
      })
      return session(db, config, person.id)
    }),

    route('post', '/api/auth/login/options', 'anyone', nothing, async ({ db, config, ip }) => {
      limit(ip)
      // Names no passkeys, so it tells a stranger nothing. The browser offers the ones it has
      const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: 'required' })
      await keepChallenge(db, options.challenge, 'login', { bound_to: '', person_id: null, person_name: null })
      return options
    }),

    route('post', '/api/auth/login/verify', 'anyone', z.strictObject({ response: Assertion }), async (ctx, input) => {
      const { db, config, ip, res } = ctx
      limit(ip)
      const person = await checkPasskey(ctx, input.response, 'login', '')
      await tx(db, async (client) => {
        if (ctx.session) await endSession(client, config, res, ctx.session.hash)
        await addLine(client, { person, kind: 'auth.login', what: 'Signed in', outcome: 'ok' })
        await startSession(client, config, res, person.id)
      })
      return session(db, config, person.id)
    }),

    route('post', '/api/auth/again/options', { role: 'viewer' }, nothing, async ({ db, config, ip, person, session }) => {
      limit(ip)
      const { rows } = await db.query<{ id: string; transports: Transports }>('SELECT id, transports FROM passkeys WHERE person_id = $1', [person.id])
      const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: 'required', allowCredentials: rows })
      await keepChallenge(db, options.challenge, 'again', { bound_to: session.hash, person_id: person.id, person_name: null })
      return options
    }),

    route('post', '/api/auth/again/verify', { role: 'viewer' }, z.strictObject({ response: Assertion }), async (ctx, input) => {
      const { db, ip, person, session } = ctx
      limit(ip)
      const owner = await checkPasskey(ctx, input.response, 'again', session.hash)
      if (owner.id !== person.id) throw badPasskey()
      await db.query('UPDATE sessions SET passkey_at = now() WHERE token_hash = $1', [session.hash])
      return { ok: true }
    }),

    route('post', '/api/auth/logout', 'anyone', nothing, async ({ db, config, res, person, session }) => {
      if (person && session) {
        await endSession(db, config, res, session.hash)
        await addLine(db, { person, kind: 'auth.logout', what: 'Signed out', outcome: 'ok' })
      }
      return { ok: true }
    }),
  ]
}

/** For the command line, with the owner's database user. Returns the token. The link lasts 30 minutes. */
export async function makeLink(owner: Client, name?: string): Promise<string> {
  let person: { id: string; name: string } | undefined
  if (name === undefined) {
    if (!(await nobody(owner))) throw new Error('Somebody has an account already. Use: recovery-link "<name>"')
    await owner.query('DELETE FROM links WHERE person_id IS NULL')
  } else {
    const { rows } = await owner.query<{ id: string; name: string }>(`SELECT id, name FROM people WHERE (name = $1 OR id = $1) AND role = 'owner' AND disabled_at IS NULL`, [name])
    if (rows.length !== 1) throw new Error(rows.length ? 'More than one owner has that name. Use the id' : 'No owner has that name')
    person = rows[0]!
    await owner.query('DELETE FROM links WHERE person_id = $1', [person.id])
  }
  const token = newToken()
  await owner.query(`INSERT INTO links (token_hash, person_id, expires_at) VALUES ($1, $2, now() + interval '30 minutes')`, [sha256(token), person?.id ?? null])
  await addLine(owner, { person: { id: null, name: 'Command line' }, kind: 'auth.link', what: person ? `Made a recovery link for ${person.name}` : 'Made the setup link', outcome: 'ok' })
  return token
}
