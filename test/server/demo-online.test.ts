/** Putting the demo online: the command line's part, and the demo nodes with the settings they get there. */
import { createPrivateKey } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { DEMO_NODE_IDS } from '../../src/server/demo-nodes.ts'
import { demoEventKeys, demoSetup, setRolePasswords } from '../../src/server/online.ts'
import { publicText, sha256 } from '../../src/shared/pass.ts'
import { NODE_IDS } from '../../src/standin/data.ts'
import { MADE_UP, startStandin } from '../../src/standin/server.ts'
import { onlineOptions } from '../../src/standin/settings.ts'
import { createApp } from '../../src/server/app.ts'
import { database, listen, onlineConfig, record, server } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'demo-online-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const file = (name: string) => join(dir, name)
const mode = (path: string) => statSync(path).mode & 0o777
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const key = Buffer.alloc(32, 7)

describe('the demo online', () => {
  test('the same nodes on both sides', () => expect(DEMO_NODE_IDS).toEqual(NODE_IDS))

  test('event keys: made once, kept, and only for the owner of the file', () => {
    expect(demoEventKeys(file('events'))).toBe(7)
    const first = readFileSync(file('events'), 'utf8')
    expect(mode(file('events'))).toBe(0o600)
    expect(demoEventKeys(file('events'))).toBe(0)
    expect(readFileSync(file('events'), 'utf8')).toBe(first)
    writeFileSync(file('broken'), 'PRIVATE-not-json')
    expect(() => demoEventKeys(file('broken'))).toThrow(/^.*is not a file of event keys$/)
    expect(() => demoEventKeys(file('broken'))).not.toThrow(/PRIVATE/)
  })

  test('set up once, again, and at another address. Control and the demo nodes then understand each other', async () => {
    const s = await server()
    demoEventKeys(file('events'))
    const files = { keysOut: file('keys'), eventKeysIn: file('events') }
    await demoSetup(s.owner, key, 'http://127.0.0.1:1', files, true)
    const keys = readFileSync(file('keys'), 'utf8')
    expect(keys).not.toContain('PRIVATE')
    const lines = (await record(s.owner)).length

    await demoSetup(s.owner, key, 'http://127.0.0.1:1', files, true)
    expect(readFileSync(file('keys'), 'utf8')).toBe(keys)
    expect((await record(s.owner)).length).toBe(lines)

    // As the service gets them: from the environment alone
    const options = onlineOptions({ STANDIN_KEYS: keys, STANDIN_EVENT_KEYS: readFileSync(file('events'), 'utf8'), CONTROL_URL: 'https://control.example.test' })
    expect(options).toMatchObject({ host: '0.0.0.0', port: 8080, testHelpers: false })
    const nodes = await startStandin({ ...options, port: 0, host: '127.0.0.1', events: { url: s.url } })
    await demoSetup(s.owner, key, nodes.url, files, true)
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'demo.setup', person: 'Command line' })
    expect((await s.owner.query('SELECT count(*)::int AS n FROM node_keys')).rows[0].n).toBe(7)
    expect((await s.owner.query('SELECT count(*)::int AS n FROM node_event_keys WHERE retired_at IS NULL')).rows[0].n).toBe(7)

    expect(await (await fetch(`${nodes.url}/`)).text()).toBe(`${MADE_UP}\n`)
    expect((await fetch(`${nodes.url}/_test/demo-shop-test/reset`, { method: 'POST' })).status).toBe(404)
    // Control asks with its key, and the node knows it
    const owner = await s.signedIn('owner')
    const asked = await owner.get('/api/nodes/demo-shop-test/check')
    expect(asked.status).toBe(200)
    expect(asked.body.checks.length).toBeGreaterThan(0)
    await nodes.close()

    // And the node's word reaches Control, signed with the key that was registered. A helper makes the node say something
    const talking = await startStandin({ ...options, port: 0, host: '127.0.0.1', events: { url: s.url }, testHelpers: true })
    const said = await fetch(`${talking.url}/_test/demo-shop-test/event`, { method: 'POST', body: '{"type":"started","data":{"version":"made-up"}}' })
    expect(await said.json()).toEqual({ sent: true })
    await vi.waitFor(async () => expect((await s.owner.query(`SELECT 1 FROM node_events WHERE node_id = 'demo-shop-test'`)).rowCount).toBeGreaterThan(0), { timeout: 12_000, interval: 200 })
    await talking.close()
  })

  test('refusals: another encryption key, a real node, a public http address, keys that are missing', async () => {
    const s = await database()
    demoEventKeys(file('events'))
    const files = { keysOut: file('keys2'), eventKeysIn: file('events') }
    for (const address of ['http://nodes.example.com', 'https://10.0.0.1', 'https://nodes.example.com:8443', 'not an address']) {
      await expect(demoSetup(s.owner, key, address, files)).rejects.toThrow('must be https')
    }
    await expect(demoSetup(s.owner, key, 'https://nodes.example.com', { ...files, eventKeysIn: file('none') })).rejects.toThrow('demo-event-keys')
    writeFileSync(file('few'), '{}')
    await expect(demoSetup(s.owner, key, 'https://nodes.example.com', { ...files, eventKeysIn: file('few') })).rejects.toThrow('has no key for')
    await demoSetup(s.owner, key, 'https://nodes.example.com', files)
    await expect(demoSetup(s.owner, Buffer.alloc(32, 8), 'https://other.example.com', files)).rejects.toThrow('CONTROL_KEY_ENCRYPTION_KEY')
    expect((await s.owner.query(`SELECT base_url FROM nodes WHERE id = 'old-mill-main'`)).rows[0].base_url).toBe('https://nodes.example.com/old-mill-main')
    await s.owner.query(`UPDATE nodes SET database = 'Neon' WHERE id = 'demo-shop-test'`)
    await expect(demoSetup(s.owner, key, 'https://other.example.com', files)).rejects.toThrow("isn't made up")
    expect((await s.owner.query(`SELECT base_url FROM nodes WHERE id = 'old-mill-main'`)).rows[0].base_url).toBe('https://nodes.example.com/old-mill-main')
  })

  // That the passwords then work, set by an owner who isn't a superuser, is checked with the image (scripts/check_image.sh)
  test('role passwords go into files, and stay when run again', async () => {
    const s = await database()
    const out = { app: file('app'), intake: file('intake') }
    await setRolePasswords(s.ownerUrl, 'db.example.com', out)
    const app = new URL(readFileSync(out.app, 'utf8'))
    expect(app).toMatchObject({ username: 'control_app', host: 'db.example.com', search: '?sslmode=verify-full', pathname: new URL(s.ownerUrl).pathname })
    expect(app.password).toMatch(/^[0-9a-f]{64}$/)
    expect(new URL(readFileSync(out.intake, 'utf8')).password).not.toBe(app.password)
    expect([mode(out.app), mode(out.intake)]).toEqual([0o600, 0o600])
    await setRolePasswords(s.ownerUrl, 'db.example.com', out)
    expect(new URL(readFileSync(out.app, 'utf8')).password).toBe(app.password)
    for (const host of ['postgresql://x@db', 'db/other', 'a@b', '']) await expect(setRolePasswords(s.ownerUrl, host, out)).rejects.toThrow('host')
  })

  test('the demo nodes refuse wrong settings, without quoting them', () => {
    const pem = createPrivateKey(json(file('events'))['demo-shop-test'].pem)
    const good = { STANDIN_KEYS: JSON.stringify({ 'demo-shop-test': { c1: publicText(pem) } }), STANDIN_EVENT_KEYS: readFileSync(file('events'), 'utf8'), CONTROL_URL: 'https://control.example.test' }
    expect(() => onlineOptions(good)).not.toThrow()
    expect(onlineOptions({ STANDIN_KEYS: good.STANDIN_KEYS, STANDIN_EVENTS: '0' }).events).toBeUndefined()
    for (const [name, value] of [['STANDIN_KEYS', ''], ['STANDIN_KEYS', 'SECRET'], ['STANDIN_EVENT_KEYS', 'SECRET'], ['STANDIN_EVENT_KEYS', '{}'], ['CONTROL_URL', 'http://control.example.test'], ['STANDIN_TEST_HELPERS', '1']]) {
      const wrong = () => onlineOptions({ ...good, [name!]: value })
      expect(wrong).toThrow(name)
      expect(wrong).not.toThrow(/SECRET/)
    }
  })
})

// The check after a deploy compares this with the address it came from (scripts/check_live.sh)
test('health says which address was counted: the one the proxy added, not what the sender wrote', async () => {
  const { db } = await database()
  const url = await listen(createApp({ config: onlineConfig(), db }))
  const answer = await fetch(`${url}/api/health`, { headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' } })
  expect(answer.headers.get('x-counted-as')).toBe(sha256('198.51.100.7'))
  expect(await answer.json()).toEqual({ ok: true })
})
