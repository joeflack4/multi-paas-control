/** Sign-in with passkeys. There are no passwords. */
import { randomBytes } from 'node:crypto'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { z } from 'zod'
import { PasskeyFor, type Session } from '../shared/api.ts'
import { sha256 } from '../shared/pass.ts'
import { tx, type Client, type Db } from './db.ts'
import { limiter, Refused, route, type Context } from './http.ts'
import { addLine } from './record.ts'
import { endSession, keepPasskeyUse, newToken, passkeyAbout, startSession } from './sessions.ts'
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

interface Challenge { bound_to: string; person_id: string | null; person_name: string | null; about: string | null }
async function keepChallenge(db: Db, challenge: string, purpose: Purpose, about: Challenge) {
  await db.query('DELETE FROM challenges WHERE expires_at < now()')
  await db.query(`INSERT INTO challenges (challenge, purpose, bound_to, person_id, person_name, about, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '5 minutes')`,
    [challenge, purpose, about.bound_to, about.person_id, about.person_name, about.about])
}
/** Takes it out, whatever comes next: a challenge works once, for what it was made for. */
async function takeChallenge(db: Db, clientData: string, purpose: Purpose, boundTo: string) {
  let challenge: unknown
  try { challenge = JSON.parse(Buffer.from(clientData, 'base64url').toString()).challenge } catch { throw badPasskey() }
  if (typeof challenge !== 'string') throw badPasskey()
  const { rows: [row] } = await db.query<Challenge>(
    'DELETE FROM challenges WHERE challenge = $1 AND purpose = $2 AND bound_to = $3 AND expires_at > now() RETURNING bound_to, person_id, person_name, about', [challenge, purpose, boundTo])
  if (!row) throw badPasskey()
  return { ...row, challenge }
}

const nobody = async (db: Client) => (await db.query('SELECT 1 FROM people LIMIT 1')).rowCount === 0

/** Looks only. `use_link` in the database checks it again and uses it up. */
async function openLink(db: Client, hash: string) {
  const { rows: [link] } = await db.query<{ person_id: string | null; name: string | null }>(
    `SELECT l.person_id, p.name FROM links l LEFT JOIN people p ON p.id = l.person_id
     WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now() AND p.disabled_at IS NULL`, [hash])
  if (!link || (!link.person_id && !(await nobody(db)))) throw badLink()
  return link
}

async function session(db: Db, config: Context['config'], personId?: string, view?: string | null): Promise<Session> {
  const { rows: [person] } = await db.query('SELECT id, name, role, may_read_text, may_decide FROM people WHERE id = $1', [personId])
  const { rows: [client] } = await db.query<{ client_id: string; client_name: string }>('SELECT id AS client_id, name AS client_name FROM clients WHERE id = $1', [person ? view : null])
  return { person: person ?? null, setup: !person && (await nobody(db)), demo: config.dev, ...(client ? { call_view: client } : {}) }
}

/** Checks the answer of a passkey that signs in, or that is asked again. */
async function checkPasskey(ctx: Context, response: z.output<typeof Assertion>, purpose: 'login' | 'again', boundTo: string) {
  const { db, config } = ctx
  /** On record if we know who it is: the person who is asked again, or the one whose passkey this is. */
  const refused = async (person: { id: string; name: string } | null | undefined) => {
    if (person) await ctx.note({ person, kind: `auth.${purpose}`, what: 'A passkey was refused' })
    return badPasskey()
  }
  const asked = purpose === 'again' ? ctx.person : null
  const kept = await takeChallenge(db, response.response.clientDataJSON, purpose, boundTo).catch(async (error) => { throw error instanceof Refused ? await refused(asked) : error })
  const { rows: [key] } = await db.query<{ id: string; name: string; public_key: Buffer; counter: number; revoked_at: Date | null }>(
    'SELECT p.id, p.name, k.public_key, k.counter, k.revoked_at FROM passkeys k JOIN people p ON p.id = k.person_id WHERE k.id = $1 AND p.disabled_at IS NULL', [response.id])
  if (!key || key.revoked_at || (asked && key.id !== asked.id)) throw await refused(asked ?? key)
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON, expectedChallenge: kept.challenge, expectedOrigin: config.origin, expectedRPID: config.rpId, requireUserVerification: true,
      credential: { id: response.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
    })
    if (!verified) throw badPasskey()
    // The counter only goes up, also when two arrive at once
    const { rowCount } = await db.query('UPDATE passkeys SET counter = $2, last_used_at = now() WHERE id = $1 AND revoked_at IS NULL AND (counter < $2 OR $2 = 0)', [response.id, authenticationInfo.newCounter])
    if (!rowCount) throw badPasskey()
  } catch {
    throw await refused(key)
  }
  return { person: key, about: kept.about }
}

export function authRoutes(perMinute: number) {
  const limit = limiter(perMinute)
  return [
    route('get', '/api/session', 'anyone', nothing, async ({ db, config, person, only }) => session(db, config, person?.id, only)),

    route('post', '/api/auth/register/options', 'anyone', z.strictObject({ token, name: line(120).optional() }), async ({ db, config, ip }, input) => {
      limit(ip)
      const hash = sha256(input.token)
      const link = await openLink(db, hash)
      const personId = link.person_id ?? randomBytes(16).toString('hex')
      const name = link.name ?? input.name ?? 'Owner'
      // Names no older passkeys: a recovery ends them, also one that is on this device
      const options = await generateRegistrationOptions({
        rpName: 'MultiPaaS Control', rpID: config.rpId, userName: name, userDisplayName: name, userID: new Uint8Array(Buffer.from(personId)),
        attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      })
      await keepChallenge(db, options.challenge, 'register', { bound_to: hash, person_id: personId, person_name: name, about: null })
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
      const personId = await tx(db, async (client) => {
        const { rows: [person] } = await client.query<{ id: string; name: string; recovered: boolean }>('SELECT * FROM use_link($1, $2, $3, $4, $5, $6, $7)',
          [input.token, kept.person_id, kept.person_name, credential.id, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? []])
        if (!person) throw badLink()
        await addLine(client, {
          person, kind: person.recovered ? 'auth.recovered' : 'auth.first_owner',
          what: person.recovered ? 'Made a passkey with a recovery link. The older passkeys ended' : 'Became the first owner', outcome: 'ok',
        })
        await startSession(client, config, res, person.id)
        return person.id
      })
      return session(db, config, personId)
    }),

    route('post', '/api/auth/login/options', 'anyone', nothing, async ({ db, config, ip }) => {
      limit(ip)
      // Names no passkeys, so it tells a stranger nothing. The browser offers the ones it has
      const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: 'required' })
      await keepChallenge(db, options.challenge, 'login', { bound_to: '', person_id: null, person_name: null, about: null })
      return options
    }),

    route('post', '/api/auth/login/verify', 'anyone', z.strictObject({ response: Assertion }), async (ctx, input) => {
      const { db, config, ip, res } = ctx
      limit(ip)
      const { person } = await checkPasskey(ctx, input.response, 'login', '')
      // Signing in again in the call view doesn't end it
      const view = await tx(db, async (client) => {
        // Whoever revokes it now waits for this, and then ends the new session too
        if (!(await client.query('SELECT 1 FROM passkeys WHERE id = $1 AND revoked_at IS NULL FOR SHARE', [input.response.id])).rowCount) throw badPasskey()
        if (ctx.session) await endSession(client, config, res, ctx.session.hash)
        await addLine(client, { person, kind: 'auth.login', what: 'Signed in', outcome: 'ok' })
        return startSession(client, config, res, person.id, ctx.session?.view)
      })
      return session(db, config, person.id, view)
    }),

    route('post', '/api/auth/again/options', { role: 'viewer' }, z.strictObject({ for: PasskeyFor }), async ({ db, config, ip, person, session }, input) => {
      limit(ip)
      const { rows } = await db.query<{ id: string; transports: Transports }>('SELECT id, transports FROM passkeys WHERE person_id = $1 AND revoked_at IS NULL', [person.id])
      const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: 'required', allowCredentials: rows })
      await keepChallenge(db, options.challenge, 'again', { bound_to: session.hash, person_id: person.id, person_name: null, about: passkeyAbout(input.for) })
      return options
    }),

    route('post', '/api/auth/again/verify', { role: 'viewer' }, z.strictObject({ response: Assertion }), async (ctx, input) => {
      const { db, ip, session } = ctx
      limit(ip)
      const { about } = await checkPasskey(ctx, input.response, 'again', session.hash)
      if (!about) throw badPasskey()
      await keepPasskeyUse(db, session.hash, about)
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

/** For the command line, with the owner's database user: shuts out all passkeys of a person, now. Returns how many. */
export async function revokePasskeys(owner: Db, name: string): Promise<number> {
  const { rows } = await owner.query<{ id: string; name: string }>('SELECT id, name FROM people WHERE name = $1 OR id = $1', [name])
  if (rows.length !== 1) throw new Error(rows.length ? 'More than one person has that name. Use the id' : 'Nobody has that name')
  const person = rows[0]!
  return tx(owner, async (client) => {
    // The passkeys first: a sign-in that is under way ends before this, and its session goes too
    const { rowCount } = await client.query('UPDATE passkeys SET revoked_at = now() WHERE person_id = $1 AND revoked_at IS NULL', [person.id])
    await client.query('DELETE FROM sessions WHERE person_id = $1', [person.id])
    await addLine(client, { person: { id: null, name: 'Command line' }, kind: 'auth.revoked', what: `Ended all passkeys of ${person.name}`, outcome: 'ok' })
    return rowCount ?? 0
  })
}
