/** Writes the signature cases in contract/. The keys are made up and public, and always the same, so the files only change when the rules do. */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const NOW = 1800000000
const sha = (text) => createHash('sha256').update(text).digest('hex')
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
// A private key from a fixed seed: the 16 bytes before it are how PKCS#8 wraps Ed25519
const keyFrom = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), createHash('sha256').update(seed).digest()]), format: 'der', type: 'pkcs8' })
const publicPart = (key) => createPublicKey(key).export({ format: 'jwk' }).x
const right = keyFrom('contract test key 1, not a secret')
const other = keyFrom('contract test key 2, not a secret')

function token(claims, { key = right, head = {} } = {}) {
  const start = `${b64({ alg: 'EdDSA', typ: 'JWT', kid: 'k1', ...head })}.${b64(claims)}`
  return `${start}.${sign(null, Buffer.from(start), key).toString('base64url')}`
}
const without = (claims, name) => Object.fromEntries(Object.entries(claims).filter(([key]) => key !== name))

function write(file, about, base, more) {
  const body = '{"action_id":"11111111111111111111111111111111","note":"café"}'
  const claims = { ...base.claims, jti: 'c'.repeat(32), iat: NOW - 5, exp: NOW + 55, method: 'POST', path: base.path, body_sha256: sha(body) }
  const request = { method: 'POST', path: base.path, body, use: base.claims.use }
  const add = (name, changed = {}, options = {}, sent = {}) => ({ name, accept: false, ...request, ...sent, token: token({ ...claims, ...changed }, options) })
  const good = token(claims)
  const [head, payload, signature] = good.split('.')
  const cases = [
    { ...add('right'), accept: true },
    { ...add('right, just made by a clock that is 20 seconds ahead', { iat: NOW + 20, exp: NOW + 80 }), accept: true },
    { ...add('right, a read without a body', { method: 'GET', path: base.readPath, body_sha256: sha(''), use: base.readUse, ...(base.claims.reason ? { reason: undefined } : {}) }, {}, { method: 'GET', path: base.readPath, body: '', use: base.readUse }), accept: true },
    add('signed with another key', {}, { key: other }),
    add('unknown kid', {}, { head: { kid: 'k2' } }),
    add('no kid', {}, { head: { kid: undefined } }),
    add('says alg none', {}, { head: { alg: 'none' } }),
    add('says alg HS256', {}, { head: { alg: 'HS256' } }),
    add('has crit', {}, { head: { crit: ['x'], x: 1 } }),
    { name: 'no signature', accept: false, ...request, token: `${head}.${payload}.` },
    { name: 'claims changed after signing', accept: false, ...request, token: `${head}.${b64({ ...claims, exp: NOW + 59 })}.${signature}` },
    { name: 'not a token', accept: false, ...request, token: 'abc' },
    { name: 'empty', accept: false, ...request, token: '' },
    add('ends exactly now', { iat: NOW - 60, exp: NOW }),
    add('ended', { iat: NOW - 90, exp: NOW - 30 }),
    add('lasts too long', { exp: NOW + 56 }),
    add('made too far ahead', { iat: NOW + 31, exp: NOW + 91 }),
    add('exp is text', { exp: String(NOW + 55) }),
    add('exp before iat', { iat: NOW + 10, exp: NOW + 5 }),
    ...['iss', 'aud', 'exp', 'iat', 'jti', 'use', 'method', 'path', 'body_sha256'].map((name) => ({ name: `no ${name}`, accept: false, ...request, token: token(without(claims, name)) })),
    add('another iss', { iss: 'someone' }),
    add('another aud', { aud: 'other-node' }),
    add('aud is a list', { aud: [claims.aud, 'other-node'] }),
    add('jti too short', { jti: 'abc' }),
    add('another use', { use: base.readUse }),
    add('another method', { method: 'PUT' }),
    add('another path', { path: `${base.path}x` }),
    add('another query', {}, {}, { path: `${base.path}?x=1` }),
    add('another body', {}, {}, { body: body.replace('café', 'cafe') }),
    ...more({ add, claims, request, without, token }),
  ]
  writeFileSync(new URL(`../contract/${file}`, import.meta.url), `${JSON.stringify({ about, keys: { k1: publicPart(right) }, now: NOW, aud: claims.aud, iss: claims.iss, cases }, null, 1)}\n`)
  console.log(file, cases.length)
}

const about = (who) => `Passes that ${who} must accept or refuse. Keys are made up: base64url of the raw 32 public bytes, by kid. \`now\` is the time to test at, in seconds. \`use\` is the one that the address needs. \`path\` and \`body\` are as they arrived. Made by scripts/make_contract.mjs.`
write('control-passes.json', about('a node'), {
  claims: { iss: 'multipaas-control', aud: 'shop-main', sub: 'person1', name: 'Test Person', use: 'change', reason: 'The café asked for it' },
  path: '/control/v1/runs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/stop', readPath: '/control/v1/runs?status=failed&limit=20', readUse: 'read',
}, ({ add, claims, request, without, token }) => [
  { ...add('right, a look at text', { use: 'text' }, {}, { use: 'text' }), accept: true },
  { name: 'no sub', accept: false, ...request, token: token(without(claims, 'sub')) },
  { name: 'no name', accept: false, ...request, token: token(without(claims, 'name')) },
  { name: 'a change without a reason', accept: false, ...request, token: token(without(claims, 'reason')) },
  add('a reason that is too short', { reason: 'x' }),
  add('a reason that is too long', { reason: 'x'.repeat(301) }),
  add('a look at text without a reason', { use: 'text', reason: undefined }, {}, { use: 'text' }),
  add('a pass for text used for a change', { use: 'text' }),
])
write('site-passes.json', about('Control, from the public site,'), {
  claims: { iss: 'multipaas-site', aud: 'multipaas-control', use: 'request' },
  path: '/intake/v1/site/requests', readPath: `/intake/v1/site/requests/${'a'.repeat(32)}`, readUse: 'state',
}, () => [])
write('event-passes.json', about('Control, from a node,'), {
  claims: { iss: 'shop-main', aud: 'multipaas-control', use: 'event' },
  path: '/intake/v1/node-events', readPath: '/intake/v1/node-events', readUse: 'read',
}, () => [])
