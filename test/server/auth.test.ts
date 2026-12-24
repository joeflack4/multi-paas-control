import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { allRoutes, createApp } from '../../src/server/app.ts'
import { makeLink } from '../../src/server/auth.ts'
import { mount } from '../../src/server/http.ts'
import { Browser, listen, onlineConfig, Passkey, record, server } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
beforeAll(async () => { s = await server() })

const register = async (browser: Browser, token: string, key: Passkey, name?: string) => {
  const options = await browser.post('/api/auth/register/options', { token, ...(name ? { name } : {}) })
  if (options.status !== 200) return options
  return browser.post('/api/auth/register/verify', { token, response: key.create(options.body) })
}
const login = async (browser: Browser, key: Passkey) => browser.post('/api/auth/login/verify', { response: key.get((await browser.post('/api/auth/login/options')).body) })

describe('sign-in', () => {
  const key = new Passkey()
  let joe: Browser

  test('nobody there: only a link makes the first owner', async () => {
    joe = s.stranger()
    expect((await joe.get('/api/session')).body).toEqual({ person: null, setup: true, demo: true })
    expect((await joe.post('/api/auth/register/options', { token: 'x'.repeat(43) })).body.code).toBe('not_allowed')
    const old = await makeLink(s.owner)
    const token = await makeLink(s.owner)
    expect((await joe.post('/api/auth/register/options', { token: old })).body.code).toBe('not_allowed')

    for (const lies of [{ origin: 'https://evil.example' }, { rpId: 'evil.example' }, { verified: false }]) {
      expect((await register(joe, token, new Passkey(lies), 'Joe')).body.code, JSON.stringify(lies)).toBe('not_allowed')
    }
    // Two at once, each with its own challenge: one wins
    const options = await Promise.all([1, 2].map(() => joe.post('/api/auth/register/options', { token, name: 'Joe Test' })))
    const others = [key, new Passkey()].map((k, i) => [s.stranger(), { token, response: k.create(options[i]!.body) }] as const)
    const answers = await Promise.all(others.map(([b, body]) => b.post('/api/auth/register/verify', body)))
    expect(answers.map((a) => a.status).sort()).toEqual([200, 403])
    const won = answers.findIndex((a) => a.status === 200)
    expect(answers[won]!.body).toMatchObject({ setup: false, person: { name: 'Joe Test', role: 'owner' } })
    joe = others[won]![0]
    if (won === 1) { // Keep one name for the winner's key
      await s.owner.query('DELETE FROM sessions'); await s.owner.query('DELETE FROM passkeys'); await s.owner.query('UPDATE links SET used_at = now()')
      expect((await register(joe, await makeLink(s.owner, 'Joe Test'), key)).status).toBe(200)
    }
    await expect(makeLink(s.owner)).rejects.toThrow('has an account already')
    expect((await joe.post('/api/auth/register/options', { token })).body.code).toBe('not_allowed')
  })

  test('the cookie is strict, and the database holds only its hash', async () => {
    const answer = await login(joe, key)
    expect(answer.status).toBe(200)
    expect(answer.headers.getSetCookie().at(-1)).toMatch(/^control=[\w-]{43}; Max-Age=43200; Path=\/; Expires=.*; HttpOnly; SameSite=Strict$/)
    const { rows } = await s.owner.query('SELECT token_hash FROM sessions')
    expect(rows.map((r) => r.token_hash)).not.toContain(joe.cookie.split('=')[1])
    expect((await joe.get('/api/session')).body.person.name).toBe('Joe Test')
  })

  test('a challenge works once, and only for what it was made for', async () => {
    const { body: options } = await joe.post('/api/auth/login/options')
    const response = key.get(options)
    expect((await joe.post('/api/auth/login/verify', { response })).status).toBe(200)
    expect((await joe.post('/api/auth/login/verify', { response })).body.code).toBe('not_allowed')

    const forLogin = (await joe.post('/api/auth/login/options')).body
    expect((await joe.post('/api/auth/again/verify', { response: key.get(forLogin) })).body.code).toBe('not_allowed')
    const forAgain = (await joe.post('/api/auth/again/options', { for: { action: 'a'.repeat(32) } })).body
    expect((await joe.post('/api/auth/login/verify', { response: key.get(forAgain) })).body.code).toBe('not_allowed')
    // Another session of the same person
    const second = s.stranger()
    await login(second, key)
    expect((await second.post('/api/auth/again/verify', { response: key.get(forAgain) })).body.code).toBe('not_allowed')
    expect((await joe.post('/api/auth/again/verify', { response: key.get(forAgain) })).status).toBe(200)

    const late = (await joe.post('/api/auth/login/options')).body
    await s.owner.query(`UPDATE challenges SET expires_at = now() - interval '1 second'`)
    expect((await joe.post('/api/auth/login/verify', { response: key.get(late) })).body.code).toBe('not_allowed')
  })

  test('another key, no verification, another origin, or a counter that went back', async () => {
    const answer = async (change: (k: Passkey) => void, lies = {}) => {
      const copy = Object.assign(new Passkey(lies), { id: key.id, keys: (key as any).keys, counter: key.counter })
      change(copy)
      return (await login(s.stranger(), copy)).body.code
    }
    expect(await answer((k) => { (k as any).keys = (new Passkey() as any).keys })).toBe('not_allowed')
    expect(await answer(() => {}, { verified: false })).toBe('not_allowed')
    expect(await answer(() => {}, { origin: 'http://localhost:4301' })).toBe('not_allowed')
    expect(await answer((k) => { k.counter = 0 })).toBe('not_allowed')
    expect((await login(s.stranger(), new Passkey())).body.code).toBe('not_allowed')
    expect((await record(s.owner)).filter((l) => l.kind === 'auth.login' && l.outcome === 'refused')).toHaveLength(4)
  })

  test('"again" needs the passkey of the same person', async () => {
    const helper = await s.signedIn('helper')
    const { body } = await helper.post('/api/auth/again/options', { for: { action: 'a'.repeat(32) } })
    expect(body.allowCredentials ?? []).toEqual([])
    expect((await helper.post('/api/auth/again/verify', { response: key.get(body) })).body.code).toBe('not_allowed')
  })

  test('a recovery link is for an owner, works once, and ends other sessions', async () => {
    await expect(makeLink(s.owner, 'Test helper')).rejects.toThrow('No owner')
    const token = await makeLink(s.owner, 'Joe Test')
    const phone = s.stranger()
    expect((await register(phone, token, new Passkey(), 'Another Name')).body.person.name).toBe('Joe Test')
    expect((await joe.get('/api/session')).body.person).toBeNull()
    expect((await register(phone, token, new Passkey())).body.code).toBe('not_allowed')
    const late = await makeLink(s.owner, 'Joe Test')
    await s.owner.query(`UPDATE links SET expires_at = now() - interval '1 second'`)
    expect((await register(phone, late, new Passkey())).body.code).toBe('not_allowed')
  })

  test('sessions end: signed out, 30 minutes idle, 12 hours, person switched off', async () => {
    const works = async (b: Browser) => (await b.get('/api/nodes')).status
    const out = await s.signedIn('viewer')
    const cookie = out.cookie
    expect(await works(out)).toBe(200)
    await out.post('/api/auth/logout')
    out.cookie = cookie
    expect(await works(out)).toBe(401)
    for (const [column, time] of [['last_used_at', '31 minutes'], ['created_at', '721 minutes']]) {
      const b = await s.signedIn('viewer')
      await s.owner.query(`UPDATE sessions SET ${column} = now() - $1::interval WHERE token_hash = $2`, [time, b.hash])
      expect(await works(b), column).toBe(401)
    }
    const gone = await s.signedIn('owner')
    await s.owner.query('UPDATE people SET disabled_at = now() WHERE id = $1', [gone.id])
    expect(await works(gone)).toBe(401)
  })
})

describe('every route', () => {
  test('has a rule, and nothing is there without one', () => {
    const options = { config: s.config, db: s.db }
    const known = new Set(allRoutes(options).map((r) => `${r.method} ${r.path}`))
    const layers = (createApp({ ...options, webDir: '/nowhere' }) as any).router.stack.filter((l: any) => l.route)
    expect(layers.length).toBe(known.size)
    for (const { route } of layers) for (const method of Object.keys(route.methods)) expect(known).toContain(`${method} ${route.path}`)
    expect(allRoutes(options).filter((r) => r.rule === 'anyone').map((r) => r.path).sort()).toEqual([
      '/api/auth/login/options', '/api/auth/login/verify', '/api/auth/logout', '/api/auth/register/options', '/api/auth/register/verify', '/api/health', '/api/session',
    ])
    const { rule: _, ...bare } = allRoutes(options)[0]!
    expect(() => mount(createApp(options), [bare as never], s.config, s.db)).toThrow('has no rule')
  })

  test('refuses a stranger, and a request that isn\'t from our page', async () => {
    const owner = await s.signedIn('owner', { may_read_text: true, may_decide: true })
    for (const { method, path, rule } of allRoutes({ config: s.config, db: s.db })) {
      const address = path.replace(/:\w+/g, 'a')
      if (rule !== 'anyone') expect((await s.stranger().send(method.toUpperCase(), address, method === 'post' ? {} : undefined)).status, path).toBe(401)
      if (method === 'get') continue
      for (const headers of [{ origin: 'https://evil.example' }, { origin: undefined }, { origin: 'null' }, { 'x-control': undefined }, { 'x-control': '0' }]) {
        const answer = await owner.post(address, {}, headers)
        expect([answer.status, answer.body.code], `${path} ${JSON.stringify(headers)}`).toEqual([403, 'not_allowed'])
      }
    }
  })

  test('a viewer can\'t preview, or read text without that right', async () => {
    const viewer = await s.signedIn('viewer', { may_decide: true })
    expect((await viewer.post('/api/actions/preview', {})).status).toBe(403)
    const owner = await s.signedIn('owner')
    expect((await owner.post(`/api/nodes/x/runs/${'a'.repeat(32)}/text`, { reason: 'Because' })).status).toBe(403)
  })
})

describe('web safety', () => {
  test('headers, and errors that tell nothing', async () => {
    const answer = await s.stranger().get('/api/health')
    expect(answer.body).toEqual({ ok: true })
    expect(answer.headers.get('content-security-policy')).toMatch(/default-src 'none'; script-src 'self';/)
    expect(answer.headers.get('content-security-policy')).not.toContain('unsafe')
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(answer.headers.get('x-powered-by')).toBeNull()

    const viewer = await s.signedIn('viewer')
    expect((await viewer.post('/api/auth/login/options', '{"a": secret')).body).toEqual({ error: 'This was not understood.', code: 'invalid' })
    expect((await viewer.post('/api/auth/login/options', { a: 'x'.repeat(70_000) })).status).toBe(413)
    expect((await viewer.get('/api/record?limit=5&limit=6')).body).toMatchObject({ code: 'invalid', fields: ['limit'] })
    expect((await viewer.get('/api/record?nothing=5')).status).toBe(422)
    expect((await viewer.get('/api/nothing')).body.code).toBe('not_found')
    expect((await viewer.get('/api/record')).body.lines.length).toBeGreaterThan(5)
    expect((await viewer.get('/api/record/check')).body.ok).toBe(true)
  })

  test('online: a Secure __Host- cookie, HSTS, the page for other addresses, and a limit on sign-in', async () => {
    const config = onlineConfig()
    const webDir = mkdtempSync(join(tmpdir(), 'control-web-'))
    writeFileSync(join(webDir, 'index.html'), '<p>The page</p>')
    const b = new Browser(await listen(createApp({ config, db: s.db, webDir, signInsPerMinute: 5 })))
    const page = await b.get('/nodes/some-node')
    expect([page.status, page.body]).toEqual([200, '<p>The page</p>'])
    expect(page.headers.get('strict-transport-security')).toBeTruthy()
    expect((await b.get('/api/other')).status).toBe(404)
    expect((await b.get('/..%2f..%2fetc/passwd')).body).not.toContain('root:')

    const headers = { origin: config.origin }
    const key = new Passkey({ origin: config.origin, rpId: config.rpId })
    const token = await makeLink(s.owner, (await s.signedIn('owner', { name: 'Online Owner' })).id)
    const options = await b.post('/api/auth/register/options', { token }, headers)
    const answer = await b.post('/api/auth/register/verify', { token, response: key.create(options.body) }, headers)
    expect(answer.headers.getSetCookie()[0]).toMatch(/^__Host-control=[\w-]{43}; .*HttpOnly; Secure; SameSite=Strict$/)
    const codes = []
    for (let i = 0; i < 5; i++) codes.push((await b.post('/api/auth/login/options', {}, headers)).status)
    expect(codes).toEqual([200, 200, 200, 429, 429])
  })
})
