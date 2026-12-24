import { generateKeyPairSync, createHash, randomBytes, sign } from 'node:crypto'
import { expect } from 'vitest'
import { NODE_IDS } from '../src/standin/data.ts'
import { startStandin, type StandinOptions } from '../src/standin/server.ts'

export const newId = () => randomBytes(16).toString('hex')

export async function standin(more: Partial<StandinOptions> = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const x = publicKey.export({ format: 'jwk' }).x!
  let offset = 0
  const now = () => Date.now() + offset
  const server = await startStandin({ port: 0, keys: Object.fromEntries(NODE_IDS.map((id) => [id, { a: x }])), now, wakeMs: 20, testHelpers: true, ...more })

  function pass(node: string, method: string, path: string, body: string, use: string, extra: object = {}) {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const iat = Math.floor(now() / 1000)
    const claims = {
      iss: 'multipaas-control', aud: node, sub: 'p1', name: 'Test Person', iat, exp: iat + 60, jti: newId(), use, method, path,
      body_sha256: createHash('sha256').update(body).digest('hex'), reason: use === 'read' ? undefined : 'Testing this', ...extra,
    }
    const start = `${encode({ alg: 'EdDSA', typ: 'JWT', kid: 'a' })}.${encode(claims)}`
    return `${start}.${sign(null, Buffer.from(start), privateKey).toString('base64url')}`
  }

  async function send(node: string, method: string, path: string, body = '', token?: string) {
    const res = await fetch(`${server.url}/${node}${path}`, { method, body: body || undefined, headers: token ? { authorization: `Bearer ${token}` } : {} })
    return { status: res.status, body: (await res.json()) as any }
  }

  return {
    server, pass, send, now,
    forward: (ms: number) => { offset += ms },
    get: (node: string, path: string) => send(node, 'GET', `/control/v1/${path}`, '', pass(node, 'GET', `/control/v1/${path}`, '', 'read')),
    post(node: string, path: string, body: object = {}, method = 'POST', use = 'change') {
      const text = JSON.stringify(body)
      return send(node, method, `/control/v1/${path}`, text, pass(node, method, `/control/v1/${path}`, text, use))
    },
    async helper(node: string, what: string, body: object = {}) {
      const res = await fetch(`${server.url}/_test/${node}/${what}`, { method: 'POST', body: JSON.stringify(body) })
      const answer = { status: res.status, body: (await res.json()) as any }
      expect(answer.status).toBe(200)
      return answer.body
    },
  }
}
