import { generateKeyPairSync } from 'node:crypto'
import net from 'node:net'
import { beforeAll, describe, expect, test } from 'vitest'
import { guardedLookup, isPublic, nodeUrl } from '../../src/server/addresses.ts'
import { decryptKey, encryptKey, signingKey } from '../../src/server/keys.ts'
import { nodeClient, type NodeClientOptions } from '../../src/server/node-client.ts'
import { Status } from '../../src/shared/node-protocol.ts'
import { fakeNode, refuse, server, status } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let node: Awaited<ReturnType<typeof fakeNode>>
beforeAll(async () => {
  s = await server()
  node = await fakeNode(s.owner, s.config.encryptionKey)
})
const ask = (base_url = node.url, more: Partial<NodeClientOptions> = {}, method: 'GET' | 'POST' = 'GET') => nodeClient({ db: s.db, encryptionKey: s.config.encryptionKey, dev: true, ...more })({
  node: { id: node.id, base_url }, person: { id: 'p1', name: 'Zoë' }, use: method === 'GET' ? 'read' : 'change', method, path: '/control/v1/status', schema: Status, ...(method === 'POST' ? { body: { a: 1 }, reason: 'Because é' } : {}),
})

describe('keys', () => {
  test('are encrypted, and bound to their node and kid', async () => {
    const { privateKey } = generateKeyPairSync('ed25519')
    const secret = encryptKey(privateKey, s.config.encryptionKey, 'a', 'k')
    expect(secret.includes(Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url'))).toBe(false)
    expect(decryptKey(secret, s.config.encryptionKey, 'a', 'k').equals(privateKey)).toBe(true)
    expect(() => decryptKey(secret, s.config.encryptionKey, 'b', 'k')).toThrow()
    expect(() => decryptKey(secret, s.config.encryptionKey, 'a', 'k2')).toThrow()
    expect(() => decryptKey(secret, Buffer.alloc(32, 8), 'a', 'k')).toThrow()
    secret[40]! ^= 1
    expect(() => decryptKey(secret, s.config.encryptionKey, 'a', 'k')).toThrow()
  })
  test('the app can\'t change them, or where a node is', async () => {
    await expect(s.db.query(`UPDATE node_keys SET public_key = 'x'`)).rejects.toMatchObject({ code: '42501' })
    await expect(s.db.query(`UPDATE nodes SET base_url = 'https://evil.example'`)).rejects.toMatchObject({ code: '42501' })
    expect((await signingKey(s.db, s.config.encryptionKey, node.id)).kid).toMatch(/^c[0-9a-f]{12}$/)
  })
})

describe('addresses', () => {
  test.each([
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.9.9.9', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '2001:db8::1', '2001::1', '2002:7f00:1::', 'x', '',
  ])('%s is refused', (address) => expect(isPublic(address)).toBe(false))
  test.each(['8.8.8.8', '172.32.0.1', '100.63.0.1', '2606:4700::1111', '2a00:1450:4001::1'])('%s is allowed', (address) => expect(isPublic(address)).toBe(true))

  test.each([
    'http://node.example.com', 'https://127.0.0.1', 'https://[::1]', 'https://[::ffff:10.0.0.1]', 'https://2130706433', 'https://0x7f.1', 'https://169.254.169.254', 'https://user:pw@node.example.com',
    'https://node.example.com:8443', 'https://node.example.com/?a=1', 'https://node.example.com/#a', 'ftp://node.example.com', 'http://127.0.0.1:4310', 'nonsense',
  ])('%s is refused outside development', (url) => expect(() => nodeUrl(url, false)).toThrow())
  test('in development, http works only to this computer', () => {
    expect(nodeUrl('http://127.0.0.1:4310/x', true).allowed('10.0.0.1')).toBe(false)
    for (const url of ['http://10.0.0.1', 'http://node.example.com', 'http://127.0.0.1.example.com', 'https://127.0.0.1:4310']) expect(() => nodeUrl(url, true), url).toThrow()
  })

  test('a name that leads inside is refused, and nothing is sent', async () => {
    for (const addresses of [['127.0.0.1'], ['8.8.8.8', '10.0.0.1'], ['::1'], []]) {
      const find: NodeClientOptions['find'] = (_host, done) => done(null, addresses.map((address) => ({ address, family: net.isIP(address) })))
      expect(await ask('https://node.example.com', { find, dev: false }, 'POST')).toEqual({ ok: false, code: 'unreachable', sure: true, since: null })
    }
    // In development http reaches this computer, and the same guard stands there
    const before = node.seen.length
    const find: NodeClientOptions['find'] = (_host, done) => done(null, [{ address: '10.0.0.1', family: 4 }])
    expect(await ask(node.url.replace('127.0.0.1', 'localhost'), { find }, 'POST')).toMatchObject({ code: 'unreachable', sure: true })
    expect(node.seen.length).toBe(before)
  })
  test('the connection gets the address that was checked: a second lookup never happens', async () => {
    let asked = 0
    const lookup = guardedLookup(isPublic, (_host, done) => { asked++; done(null, [{ address: asked === 1 ? '8.8.8.8' : '127.0.0.1', family: 4 }]) })
    const got = await new Promise((done) => lookup('node.example.com', { all: true }, (_e, addresses) => done(addresses)))
    expect(got).toEqual([{ address: '8.8.8.8', family: 4 }])
    let lookups = 0
    const find: NodeClientOptions['find'] = (_host, done) => { lookups++; done(null, [{ address: '127.0.0.1', family: 4 }]) }
    expect((await ask(node.url.replace('127.0.0.1', 'localhost'), { find })).ok).toBe(true)
    expect(lookups).toBe(1)
  })
})

describe('answers', () => {
  test('a good one, with a pass that the node accepts', async () => {
    expect(await ask()).toMatchObject({ ok: true, value: { node: 'shop-main' } })
    expect(node.seen.at(-1)!.claims).toMatchObject({ iss: 'multipaas-control', aud: 'shop-main', sub: 'p1', name: 'Zoë', use: 'read', path: '/control/v1/status' })
    expect(node.seen.at(-1)!.claims.reason).toBeUndefined()
  })

  test.each([
    [401, 'wrong_pass', true], [403, 'switched_off', true], [403, 'changes_off', true], [403, 'text_off', true], [403, 'paused_by_client', true], [404, 'unsupported', true], [404, 'not_found', true],
    [409, 'changed', true], [409, 'maybe_done', true], [409, 'wrong_state', true], [409, 'paused', true], [422, 'looser', true], [429, 'too_many', true], [503, 'node_fault', false],
  ])('%s %s', async (code, name, sure) => {
    node.answers['POST /status'] = refuse(code, name)
    expect(await ask(undefined, undefined, 'POST')).toEqual({ ok: false, code: name, sure, since: null })
  })

  test.each([
    ['html', (_: any, res: any) => res.send('<html>'), 'bad_answer'],
    ['another shape', { hello: 1 }, 'bad_answer'],
    ['an empty version', status({ version: '' }), 'bad_answer'],
    ['a no with another status', refuse(404, 'switched_off'), 'bad_answer'],
    ['an unknown code', refuse(418, 'x'), 'bad_answer'],
    ['a fault without words', refuse(500, 'switched_off'), 'unreachable'],
    ['what a host says when the node is down', (_: any, res: any) => res.status(503).send('Service unavailable'), 'unreachable'],
    ['more than 2 MB', (_: any, res: any) => res.json({ ...status(), more: 'x'.repeat(2.1 * 1024 * 1024) }), 'bad_answer'],
  ])('%s is never a good or a sure answer', async (_name, answer, code) => {
    node.answers['POST /status'] = answer
    expect(await ask(undefined, undefined, 'POST')).toEqual({ ok: false, code, sure: false, since: null })
  })

  test('a redirect isn\'t followed', async () => {
    const before = node.seen.length
    node.answers['GET /status'] = (_: any, res: any) => res.redirect(302, `${node.url}/control/v1/agents`)
    expect(await ask()).toMatchObject({ ok: false, code: 'bad_answer' })
    node.answers['GET /status'] = (_: any, res: any) => res.redirect(307, 'http://169.254.169.254/latest/meta-data')
    expect(await ask()).toMatchObject({ ok: false, code: 'bad_answer' })
    expect(node.seen.length).toBe(before + 2)
    node.answers['GET /status'] = status()
  })

  test('too slow, cut off, or nobody there', async () => {
    node.answers['POST /status'] = () => {}
    const start = Date.now()
    expect(await ask(undefined, { timeoutMs: 200 }, 'POST')).toEqual({ ok: false, code: 'unreachable', sure: false, since: null })
    // Drips forever: the limit is for the whole answer
    node.answers['POST /status'] = (_: any, res: any) => { const t = setInterval(() => res.write(' '), 20); res.on('close', () => clearInterval(t)) }
    expect(await ask(undefined, { timeoutMs: 200 }, 'POST')).toMatchObject({ code: 'unreachable', sure: false })
    expect(Date.now() - start).toBeLessThan(2000)
    node.answers['POST /status'] = (_: any, res: any) => { res.writeHead(200, { 'content-length': 100 }); res.write('{'); setTimeout(() => res.destroy(), 20) }
    expect(await ask(undefined, undefined, 'POST')).toMatchObject({ code: 'unreachable', sure: false })
    expect(await ask('http://127.0.0.1:1', undefined, 'POST')).toEqual({ ok: false, code: 'unreachable', sure: true, since: null })
  })
})
