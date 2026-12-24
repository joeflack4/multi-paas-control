/** The node's own check of a pass, steps 1 to 4 of docs/node-protocol.md. The caller refuses a `jti` seen before. */
import { createHash, createPublicKey, verify } from 'node:crypto'
import { PASS_SECONDS } from '../shared/node-protocol.ts'

export interface Claims { sub: string; name: string; use: string; jti: string; reason?: string; iat: number; exp: number }

export interface Sent {
  token: string
  keys: Record<string, string>
  aud: string
  /** The use the address needs. Leave out for an address the node doesn't know. */
  use?: string
  method: string; path: string; body: string | Uint8Array
  /** Seconds. */
  now: number
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const short = (value: unknown, min: number, max: number) => typeof value === 'string' && value.length >= min && value.length <= max

function decode(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
    return object(value) ? value : null
  } catch { return null }
}

export function checkPass(sent: Sent): Claims | null {
  if (sent.token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(sent.token)) return null
  const [head, payload, signature] = sent.token.split('.') as [string, string, string]
  const header = decode(head)
  if (!header || header.alg !== 'EdDSA' || 'crit' in header) return null
  const kid = header.kid
  if (typeof kid !== 'string' || !Object.hasOwn(sent.keys, kid)) return null
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: sent.keys[kid] }, format: 'jwk' })
    if (!verify(null, Buffer.from(`${head}.${payload}`), key, Buffer.from(signature, 'base64url'))) return null
  } catch { return null }

  const claims = decode(payload)
  if (!claims) return null
  const { iss, aud, sub, name, use, jti, reason, iat, exp, method, path, body_sha256 } = claims
  if (iss !== 'multipaas-control' || aud !== sent.aud) return null
  if (!Number.isInteger(iat) || !Number.isInteger(exp)) return null
  const from = iat as number, to = exp as number
  if (to <= sent.now || from > sent.now + 30 || to <= from || to - from > PASS_SECONDS) return null
  if (method !== sent.method || path !== sent.path) return null
  if (body_sha256 !== createHash('sha256').update(sent.body).digest('hex')) return null
  if (use !== 'read' && use !== 'text' && use !== 'change') return null
  if (sent.use !== undefined && use !== sent.use) return null
  if (reason !== undefined && !short(reason, 3, 300)) return null
  if (use !== 'read' && reason === undefined) return null
  if (!short(sub, 1, 120) || !short(name, 1, 120)) return null
  if (typeof jti !== 'string' || !/^[0-9a-f]{32}$/.test(jti)) return null
  return { sub: sub as string, name: name as string, use, jti, reason: reason as string | undefined, iat: from, exp: to }
}
