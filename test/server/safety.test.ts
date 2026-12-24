/** What the first security look found, and the brake. Each of these failed before it was fixed. */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { network } from '../../src/server/addresses.ts'
import { settleActions } from '../../src/server/actions.ts'
import { createApp } from '../../src/server/app.ts'
import { makeLink, revokePasskeys } from '../../src/server/auth.ts'
import { ownerUrl } from '../../src/server/config.ts'
import { checkRecord } from '../../src/server/record.ts'
import { keepSettling, openDatabase } from '../../src/server/start.ts'
import type { PasskeyFor } from '../../src/shared/api.ts'
import { Changes, NodeEvents, Status } from '../../src/shared/node-protocol.ts'
import { agents, Browser, fakeNode, limits, listen, onlineConfig, Passkey, passkeyUsed, record, RUN, run, server, status, testConfig } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let node: Awaited<ReturnType<typeof fakeNode>>
type Who = Awaited<ReturnType<typeof s.signedIn>>
const NODES = ['shop-main', 'shop-two', 'shop-three', 'shop-four']
beforeAll(async () => {
  s = await server({ client: { timeoutMs: 400 } })
  node = await fakeNode(s.owner, s.config.encryptionKey)
  for (const id of NODES.slice(1)) await fakeNode(s.owner, s.config.encryptionKey, id)
})
beforeEach(() => {
  for (const key of Object.keys(node.answers)) delete node.answers[key]
  Object.assign(node.answers, { 'GET /status': status(), [`GET /runs/${RUN}`]: run(), 'GET /agents': agents(), 'GET /limits': limits() })
  node.seen.length = 0
})

const stop = (node_id = 'shop-main') => ({ type: 'run.stop', node_id, run_id: RUN })
const limit = (value: number) => ({ type: 'limit.set', node_id: 'shop-main', limit: 'usd_per_day', value })
const preview = (who: Browser, action: unknown) => who.post('/api/actions/preview', { action })
const confirm = (who: Browser, id: string) => who.post(`/api/actions/${id}/confirm`, { reason: 'The client asked' })
const text = (who: Browser, run_id = RUN) => who.post(`/api/nodes/shop-main/runs/${run_id}/text`, { reason: 'The client asked' })
const both = async (who: Browser, action: unknown) => confirm(who, (await preview(who, action)).body.id)

const register = async (b: Browser, token: string, key: Passkey) =>
  b.post('/api/auth/register/verify', { token, response: key.create((await b.post('/api/auth/register/options', { token })).body) })
const login = async (b: Browser, key: Passkey) => b.post('/api/auth/login/verify', { response: key.get((await b.post('/api/auth/login/options')).body) })
const again = async (b: Browser, key: Passkey, what: PasskeyFor) =>
  b.post('/api/auth/again/verify', { response: key.get((await b.post('/api/auth/again/options', { for: what })).body) })
/** An owner with a passkey in software, signed in with it. */
async function withPasskey(name: string) {
  const { id } = await s.signedIn('owner', { name, may_read_text: true })
  const key = new Passkey()
  const b = s.stranger()
  expect((await register(b, await makeLink(s.owner, id), key)).status).toBe(200)
  return { id, key, b }
}

describe('a lost passkey', () => {
  test('stops working after a recovery, and the thief is signed out', async () => {
    const { id, key, b: thief } = await withPasskey('Owner Lost')
    const mine = new Passkey()
    expect((await register(s.stranger(), await makeLink(s.owner, id), mine)).status).toBe(200)
    expect((await thief.get('/api/nodes')).status).toBe(401)
    expect((await login(s.stranger(), key)).body.code).toBe('not_allowed')
    expect((await record(s.owner)).at(-1)).toMatchObject({ person: 'Owner Lost', kind: 'auth.login', outcome: 'refused' })
    expect((await login(s.stranger(), mine)).status).toBe(200)
  })
  test('can be shut out at once from the command line, for anybody', async () => {
    const { id, key, b } = await withPasskey('Owner Revoked')
    const options = (await b.post('/api/auth/login/options')).body
    expect(await revokePasskeys(s.owner, 'Owner Revoked')).toBe(1)
    expect((await b.get('/api/nodes')).status).toBe(401)
    expect((await b.post('/api/auth/login/verify', { response: key.get(options) })).body.code).toBe('not_allowed')
    expect(await revokePasskeys(s.owner, id)).toBe(0)
    await expect(revokePasskeys(s.owner, 'Nobody Here')).rejects.toThrow('Nobody has that name')
    expect((await record(s.owner)).filter((l) => l.kind === 'auth.revoked')).toHaveLength(2)
  })
})

describe('an action always ends', () => {
  test('it can\'t be written down after the node was asked: unsure, and settled while the app runs', async () => {
    const helper = await s.signedIn('helper')
    const { body } = await preview(helper, stop())
    node.answers[`POST /runs/${RUN}/stop`] = async (_: any, res: any, json: any) => {
      await s.owner.query('REVOKE INSERT ON record FROM control_app')
      res.json({ ok: true, action_id: json.action_id, result: {} })
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = await confirm(helper, body.id)
    await s.owner.query('GRANT INSERT ON record TO control_app')
    log.mockRestore()
    expect(answer).toMatchObject({ status: 200, body: { id: body.id, state: 'unsure' } })

    const state = async () => (await s.owner.query('SELECT state FROM actions WHERE id = $1', [body.id])).rows[0].state
    await settleActions(s.db)
    expect(await state()).toBe('running') // It could still be under way
    await s.owner.query(`UPDATE actions SET confirmed_at = now() - interval '3 minutes' WHERE id = $1`, [body.id])
    const end = keepSettling(s.db, 20)
    await vi.waitFor(async () => expect(await state()).toBe('unsure'), 5000)
    end()
    expect((await record(s.owner)).filter((l) => l.action_id === body.id).map((l) => [l.kind, l.outcome])).toEqual([['action.confirmed', 'started'], ['action.finished', 'unsure']])
  })
})

describe('one passkey use opens one thing, once', () => {
  test('a look at text: for that run, once, and not with the cookie alone', async () => {
    const { b, key } = await withPasskey('Owner Text')
    const other = 'b'.repeat(32)
    for (const id of [RUN, other]) node.answers[`POST /runs/${id}/text`] = { id, message: 'private words', answer: null, reason: null, approval: null, steps: [] }
    expect(await text(b)).toMatchObject({ status: 403, body: { code: 'passkey_needed' } }) // Signing in a moment ago doesn't count
    expect(node.seen).toHaveLength(0)
    expect((await again(b, key, { text: { node_id: 'shop-main', run_id: RUN } })).status).toBe(200)
    expect((await text(b, other)).body.code).toBe('passkey_needed')
    expect((await text(b)).body.message).toBe('private words')
    expect((await text(b)).body.code).toBe('passkey_needed')
  })
  test('an action: not another one, not for another session, not after 5 minutes', async () => {
    const { b, key } = await withPasskey('Owner Actions')
    const [one, two] = [(await preview(b, limit(20))).body, (await preview(b, limit(30))).body]
    expect(one.passkey).toBe(true)
    expect((await confirm(b, one.id)).body.code).toBe('passkey_needed')
    expect((await again(b, key, { action: one.id })).status).toBe(200)
    expect((await confirm(b, two.id)).body.code).toBe('passkey_needed')
    const second = s.stranger()
    await login(second, key)
    expect((await confirm(second, one.id)).body.code).toBe('passkey_needed')
    expect((await confirm(b, one.id)).body.state).toBe('done')

    await again(b, key, { action: two.id })
    await s.owner.query(`UPDATE passkey_uses SET at = now() - interval '6 minutes'`)
    expect((await confirm(b, two.id)).body.code).toBe('passkey_needed')
    expect(node.changes()).toHaveLength(1)
  })
  test('says what it is for, or isn\'t asked', async () => {
    const b = await s.signedIn('owner')
    for (const body of [{}, { for: {} }, { for: { action: 'x' } }, { for: { text: { node_id: 'a\u0000', run_id: RUN } } }]) expect((await b.post('/api/auth/again/options', body)).status).toBe(422)
  })
})

describe('settings outside development', () => {
  const wrong = (env: Record<string, string>) => { try { onlineConfig(env); return 'fine' } catch (error) { return (error as Error).message } }
  test('right ones are fine, and development needs none of it', () => {
    expect(wrong({})).toBe('fine')
    expect(wrong({ CONTROL_OWNER_DATABASE_URL: '' })).toBe('fine')
    expect(testConfig({ CONTROL_OWNER_DATABASE_URL: 'postgresql://postgres@127.0.0.1/control' })).toMatchObject({ dev: true, trustedProxies: 0 })
  })
  test('the app doesn\'t start with the owner\'s address, and doesn\'t show it', () => {
    const message = wrong({ CONTROL_OWNER_DATABASE_URL: 'postgresql://postgres:hunter2@db.example.com/control?sslmode=verify-full' })
    expect(message).toMatch(/CONTROL_OWNER_DATABASE_URL: must not be set/)
    expect(message).not.toContain('hunter2')
  })
  test('the number of proxies has to be said', () => {
    for (const n of ['', '0', '6']) expect(wrong({ CONTROL_TRUSTED_PROXIES: n }), n).toContain('CONTROL_TRUSTED_PROXIES')
    const { CONTROL_TRUSTED_PROXIES: _, ...env } = { CONTROL_TRUSTED_PROXIES: '1' }
    expect(() => testConfig({ CONTROL_DEV: '0', CONTROL_ORIGIN: 'https://a.example.com', CONTROL_DATABASE_URL: 'postgresql://a@b/c?sslmode=verify-full', ...env })).toThrow('CONTROL_TRUSTED_PROXIES')
  })
  test('the database has to prove who it is', () => {
    const at = 'postgresql://control_app:hunter2@db.example.com/control'
    for (const query of ['', '?sslmode=disable', '?sslmode=require', '?sslmode=no-verify', '?ssl=true', '?sslmode=verify-full&sslmode=no-verify', '?sslmode=verify-full&uselibpqcompat=true']) {
      expect(wrong({ CONTROL_DATABASE_URL: at + query }), query).toBe('Settings are wrong. CONTROL_DATABASE_URL: must be an address with sslmode=verify-full')
    }
    expect(wrong({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toContain('NODE_TLS_REJECT_UNAUTHORIZED')
    vi.stubEnv('CONTROL_DEV', '0')
    vi.stubEnv('CONTROL_OWNER_DATABASE_URL', at)
    expect(() => ownerUrl()).toThrow('sslmode=verify-full')
    vi.stubEnv('CONTROL_OWNER_DATABASE_URL', `${at}?sslmode=verify-full`)
    expect(ownerUrl()).toContain('verify-full')
    vi.unstubAllEnvs()
  })
})

describe('the app\'s database user', () => {
  const PERSON = `INSERT INTO people (id, name, role, may_read_text, may_decide) VALUES ('evil', 'Evil', 'owner', true, true)`
  const use = (token: string, key = 'k') => s.db.query(`SELECT * FROM use_link($1, 'evil', 'Evil', $2, '\\x00', 0, '{}')`, [token, key])
  test('can\'t make a person or a passkey, bring one back, or open a link again', async () => {
    const { id } = await withPasskey('Owner Kept')
    for (const sql of [
      PERSON, `INSERT INTO passkeys (id, person_id, public_key, counter) VALUES ('evil', '${id}', '', 0)`, 'UPDATE passkeys SET revoked_at = NULL', 'DELETE FROM passkeys',
      'UPDATE links SET used_at = NULL', `INSERT INTO links VALUES ('x', NULL, now() + interval '1 day')`,
    ]) await expect(s.db.query(sql), sql).rejects.toThrow('permission denied')
  })
  test('gets one only with the token of a link that is unused and hasn\'t ended', async () => {
    const { id } = await withPasskey('Owner Link')
    const token = await makeLink(s.owner, id)
    const { rows: [{ token_hash }] } = await s.db.query('SELECT token_hash FROM links WHERE used_at IS NULL AND person_id = $1', [id])
    expect((await use(token_hash)).rows).toEqual([]) // It can read this, and it's no use
    expect((await use('nothing')).rows).toEqual([])
    // A table of the same name that the caller made doesn't get in between
    await expect(s.db.query('CREATE TEMP TABLE x ()')).rejects.toThrow('permission denied')
    await s.owner.query(`GRANT TEMPORARY ON DATABASE ${new URL(s.ownerUrl).pathname.slice(1)} TO control_app`) // Even then
    const client = await s.db.connect()
    await client.query(`CREATE TEMP TABLE links AS SELECT encode(sha256('mine'), 'hex') AS token_hash, '${id}' AS person_id, now() + interval '1 day' AS expires_at, NULL::timestamptz AS used_at`)
    await client.query('GRANT ALL ON pg_temp.links TO PUBLIC')
    expect((await client.query(`SELECT * FROM use_link('mine', 'evil', 'Evil', 'k', '', 0, '{}')`)).rows).toEqual([])
    client.release(true)
    expect((await use(token, 'link-key')).rows).toEqual([{ id, name: 'Owner Link', recovered: true }])
    expect((await use(token, 'link-key-2')).rows).toEqual([])
    const late = await makeLink(s.owner, id)
    await s.owner.query('UPDATE links SET expires_at = now() WHERE person_id = $1', [id])
    expect((await use(late)).rows).toEqual([])
    // A setup link that was left over, once somebody has an account
    await s.owner.query(`INSERT INTO links (token_hash, person_id, expires_at) VALUES (encode(sha256('left over'), 'hex'), NULL, now() + interval '1 hour')`)
    expect((await use('left over')).rows).toEqual([])
    expect((await s.owner.query(`SELECT 1 FROM people WHERE id = 'evil'`)).rowCount).toBe(0)
  })
  test('the app doesn\'t start with a user that may do more', async () => {
    await (await openDatabase({ ...s.config, databaseUrl: s.appUrl })).end()
    await s.owner.query('GRANT INSERT ON people TO control_app')
    await expect(openDatabase({ ...s.config, databaseUrl: s.appUrl })).rejects.toThrow('can make people')
    await s.owner.query('REVOKE INSERT ON people FROM control_app')
  })
})

describe('sign-in can\'t be blocked by a stranger', () => {
  test('who counts as one', () => {
    for (const [address, one] of [
      ['203.0.113.7', '203.0.113.7'], ['::ffff:203.0.113.7', '203.0.113.7'], ['::1', '0:0:0:0::/64'], ['2600:1f00::5', '2600:1f00:0:0::/64'], ['2600:1f00:0:0:9:8:7:6', '2600:1f00:0:0::/64'],
      ['2600:1F00:0:1::', '2600:1f00:0:1::/64'], ['fe80::1%en0', 'fe80:0:0:0::/64'], ['', ''],
    ]) expect(network(address!), address).toBe(one)
  })
  test('each address has its own tries, and a whole IPv6 /64 shares them', async () => {
    const config = onlineConfig()
    const b = new Browser(await listen(createApp({ config, db: s.db, signInsPerMinute: 5 })))
    const from = async (ip: string) => (await b.post('/api/auth/login/options', {}, { origin: config.origin, 'x-forwarded-for': ip })).status
    const codes = []
    for (let i = 0; i < 7; i++) codes.push(await from(`2600:1f00::${i}`))
    expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429])
    expect(await from('2600:1f00:0:1::1')).toBe(200)
    expect(await from('198.51.100.4')).toBe(200)
  })
})

describe('a hostile node', () => {
  test('can\'t send control characters, half characters or odd dates', () => {
    const ok = (more: Record<string, unknown>) => Status.safeParse(status(more)).success
    expect(ok({ model: 'Größe 😀' })).toBe(true)
    const detail = (words: string) => ok({ services: [{ name: 'a', kind: 'b', health: 'healthy', detail: words }] })
    for (const lines of ['a\nb', 'a\r\n\tb']) {
      expect(detail(lines), JSON.stringify(lines)).toBe(true) // Longer words may have line breaks
      for (const more of [{ model: lines }, { commit: lines }, { can: [lines] }]) expect(ok(more), JSON.stringify(more)).toBe(false) // Names may not
    }
    for (const bad of ['a\u0000b', 'a\ud800b', 'a\u001bb', 'a\u0085b', 'a\u000bb', 'a\nb\u0000']) {
      expect(ok({ model: bad }), JSON.stringify(bad)).toBe(false)
      expect(ok({ commit: bad })).toBe(false)
      expect(ok({ can: [bad] })).toBe(false)
      expect(detail(bad)).toBe(false)
      expect(Changes.safeParse({ changes: [{ id: 'a', at: '2026-01-01T00:00:00Z', kind: 'tool', by: 'a', via: 'client', what: bad, before: null, after: null, reason: null }], next: null }).success).toBe(false)
      expect(NodeEvents.safeParse({ events: [{ id: RUN, at: '2026-01-01T00:00:00Z', type: 'started', data: { version: bad } }] }).success).toBe(false)
    }
    for (const [time, fine] of [['2000-01-01T00:00:00Z', true], ['2100-12-31T23:59:59Z', true], ['1999-12-31T23:59:59Z', false], ['0000-01-01T00:00:00Z', false], ['2101-01-01T00:00:00Z', false]] as const) {
      expect(ok({ started_at: time }), time).toBe(fine)
    }
  })
  test('a reason with line breaks is kept as it was written', async () => {
    const reason = 'Closed for the holidays.\r\n\tBack on Monday'
    node.answers['GET /status'] = status({ pauses: [{ agent: null, since: new Date().toISOString(), by: 'Jo', via: 'client', reason }] })
    const { body } = await (await s.signedIn('viewer')).post('/api/nodes/shop-main/refresh')
    expect(body).toMatchObject({ state: 'attention', status: { pauses: [{ reason }] } })
  })
  test('can\'t keep looking healthy with an answer that can\'t be kept', async () => {
    const viewer = await s.signedIn('viewer')
    const refresh = () => viewer.post('/api/nodes/shop-main/refresh')
    const off = (since: string) => (_: any, res: any) => res.status(403).json({ error: 'x', code: 'switched_off', since })
    for (const bad of [status({ model: 'a\u0000b' }), status({ can: ['a\ud800b'] }), off('0000-01-01T00:00:00Z'), off('2026-01-01T00:00:00+23:59')]) {
      node.answers['GET /status'] = status()
      expect((await refresh()).body.state).toBe('healthy')
      node.answers['GET /status'] = bad
      expect(await refresh()).toMatchObject({ status: 200, body: { state: 'unreachable', why: 'The node\'s last answer made no sense' } })
    }
    // The same when something else was asked
    node.answers['GET /agents'] = off('2026-01-01T00:00:00+23:59')
    expect(await viewer.get('/api/nodes/shop-main/agents')).toMatchObject({ status: 502, body: { code: 'bad_answer' } })
  })
})

test('what an open page asks by itself doesn\'t keep the session open', async () => {
  const b = await s.signedIn('viewer')
  const idle = () => s.owner.query(`UPDATE sessions SET last_used_at = now() - interval '29 minutes' WHERE token_hash = $1`, [b.hash])
  const age = async () => (await s.owner.query('SELECT extract(epoch FROM now() - last_used_at)::int AS age FROM sessions WHERE token_hash = $1', [b.hash])).rows[0].age
  await idle()
  expect((await b.send('GET', '/api/nodes', undefined, { 'x-control-auto': '1' })).status).toBe(200)
  expect(await age()).toBeGreaterThan(1700)
  await b.get('/api/nodes')
  expect(await age()).toBeLessThan(60)
  await s.owner.query(`UPDATE sessions SET last_used_at = now() - interval '31 minutes' WHERE token_hash = $1`, [b.hash])
  expect((await b.send('GET', '/api/nodes', undefined, { 'x-control-auto': '1' })).status).toBe(401)
})

describe('refusals of signed-in people are on record', () => {
  const lines = async (id: string) => (await record(s.owner)).filter((l) => l.person_id === id).map((l) => [l.kind, l.node_id, l.outcome, l.what])
  test('not allowed, and a passkey that failed', async () => {
    const helper = await s.signedIn('helper'), viewer = await s.signedIn('viewer')
    await preview(helper, limit(50))
    await text(viewer)
    const bad = await again(viewer, new Passkey(), { action: 'a'.repeat(32) })
    expect(bad.body.code).toBe('not_allowed')
    expect(await lines(helper.id)).toEqual([['action.refused', 'shop-main', 'refused', 'Not allowed for this person: limit.set']])
    expect(await lines(viewer.id)).toEqual([
      ['access.refused', null, 'refused', 'Not allowed for this person: POST /api/nodes/:node/runs/:run/text'], ['auth.again', null, 'refused', 'A passkey was refused'],
    ])
  })
  test('at most five a minute for each person, and the last one says so', async () => {
    const [one, two] = [await s.signedIn('viewer'), await s.signedIn('viewer')]
    for (let i = 0; i < 12; i++) expect((await text(one)).status).toBe(403)
    await text(two)
    const kept = await lines(one.id)
    expect(kept).toHaveLength(5)
    expect(kept.at(-1)![3]).toMatch(/More refusals in this minute aren't written down$/)
    expect(await lines(two.id)).toHaveLength(1)
    expect((await checkRecord(s.db)).ok).toBe(true)
  })
})

describe('the brake', () => {
  const pause = (type: string, agent: string | null) => ({ type, node_id: 'shop-main', agent })
  const passkeyNeeded = async (who: Browser, id: string) => (await confirm(who, id)).body.code === 'passkey_needed'

  test('what touches a whole node always needs the passkey', async () => {
    const owner = await s.signedIn('owner'), helper = await s.signedIn('helper')
    const why = 'This touches the whole node, so it needs your passkey'
    const look = async (who: Who, action: object) => {
      const { body } = await preview(who, action)
      expect(await passkeyNeeded(who, body.id)).toBe(body.passkey)
      return body.passkey_why
    }
    expect(await look(helper, pause('agent.pause', null))).toBe(why)
    expect(await look(owner, limit(5))).toBe(why)
    expect(await look(owner, limit(12))).toBe(why)
    node.answers['GET /runs'] = { runs: [], next: null }
    expect(await look(helper, pause('agent.pause', 'support'))).toBeNull()
    node.answers['GET /status'] = status({ pauses: [null, 'support'].map((agent) => ({ agent, since: new Date().toISOString(), by: 'x', via: 'control', reason: null })) })
    expect(await look(owner, pause('agent.resume', null))).toBe(why)
    expect(await look(owner, pause('agent.resume', 'support'))).toMatch(/passkey$/)
  })

  test('five changes in ten minutes are free, then each needs the passkey', async () => {
    const helper = await s.signedIn('helper')
    const early = (await preview(helper, stop())).body
    expect(early).toMatchObject({ passkey: false, passkey_why: null })
    const ids = []
    for (let i = 0; i < 8; i++) ids.push((await preview(helper, stop())).body.id)
    const answers = await Promise.all(ids.map((id) => confirm(helper, id))) // All at once doesn't get past it
    expect(answers.filter((a) => a.body.state === 'done')).toHaveLength(5)
    expect(answers.filter((a) => a.body.code === 'passkey_needed')).toHaveLength(3)

    const why = 'You made 5 changes in the last 10 minutes, so each further one needs your passkey'
    expect((await confirm(helper, early.id)).body).toEqual({ code: 'passkey_needed', error: `${why}.` }) // Also if the preview didn't say so
    const { body } = await preview(helper, stop())
    expect(body).toMatchObject({ passkey: true, passkey_why: why })
    await passkeyUsed(s.owner, helper.hash, { action: body.id })
    expect((await confirm(helper, body.id)).body.state).toBe('done')
    expect((await preview(helper, stop())).body.passkey_why).toMatch(/^You made 6 changes/)
    // Somebody else, and the same person later
    expect((await preview(await s.signedIn('helper'), stop())).body.passkey).toBe(false)
    await s.owner.query(`UPDATE actions SET confirmed_at = confirmed_at - interval '11 minutes' WHERE person_id = $1`, [helper.id])
    expect((await preview(helper, stop())).body.passkey).toBe(false)
  })

  test('the same kind of change at three nodes: from then on too', async () => {
    const helper = await s.signedIn('helper')
    for (const id of NODES.slice(0, 3)) expect((await both(helper, stop(id))).body.state).toBe('done')
    const { body } = await preview(helper, stop('shop-four'))
    expect(body.passkey_why).toBe('You made this kind of change at 3 nodes in the last 10 minutes, so each further one needs your passkey')
    expect(await passkeyNeeded(helper, body.id)).toBe(true)
    // Another kind is still free
    expect((await preview(helper, { type: 'tool.set', node_id: 'shop-four', agent: 'support', tool: 'mail', mode: 'off' })).body.passkey).toBe(false)
  })
})

test('a decision for the client only if the node says that the client allows it', async () => {
  const owner = await s.signedIn('owner', { may_decide: true })
  node.answers[`GET /runs/${RUN}`] = run({ status: 'waiting_for_approval', approval: { id: 'ap1', tool: 'refund', title: 'Refund', arguments_chars: 9, evidence: [] } })
  const code = async (connection: Record<string, unknown>) => {
    node.answers['GET /status'] = status({ connection: { mode: 'full', text: true, since: null, by: null, ...connection } })
    const answers = await Promise.all([true, false].map((approve) => preview(owner, { type: 'run.decide', node_id: 'shop-main', run_id: RUN, approval_id: 'ap1', approve })))
    return answers.map((a) => a.body.code ?? 'fine')
  }
  expect(await code({})).toEqual(['decisions_off', 'decisions_off'])
  expect(await code({ decisions: false })).toEqual(['decisions_off', 'decisions_off'])
  expect(await code({ decisions: true })).toEqual(['fine', 'fine'])
})
