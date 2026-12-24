/**
 * Signed passes: Control to a node, a node to Control, and the public site to Control. For servers only (node:crypto).
 * The rules are in docs/node-protocol.md and docs/site-contract.md. Both sides run the cases in contract/.
 */
import { createHash, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import { PASS_SECONDS } from './node-protocol.ts'

export const CONTROL = 'multipaas-control'
export const SITE = 'multipaas-site'
/** An `iat` may be this far ahead. */
export const AHEAD_SECONDS = 30
/** Remember a used `jti` at least this long: after that the pass has ended for sure. */
export const JTI_SECONDS = PASS_SECONDS + AHEAD_SECONDS

const Head = z.object({ alg: z.literal('EdDSA'), kid: z.string().min(1), crit: z.never().optional() })
const Claims = z.object({
  iss: z.string().min(1), aud: z.string().min(1), iat: z.number().int(), exp: z.number().int(),
  jti: z.string().regex(/^[0-9a-f]{32}$/), use: z.string().min(1), method: z.string(), path: z.string(), body_sha256: z.string(),
  sub: z.string().min(1).max(120).optional(), name: z.string().min(1).max(120).optional(),
  reason: z.string().min(3).max(300).optional(),
})
export type PassClaims = z.infer<typeof Claims>

export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

/** The raw 32 bytes of a public key, as base64url. */
export const publicText = (key: KeyObject) => (key.type === 'private' ? createPublicKey(key) : key).export({ format: 'jwk' }).x!

function part(text: string) {
  const bytes = Buffer.from(text, 'base64url')
  return bytes.length > 0 && bytes.toString('base64url') === text ? bytes : null
}
function json(text: string): unknown {
  try { return JSON.parse(part(text)?.toString('utf8') ?? '') } catch { return null }
}

/** What a token says about itself. Only good for finding the key: the signature decides. */
export function claimed(token: string): { kid: string; iss: string } | null {
  const [head, payload] = token.length <= 8192 ? token.split('.', 2) : []
  const said = { ...(json(head ?? '') as object | null), iss: (json(payload ?? '') as { iss?: unknown } | null)?.iss } as { kid?: unknown; iss?: unknown }
  return typeof said.kid === 'string' && /^[\w.-]{1,64}$/.test(said.kid) && typeof said.iss === 'string' && /^[\w.-]{1,120}$/.test(said.iss) ? { kid: said.kid, iss: said.iss } : null
}

export interface PassCheck {
  token: string
  /** Public keys by kid: base64url of the raw 32 bytes. */
  keys: Record<string, string>
  iss: string; aud: string; use: string
  /** As they arrived. `path` includes the query, `body` is the bytes, or empty. */
  method: string; path: string; body: string | Uint8Array
  /** In seconds. */
  now?: number
}

/**
 * The claims, or null if anything is wrong. Never tell the sender what.
 * The caller still has to refuse a `jti` that was used before (for everything except `read` and `state`).
 */
export function verifyPass(check: PassCheck): PassClaims | null {
  const claims = verifyBeforeBody(check)
  return claims && isBodyOf(claims, check.body) ? claims : null
}
export const isBodyOf = (claims: PassClaims, body: string | Uint8Array) => claims.body_sha256 === sha256(body)

/** Everything but the body, so that a stranger's can be refused without waiting for it. The body still has to be checked with `isBodyOf`. */
export function verifyBeforeBody(check: Omit<PassCheck, 'body'>): PassClaims | null {
  const now = check.now ?? Date.now() / 1000
  const parts = check.token.length <= 8192 ? check.token.split('.') : []
  if (parts.length !== 3) return null
  const [head, payload, signature] = parts as [string, string, string]
  const { data: header } = Head.safeParse(json(head))
  if (!header || !Object.hasOwn(check.keys, header.kid)) return null
  const bytes = part(signature)
  if (bytes?.length !== 64) return null
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: check.keys[header.kid] }, format: 'jwk' })
    if (!verify(null, Buffer.from(`${head}.${payload}`), key, bytes)) return null
  } catch { return null }

  const { data: claims } = Claims.safeParse(json(payload))
  if (!claims) return null
  if (claims.iss !== check.iss || claims.aud !== check.aud) return null
  if (claims.exp <= now || claims.iat > now + AHEAD_SECONDS) return null
  if (claims.exp <= claims.iat || claims.exp - claims.iat > PASS_SECONDS) return null
  if (claims.method !== check.method || claims.path !== check.path) return null
  if (claims.use !== check.use) return null
  // Only Control speaks for a person
  if (claims.iss === CONTROL && (!claims.sub || !claims.name)) return null
  if ((claims.use === 'text' || claims.use === 'change') && !claims.reason) return null
  return claims
}

export interface PassInput {
  key: KeyObject; kid: string
  iss: string; aud: string; use: string
  method: string; path: string; body?: string | Uint8Array
  sub?: string; name?: string; reason?: string
  now?: number
}
export function signPass({ key, kid, body = '', now, ...claims }: PassInput): string {
  const iat = Math.floor(now ?? Date.now() / 1000)
  const all = { ...claims, iat, exp: iat + PASS_SECONDS, jti: randomBytes(16).toString('hex'), body_sha256: sha256(body) }
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const start = `${encode({ alg: 'EdDSA', typ: 'JWT', kid })}.${encode(all)}`
  return `${start}.${sign(null, Buffer.from(start), key).toString('base64url')}`
}
