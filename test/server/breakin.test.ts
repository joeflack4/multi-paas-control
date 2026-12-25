/** What the break-in test found (issue 32), so that it stays fixed. */
import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { connect as plainConnection, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { KEPT, PAGE } from '../../src/server/caps.ts'
import { readConfig, readIntakeConfig, readPart } from '../../src/server/config.ts'
import { createIntakeApp } from '../../src/server/intake-app.ts'
import { connect } from '../../src/server/db.ts'
import { createDatabase, migrate } from '../../src/server/migrate.ts'
import { cleanIntake } from '../../src/server/requests.ts'
import { webServer } from '../../src/server/web.ts'
import { withoutReordering } from '../../src/shared/checks.ts'
import { publicText, signPass } from '../../src/shared/pass.ts'
import { madeUpCustomer, newSiteKey, sitePublicKey, siteSender } from '../../src/standin/site.ts'
import { closeAll, database, fakeNode, limits, listen, passkeyUsed, refuse, RUN, run, server, status } from './helpers.ts'

type Server = Awaited<ReturnType<typeof server>>
const hex = () => randomBytes(16).toString('hex')
const who = { company: 'Pine Dental', name: 'Robin Hale', email: 'robin@pinedental.example' }
const event = (type: string, data: object = {}, at = new Date().toISOString()) => ({ id: hex(), at, type, data })
const PATH = '/intake/v1/node-events'

async function withSite(s: Pick<Server, 'owner' | 'url'>) {
  const key = newSiteKey()
  const { kid, public_key } = sitePublicKey(key)
  await s.owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', [kid, public_key])
  return siteSender(s.url, key)
}
function sender(url: string, by: { key: KeyObject; kid: string; iss: string }) {
  return async (events: unknown[]) => {
    const body = JSON.stringify({ events })
    const token = signPass({ ...by, aud: 'multipaas-control', use: 'event', method: 'POST', path: PATH, body })
    const response = await fetch(url + PATH, { method: 'POST', body, headers: { authorization: `Bearer ${token}` } })
    return { status: response.status, body: await response.json() as any }
  }
}
async function eventKey(s: Pick<Server, 'owner' | 'url'>, iss = 'shop-main', kid = 'ev') {
  const { privateKey: key } = generateKeyPairSync('ed25519')
  await s.owner.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3)', [iss, kid, publicText(key)])
  return sender(s.url, { key, kid, iss })
}
const cap = (s: Pick<Server, 'owner'>, name: keyof typeof KEPT, value: number) => s.owner.query('UPDATE caps SET value = $2 WHERE name = $1', [name, value])

let s: Server, node: Awaited<ReturnType<typeof fakeNode>>
beforeEach(async () => { s = await server({ client: { timeoutMs: 400 } }); node = await fakeNode(s.owner, s.config.encryptionKey) })
afterEach(closeAll)

/** Names that every object has. */
const INHERITED = ['__proto__', 'constructor', 'toString']

describe('1 and 7: words from outside that every object has', () => {
  test('an event with such a word is refused, and one that was kept before is shown as nothing special', async () => {
    const send = await eventKey(s), viewer = await s.signedIn('viewer')
    for (const word of INHERITED) {
      expect(await send([event('connection_changed', { mode: word })]), word).toMatchObject({ status: 422, body: { code: 'invalid', fields: ['events.0.data'] } })
      expect((await send([event('limit_near', { limit: word, used: 1, value: 2 })])).status, word).toBe(422)
    }
    expect((await send([event('connection_changed')])).status).toBe(422)
    expect((await send([event('run_failed', { reason_code: 'constructor' })])).status).toBe(200) // An unknown reason is "other"
    expect((await viewer.get('/api/nodes')).body.nodes[0].hint.what).toBe('A run of an agent failed: other')

    await s.owner.query('ALTER TABLE node_events DROP CONSTRAINT node_events_check')
    for (const [type, field, words] of [['connection_changed', 'mode', 'The connection was changed'], ['limit_near', 'limit', 'Near the limit: a limit (? of ?)']] as const) for (const word of INHERITED) {
      await s.owner.query('INSERT INTO node_events (node_id, id, type, data, at) VALUES ($1, $2, $3, $4, now())', ['shop-main', hex(), type, `{"${field}": "${word}"}`])
      expect((await viewer.get('/api/nodes')).body.nodes[0].hint.what, word).toBe(words)
    }
  })
  test('a check of the node with such a name', async () => {
    const viewer = await s.signedIn('viewer')
    for (const name of INHERITED) {
      node.answers['GET /check'] = { checks: [{ name, ok: false, detail: 'x', ms: 1 }] }
      const { status, body } = await viewer.post('/api/nodes/shop-main/faults')
      expect(status, name).toBe(200)
      expect(body.findings[0]).toMatchObject({ title: `The node’s check “${name}” failed`, severity: 'critical' })
    }
  })
})

describe('2: dates', () => {
  test('odd ones are refused, everywhere in the site\'s contract', async () => {
    const site = await withSite(s), c = madeUpCustomer(who)
    await site.request(c.newCustomer())
    for (const at of ['0000-01-01T00:00:00Z', '1999-12-31T23:59:59Z', '2101-01-01T00:00:00Z', '9999-12-31T23:59:59-14:00', '2026-12-24T10:00:00+23:59', '2026-12-24T10:00:00-14:01']) {
      expect(await site.request(c.newNode({ created_at: at })), at).toMatchObject({ status: 422, body: { fields: ['created_at'] } })
      expect((await site.payment(c.payment('paid', { at }))).status, at).toBe(422)
      expect((await site.payment({ ...c.payment('paid'), payment: { ...c.payment('paid').payment, ends_at: at } })).status, at).toBe(422)
      expect((await site.delete({ ...c.delete(), at })).status, at).toBe(422)
    }
    expect((await site.request(c.newNode({ created_at: '2026-12-24T10:00:00+14:00' }))).status).toBe(201)
  })
  test('a row that makes no sense is skipped and counted, and the rest is shown', async () => {
    const site = await withSite(s), owner = await s.signedIn('owner')
    const good = madeUpCustomer({ ...who, company: 'Good' }).newNode(), bad = madeUpCustomer(who).newNode()
    for (const r of [good, bad]) expect((await site.request(r)).status).toBe(201)
    await s.owner.query(`UPDATE site_requests SET contents = contents || '{"created_at": "0000-01-01T00:00:00Z"}' WHERE request_id = $1`, [bad.request_id])
    const list = await owner.get('/api/requests')
    expect(list).toMatchObject({ status: 200, body: { skipped: 1, next: null } })
    expect(list.body.requests.map((r: any) => r.company)).toEqual(['Good'])
    expect(await owner.get('/api/home')).toMatchObject({ status: 200, body: { requests_skipped: 1, requests: [{ company: 'Good' }] } })
    expect(await owner.get(`/api/requests/${bad.request_id}`)).toMatchObject({ status: 500, body: { error: 'What is kept of this request makes no sense, so it can\'t be shown.' } })
    // The same for a node
    await s.owner.query(`UPDATE nodes SET base_url = 'nonsense'`)
    expect((await owner.get('/api/nodes')).body.nodes).toMatchObject([{ id: 'shop-main', state: 'unknown', why: 'What Control keeps about this node can\'t be shown' }])
  })
})

describe('3 and 4: nobody can fill it up', () => {
  test('payments: lists read one for each customer, the history comes in pages, and there is an end', async () => {
    const site = await withSite(s), owner = await s.signedIn('owner')
    const c = madeUpCustomer(who), request = c.newNode({ payment: null }), first = c.payment('trial', { at: new Date(Date.now() - 3600_000).toISOString() })
    await site.request(request)
    await site.payment(first)
    await s.owner.query(`INSERT INTO site_payments (event_id, customer_id, contents, contents_sha256, at) SELECT md5(i::text), customer_id, contents, contents_sha256, at - make_interval(secs => i)
      FROM site_payments, generate_series(1, $1) i`, [KEPT.payments_of_a_customer - 2])
    expect((await site.payment(c.payment('paid'))).status).toBe(201)
    expect(await site.payment(c.payment('failed'))).toMatchObject({ status: 429, body: { code: 'too_many' } })
    expect((await site.payment(first)).status).toBe(200) // A repeat adds nothing, so it's fine
    expect((await owner.get('/api/home')).body.requests[0].payment.status).toBe('paid')

    const { body } = await owner.get(`/api/requests/${request.request_id}`)
    expect([body.payments.length, body.payments_next]).toEqual([PAGE.payments, PAGE.payments])
    const more = (await owner.get(`/api/requests/${request.request_id}/payments?skip=${KEPT.payments_of_a_customer - 5}`)).body
    expect([more.payments.length, more.next]).toEqual([5, null])
    await owner.post(`/api/requests/${request.request_id}/client`, { client_id: 'shop', name: null })
    expect((await owner.get('/api/clients/shop/payments')).body).toMatchObject({ next: PAGE.payments, payments: { length: PAGE.payments } })
    expect((await owner.get(`/api/requests/${hex()}/payments`)).status).toBe(404)
  })

  test('each key has so many a day, and what is above it changes nothing', async () => {
    const site = await withSite(s), send = await eventKey(s)
    const c = madeUpCustomer(who), other = madeUpCustomer(who)
    for (const [name, value] of [['requests_a_day', 2], ['payments_a_day', 1], ['deletes_a_day', 1], ['events_a_day', 3]] as const) await cap(s, name, value)
    expect([(await site.request(c.newCustomer())).status, (await site.request(c.newNode())).status, (await site.request(other.newNode())).status]).toEqual([201, 201, 429])
    expect([(await site.payment(c.payment('paid'))).status, (await site.payment(c.payment('paid'))).status]).toEqual([201, 429])
    expect([(await site.delete(other.delete())).status, (await site.delete(c.delete())).status]).toEqual([200, 429])
    expect([(await send([event('started'), event('started')])).status, (await send([event('started'), event('started')])).status, (await send([event('started')])).status]).toEqual([200, 429, 200])
    const kept = async (table: string) => (await s.owner.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n
    expect([await kept('site_requests'), await kept('site_payments'), await kept('site_deletes'), await kept('node_events')]).toEqual([2, 1, 1, 3])
    expect((await (await withSite(s)).request(other.newNode())).status).toBe(201) // Another key has its own
    await s.owner.query(`UPDATE intake_days SET day = day - 1`)
    expect((await site.payment(c.payment('paid'))).status).toBe(201)
  })
  test('one customer has so many requests', async () => {
    const site = await withSite(s), c = madeUpCustomer(who)
    await cap(s, 'requests_of_a_customer', 2)
    expect([(await site.request(c.newCustomer())).status, (await site.request(c.newNode())).status, (await site.request(c.newNode())).status]).toEqual([201, 201, 429])
  })

  test('events: so many for each node and so many days, and "switched off" is not forgotten with them', async () => {
    const send = await eventKey(s), viewer = await s.signedIn('viewer')
    await cap(s, 'events_of_a_node', 5)
    for (let i = 0; i < 3; i++) await send(Array.from({ length: 3 }, (_, j) => event('started', { version: `${i}${j}` })))
    expect((await viewer.get('/api/nodes/shop-main/events')).body.events.map((e: any) => e.data.version)).toEqual(['22', '21', '20', '12', '11'])
    await send([event('connection_changed', { mode: 'off' })])
    await s.owner.query(`UPDATE node_events SET received_at = now() - interval '91 days'`)
    await cleanIntake(s.db)
    expect((await s.owner.query('SELECT 1 FROM node_events')).rowCount).toBe(0)
    expect((await send([event('started')])).status).toBe(403)
  })

  test('many new requests: a page at a time, and every one can be reached', async () => {
    const site = await withSite(s), owner = await s.signedIn('owner')
    const real = madeUpCustomer({ ...who, company: 'The real one' }).newNode()
    await site.request(real)
    await s.owner.query(`INSERT INTO site_requests (request_id, customer_id, kind, contents, contents_sha256, received_at) SELECT md5(i::text), 'x' || i, kind, contents || '{"company": "junk"}', '', now() + interval '1 second'
      FROM site_requests, generate_series(1, $1) i`, [PAGE.requests * 2])
    expect((await owner.get('/api/home')).body).toMatchObject({ requests_more: true, requests: { length: PAGE.home } })
    const seen: string[] = []
    let before = ''
    for (let i = 0; i < 5; i++) {
      const { requests, next } = (await owner.get(`/api/requests?state=received${before && `&before=${before}`}`)).body
      seen.push(...requests.map((r: any) => r.request_id))
      if (!(before = next)) break
    }
    expect(seen).toHaveLength(PAGE.requests * 2 + 1)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.at(-1)).toBe(real.request_id)
  })

  test('the numbers in the database are the ones in caps.ts', async () => {
    const { rows } = await s.owner.query('SELECT name, value FROM caps')
    expect(Object.fromEntries(rows.map((r) => [r.name, r.value]))).toEqual(KEPT)
  })
})

describe('5: strangers can\'t hold it, and the intake is a part of its own', () => {
  /** What is needed to start it: no app, no session, no key that opens a node. */
  async function intakeAlone(wait?: Parameters<typeof webServer>[1], more = {}) {
    const d = await database()
    const app = webServer(createIntakeApp({ dev: true, trustedProxies: 0 }, { db: d.intakeDb, ...more }), wait).listen(0, '127.0.0.1')
    await new Promise((done) => app.once('listening', done))
    const port = (app.address() as AddressInfo).port
    return { ...d, port, url: `http://127.0.0.1:${port}`, end: () => { app.closeAllConnections(); app.close() } }
  }
  /** Sends this and nothing more. What came back until it was closed, or null if it's still open. */
  const slow = (port: number, words: string, ms: number) => new Promise<string | null>((done) => {
    let got = ''
    const socket = plainConnection(port, '127.0.0.1', () => socket.write(words))
    const timer = setTimeout(() => { socket.destroy(); done(null) }, ms)
    socket.on('data', (data) => { got += data })
    socket.on('error', () => {})
    socket.on('close', () => { clearTimeout(timer); done(got) })
  })

  test('a missing, broken or unknown pass is refused before the body is there', async () => {
    const i = await intakeAlone()
    const { privateKey: key } = generateKeyPairSync('ed25519')
    const right = signPass({ key, kid: 'nobody', iss: 'shop-main', aud: 'multipaas-control', use: 'event', method: 'POST', path: PATH, body: 'x' })
    for (const pass of ['', 'Authorization: Bearer x\r\n', 'Authorization: Bearer e30.e30.e30\r\n', `Authorization: Bearer ${right}\r\n`]) {
      const got = await slow(i.port, `POST ${PATH} HTTP/1.1\r\nHost: x\r\n${pass}Content-Length: 1000\r\n\r\n`, 2000)
      expect(got, pass).toContain(' 401 ')
      expect(got).toContain('Connection: close')
    }
    i.end()
  })
  test('slow headers, and too many at once from one address', async () => {
    const i = await intakeAlone({ headersMs: 300, requestMs: 600, lookEveryMs: 100 }, { openPerAddress: 2 })
    expect(await slow(i.port, `POST ${PATH} HTTP/1.1\r\nHost: x\r\nX-Slow`, 3000)).toContain(' 408 ')
    // Two that wait for the database, and a third one
    await i.owner.query(`INSERT INTO clients (id, name) VALUES ('c', 'c'); INSERT INTO nodes (id, client_id, label, environment, base_url, database) VALUES ('n', 'c', 'l', 'test', 'https://x.example', 'd')`)
    const send = await eventKey(i, 'n')
    const holder = await i.owner.connect()
    await holder.query('BEGIN; LOCK TABLE intake_passes IN ACCESS EXCLUSIVE MODE')
    const held = [send([event('started')]), send([event('started')])]
    await vi.waitFor(async () => expect((await i.owner.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount).toBe(2), 3000)
    expect(await send([event('started')])).toMatchObject({ status: 429, body: { code: 'too_many' } })
    await holder.query('COMMIT')
    holder.release()
    expect((await Promise.all(held)).map((a) => a.status)).toEqual([200, 200])
    expect((await send([event('started')])).status).toBe(200)
    i.end()
  })
  test('it has its two addresses and nothing of the app', async () => {
    const i = await intakeAlone()
    const site = await withSite(i)
    expect((await site.request(madeUpCustomer(who).newNode())).status).toBe(201)
    const health = await fetch(`${i.url}/api/health`)
    expect([health.status, await health.json(), health.headers.get('x-robots-tag'), health.headers.get('content-security-policy')?.slice(0, 18)]).toEqual([200, { ok: true }, 'noindex', 'default-src \'none\''])
    for (const path of ['/', '/api/session', '/api/nodes', '/api/home', '/robots.txt', '/index.html']) expect((await fetch(i.url + path)).status, path).toBe(404)
    i.end()
  })
  test('and doesn\'t load the app\'s code', () => {
    const seen = new Set<string>()
    const follow = (file: string) => {
      if (seen.has(file) || !existsSync(file)) return
      seen.add(file)
      for (const [, name] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)(?! type)[^'\n]*from '(\.[^']+)'/gm)) follow(join(dirname(file), name!))
    }
    follow('src/server/intake-main.ts')
    expect([...seen].map((f) => f.replace('src/', '')).sort()).toEqual([
      'server/addresses.ts', 'server/caps.ts', 'server/config.ts', 'server/db.ts', 'server/event-words.ts', 'server/intake-app.ts', 'server/intake-main.ts', 'server/intake.ts', 'server/limiter.ts', 'server/refused.ts',
      'server/web.ts', 'server/words.ts', 'shared/checks.ts', 'shared/node-protocol.ts', 'shared/pass.ts', 'shared/quote.ts', 'shared/site-contract.ts',
    ])
    expect(readFileSync('src/server/main.ts', 'utf8')).not.toMatch(/^import .*(app|migrate|requests)/m)
  })

  const online = { CONTROL_TRUSTED_PROXIES: '1' }
  const db = (user: string) => `postgresql://${user}:hunter2@db.example.com/control?sslmode=verify-full`
  const intake = { ...online, CONTROL_PART: 'intake', CONTROL_INTAKE_DATABASE_URL: db('control_intake') }
  const app = { ...online, CONTROL_PART: 'app', CONTROL_ORIGIN: 'https://control.example.com', CONTROL_DATABASE_URL: db('control_app'), CONTROL_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }
  const wrong = (work: () => unknown) => { try { work(); return 'fine' } catch (error) { return (error as Error).message } }
  test('settings of the intake: its own database, and nothing that opens the rest', () => {
    expect(readIntakeConfig({ ...intake, PORT: '8080' })).toEqual({ dev: false, host: '127.0.0.1', port: 8080, trustedProxies: 1, intakeDatabaseUrl: db('control_intake') })
    for (const name of ['CONTROL_DATABASE_URL', 'CONTROL_KEY_ENCRYPTION_KEY', 'CONTROL_OWNER_DATABASE_URL']) {
      for (const dev of [{}, { CONTROL_DEV: '1' }]) expect(wrong(() => readIntakeConfig({ ...intake, ...dev, [name]: 'hunter2' }))).toBe(`Settings are wrong. ${name}: must not be set for the intake`)
    }
    expect(wrong(() => readIntakeConfig({ ...intake, CONTROL_INTAKE_DATABASE_URL: undefined }))).toContain('CONTROL_INTAKE_DATABASE_URL')
    expect(wrong(() => readIntakeConfig({ ...intake, CONTROL_INTAKE_DATABASE_URL: 'postgresql://x@db.example.com/control' }))).toContain('sslmode=verify-full')
    expect(wrong(() => readIntakeConfig({ ...intake, CONTROL_TRUSTED_PROXIES: undefined }))).toContain('CONTROL_TRUSTED_PROXIES')
    expect(wrong(() => readIntakeConfig({ ...intake, NODE_TLS_REJECT_UNAUTHORIZED: '0' }))).toContain('NODE_TLS_REJECT_UNAUTHORIZED')
  })
  test('settings of the app, and which part it is', () => {
    expect(readConfig(app).intakeDatabaseUrl).toBeUndefined()
    expect(wrong(() => readConfig({ ...app, CONTROL_INTAKE_DATABASE_URL: db('control_intake') }))).toContain('CONTROL_INTAKE_DATABASE_URL: must not be set for the app')
    expect(wrong(() => readConfig({ ...app, CONTROL_PART: 'both' }))).toContain('CONTROL_INTAKE_DATABASE_URL: must be set')
    expect(wrong(() => readConfig({ ...app, CONTROL_PART: undefined }))).toContain('CONTROL_PART: must say which part')
    expect([readPart(intake), readPart(app), readPart({ ...app, CONTROL_PART: '' }), readPart({ CONTROL_DEV: '1' }), readPart({ ...intake, CONTROL_PART: undefined })]).toEqual(['intake', 'app', 'app', 'both', 'both'])
    expect(wrong(() => readPart({ CONTROL_PART: 'all' }))).toContain('CONTROL_PART')
  })
  test('the app without the intake has no such address', async () => {
    const { createApp } = await import('../../src/server/app.ts')
    const url = await listen(createApp({ config: s.config, db: s.db }))
    expect((await fetch(url + PATH, { method: 'POST' })).status).toBe(404)
    expect((await fetch(`${url}/api/health`)).status).toBe(200)
  })
})

describe('6: the summary for a client', () => {
  const summary = async () => (await (await s.signedIn('helper')).post('/api/nodes/shop-main/summary')).body.text as string
  test('what couldn\'t be read is said, and the node\'s own count is used', async () => {
    node.answers['GET /status'] = status({ counts: { running: 1, waiting: 0, runs_24h: 100, failed_24h: 90, oldest_waiting_at: null } })
    for (const path of ['/runs', '/changes', '/metrics']) node.answers[`GET ${path}`] = refuse(503, 'node_fault')
    const text = await summary()
    expect(text).toContain('90 requests failed out of 100. We couldn’t check the reason of any of them.')
    expect(text).toContain('We couldn’t check whether anything is unusual')
    expect(text).toContain('We couldn’t check whether anything was changed in the last 24 hours.')
    expect(text).not.toMatch(/no failures|nothing|Nothing/)
  })
  test('a switched off connection isn\'t a server that is down', async () => {
    node.answers['GET /status'] = refuse(403, 'switched_off')
    const text = await summary()
    expect(text).toContain('Our connection to the assistant’s server is switched off')
    expect(text).not.toMatch(/can’t reach|Nothing has been changed/)
  })
  test('an action whose end nobody knows is there, as such', async () => {
    const owner = await s.signedIn('owner')
    node.answers[`POST /runs/${RUN}/stop`] = (_: unknown, res: any) => res.send('nonsense')
    const { body } = await owner.post('/api/actions/preview', { action: { type: 'run.stop', node_id: 'shop-main', run_id: RUN } })
    expect((await owner.post(`/api/actions/${body.id}/confirm`, { reason: 'because of a test' })).body.state).toBe('unsure')
    node.answers['GET /changes'] = { changes: [], next: null }
    const text = await summary()
    expect(text).toContain('We tried to stop a run, and don’t know yet whether it worked.')
    expect(text).not.toMatch(/We stopped|Nothing has been changed/)
  })
})

describe('8: the two database users', () => {
  const no = async (db: Server['db'], sql: string, words = 'permission denied') => expect(db.query(sql), sql).rejects.toThrow(words)
  test('exactly what each can do. A later migration that adds something has to change this on purpose', async () => {
    const may = async (user: string) => (await s.owner.query(`
      SELECT c.relname || ' ' || p.r || CASE WHEN has_table_privilege($1, c.oid, p.r) THEN '' ELSE ' (' || (SELECT string_agg(a.attname, ', ' ORDER BY a.attnum) FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege($1, c.oid, a.attnum, p.r)) || ')' END AS may
      FROM pg_class c, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p(r) WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v') AND has_any_column_privilege($1, c.oid, p.r)
      UNION ALL SELECT c.relname || ' ' || p.r FROM pg_class c, unnest(ARRAY['DELETE', 'TRUNCATE', 'TRIGGER']) p(r) WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v') AND has_table_privilege($1, c.oid, p.r)
      UNION ALL SELECT p.proname || '()' FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege($1, p.oid, 'EXECUTE')
      UNION ALL SELECT 'schema CREATE' WHERE has_schema_privilege($1, 'public', 'CREATE') UNION ALL SELECT 'database ' || r FROM unnest(ARRAY['CREATE', 'TEMPORARY']) r WHERE has_database_privilege($1, current_database(), r)`, [user])).rows.map((r) => r.may).sort()
    expect(await may('control_intake')).toEqual(['intake_delete()', 'intake_events()', 'intake_node_key()', 'intake_pass()', 'intake_payment()', 'intake_request()', 'intake_site_key()', 'intake_state()'])
    expect(await may('control_app')).toEqual([
      'actions INSERT', 'actions SELECT', 'actions UPDATE (state, reason, confirmed_at, finished_at)', 'alerts SELECT', 'alerts UPDATE (seen_at, seen_by)', 'alerts_check_client()', 'alerts_check_node()', 'calls INSERT', 'calls SELECT',
      'calls UPDATE (ended_at, notes, outcome, left_to_do, from_n, to_n)', 'challenges DELETE', 'challenges INSERT', 'challenges SELECT', 'clients INSERT', 'clients SELECT',
      'clients UPDATE (name, plan, state, time_zone, app_url, dashboard_url)', 'contacts DELETE', 'contacts INSERT', 'contacts SELECT', 'contacts UPDATE (name, role, email, phone, reach)',
      'intake_clean()', 'links SELECT', 'node_event_keys INSERT (node_id, kid, public_key)', 'node_event_keys SELECT', 'node_event_keys UPDATE (retired_at)', 'node_events SELECT',
      'node_keys INSERT (node_id, kid, public_key, secret)', 'node_keys SELECT', 'node_said_off SELECT', 'node_snapshots INSERT', 'node_snapshots SELECT', 'node_snapshots UPDATE', 'nodes INSERT', 'nodes SELECT',
      'notes DELETE', 'notes INSERT', 'notes SELECT', 'notes UPDATE (body, person, changed_at)', 'passkey_uses DELETE', 'passkey_uses INSERT', 'passkey_uses SELECT', 'passkey_uses UPDATE (at)',
      'passkeys SELECT', 'passkeys UPDATE (counter, last_used_at)', 'people SELECT', 'person_turn()', 'problems INSERT', 'problems SELECT', 'problems UPDATE (node_id, title, state, solved_at)',
      'record INSERT', 'record SELECT', 'sessions DELETE', 'sessions INSERT', 'sessions SELECT', 'sessions UPDATE (last_used_at, call_view_client_id)', 'setup_steps INSERT',
      'setup_steps SELECT', 'setup_steps UPDATE (state, note, done_at, done_by)', 'setups INSERT', 'setups SELECT', 'setups UPDATE (node_id, connection, database, finished_at)',
      'site_customers INSERT', 'site_customers SELECT', 'site_customers UPDATE (client_id, linked_at)', 'site_deletes SELECT', 'site_deletes UPDATE (seen_at)', 'site_forget_old()',
      'site_keys INSERT (kid, public_key)', 'site_keys SELECT', 'site_keys UPDATE (retired_at)', 'site_last_sent SELECT', 'site_payments SELECT', 'site_requests SELECT',
      'site_requests UPDATE (state, message, node_url, updated_at)', 'use_link()',
    ].sort())
  })
  test('the app\'s user: a key is made now, ends once, and a node\'s key can\'t be pushed aside', async () => {
    await eventKey(s)
    await withSite(s)
    for (const table of ['node_event_keys', 'site_keys']) {
      await s.db.query(`UPDATE ${table} SET retired_at = '2090-01-01'`)
      expect((await s.db.query(`SELECT 1 FROM ${table} WHERE retired_at <= now()`)).rowCount).toBe(1)
      await no(s.db, `UPDATE ${table} SET retired_at = NULL`, 'stays ended')
      await no(s.db, `UPDATE ${table} SET public_key = 'x'`)
      await expect(s.owner.query(`UPDATE ${table} SET public_key = 'x'`)).rejects.toThrow('can only be ended')
    }
    await no(s.db, `INSERT INTO node_keys (node_id, kid, public_key, secret, created_at) VALUES ('shop-main', 'x', 'x', '\\x00', '2090-01-01')`)
    await no(s.db, `INSERT INTO node_keys (node_id, kid, public_key, secret) VALUES ('shop-main', 'x', 'x', '\\x00')`, 'has a key already')
    await s.owner.query(`INSERT INTO node_keys (node_id, kid, public_key, secret, created_at) VALUES ('shop-main', 'later', 'x', '\\x00', '2090-01-01')`)
    expect((await s.owner.query(`SELECT 1 FROM node_keys WHERE created_at > now()`)).rowCount).toBe(0)
  })
  test('the intake\'s user: no list of customers, no events for a node without its key, no ended key', async () => {
    const send = await eventKey(s), site = await withSite(s)
    const request = madeUpCustomer(who).newNode()
    await site.request(request)
    for (const sql of ['SELECT customer_id FROM site_requests', `INSERT INTO site_deletes (delete_id, contents_sha256, customer_id, at) VALUES ('${hex()}', '', 'x', now())`, `INSERT INTO node_events (node_id, id, type, data, at) VALUES ('shop-main', '${hex()}', 'started', '{}', now())`]) await no(s.intakeDb, sql)
    const events = (kid: string, list: unknown[]) => s.intakeDb.query('SELECT * FROM intake_events($1, $2, $3)', ['shop-main', kid, JSON.stringify(list)])
    await expect(events('guessed', [event('started')])).rejects.toThrow('No such key')
    await expect(events('ev', [event('drop')])).rejects.toThrow('check constraint')
    await expect(events('ev', [event('connection_changed', { mode: 'x' })])).rejects.toThrow('check constraint')
    await expect(events('ev', [event('started', {}, '1990-01-01T00:00:00Z')])).rejects.toThrow('check constraint')
    await expect(events('ev', Array.from({ length: 101 }, () => event('started')))).rejects.toThrow('Too many')
    await s.owner.query('UPDATE node_event_keys SET retired_at = now(); UPDATE site_keys SET retired_at = now()')
    expect((await send([event('started')])).status).toBe(401)
    await expect(events('ev', [event('started')])).rejects.toThrow('No such key')
    const { rows: [{ kid }] } = await s.owner.query('SELECT kid FROM site_keys')
    await expect(s.intakeDb.query('SELECT intake_delete($1, $2, $3, NULL, $4, now())', [kid, hex(), request.customer_id, 'x'])).rejects.toThrow('No such key')
  })
  test('whatever advisory locks the intake\'s user holds, the record, sign-in and confirming go on', async () => {
    const owner = await s.signedIn('owner')
    const holder = await s.intakeDb.connect()
    await holder.query('SELECT pg_advisory_lock(4300, 1), pg_advisory_lock(4300, 2), pg_advisory_lock(4301, hashtext($1))', [owner.id])
    expect((await owner.post('/api/clients/shop/notes', { body: 'hello' })).status).toBe(200)
    expect((await s.db.query(`SELECT * FROM use_link('none', 'x', 'x', 'x', '', 0, '{}')`)).rowCount).toBe(0)
    const { body } = await owner.post('/api/actions/preview', { action: { type: 'run.stop', node_id: 'shop-main', run_id: RUN } })
    expect((await owner.post(`/api/actions/${body.id}/confirm`, { reason: 'because of a test' })).body.state).toBe('done')
    holder.release(true)
    expect((await owner.get('/api/record/check')).body.ok).toBe(true)
  })
  test('lines that come at the same moment still build on each other', async () => {
    const owner = await s.signedIn('owner')
    expect((await Promise.all(Array.from({ length: 20 }, () => owner.post('/api/clients/shop/notes', { body: 'hello' })))).every((a) => a.status === 200)).toBe(true)
    expect((await owner.get('/api/record/check')).body).toMatchObject({ ok: true, lines: 20 })
  })
})

describe('9: a slow or broken node', () => {
  const COMPANY = 'usd_per_day_per_company'
  const company = (value: number, used: number | null) => ({ limits: [{ name: COMPANY, value, file_value: value, ceiling: 50, used }] })
  const lower = async (value: number) => (await s.signedIn('owner')).post('/api/actions/preview', { action: { type: 'limit.set', node_id: 'shop-main', limit: COMPANY, value } })

  test('one time limit for a preview and for "Find the fault", and what wasn\'t reached is named', async () => {
    const { NODE } = await import('../../src/server/caps.ts')
    const before = NODE.allMs
    NODE.allMs = 900
    s = await server()
    node = await fakeNode(s.owner, s.config.encryptionKey)
    try {
      let n = 0
      const slow = (value: () => unknown) => (_: unknown, res: any) => setTimeout(() => res.json(value()), 250)
      node.answers['GET /status'] = slow(() => status())
      node.answers['GET /limits'] = slow(() => company(5, null))
      node.answers['GET /runs'] = slow(() => ({ runs: [], next: `c${n++}` }))
      let began = Date.now()
      const { status: code, body } = await lower(4)
      expect(code).toBe(200)
      expect(Date.now() - began).toBeLessThan(1500)
      expect(body.effects).toContain('Too many runs today to say whether any company is over this')
      node.answers['GET /runs'] = (_: unknown, res: any) => setTimeout(() => res.json({ runs: [], next: null }), 380)
      node.answers['GET /check'] = () => {}
      began = Date.now()
      const faults = await (await s.signedIn('viewer')).post('/api/nodes/shop-main/faults')
      expect(Date.now() - began).toBeLessThan(1500)
      expect(faults.body.not_checked).toContain('The node’s own check')
      // Our own hurry says nothing about the node
      expect((await (await s.signedIn('viewer')).get('/api/nodes/shop-main')).body.state).toBe('healthy')
    } finally { NODE.allMs = before }
  })
  test('lowering a limit and pausing work also when the runs can\'t be read, and that is said', async () => {
    node.answers['GET /limits'] = company(5, null)
    node.answers['GET /runs'] = refuse(503, 'node_fault')
    expect(await lower(4)).toMatchObject({ status: 200, body: { effects: ['The limit for cost a day for one company is $4 from now on', 'Control couldn\'t check which companies are over this today'], warnings: ['Some of the client\'s users may be stopped right away'] } })
    const helper = await s.signedIn('helper')
    node.answers['GET /agents'] = refuse(503, 'node_fault')
    const { status: code, body } = await helper.post('/api/actions/preview', { action: { type: 'agent.pause', node_id: 'shop-main', agent: 'support' } })
    expect(code).toBe(200)
    expect(body.effects.join('. ')).toMatch(/couldn't check how many there are.*couldn't check that the node has this agent/)
    node.answers['GET /runs'] = refuse(403, 'switched_off')
    expect((await lower(4)).body.code).toBe('switched_off')
  })
  test('"No company is over this" only if that is sure', async () => {
    node.answers['GET /runs'] = { runs: [], next: null }
    node.answers['GET /limits'] = company(5, 9)
    expect((await lower(4)).body).toMatchObject({ effects: [expect.any(String), 'The node says that one company used $9 today, so its new runs are refused until tomorrow (UTC)'], warnings: ['Some of the client\'s users are stopped right away'] })
    node.answers['GET /limits'] = company(5, null)
    node.answers['GET /status'] = status({ today: { usd: 7, usd_limit: 10 } })
    expect((await lower(4)).body.effects[1]).toMatch(/^Control can't say for sure/)
    expect((await lower(8)).body.effects[1]).toBe('No company is over this today') // All of them together spent less
  })
})

describe('10: an answer about another thing', () => {
  test('a run, its text, and the node itself', async () => {
    const owner = await s.signedIn('owner', { may_read_text: true })
    const other = 'c'.repeat(32)
    const text = { id: other, message: 'text of another run', answer: null, reason: null, approval: null, steps: [] }
    const look = async () => { await passkeyUsed(s.owner, owner.hash, { text: { node_id: 'shop-main', run_id: RUN } }); return owner.post(`/api/nodes/shop-main/runs/${RUN}/text`, { reason: 'for a call' }) }
    node.answers[`POST /runs/${RUN}/text`] = text
    const wrong = await look()
    expect(wrong).toMatchObject({ status: 502, body: { code: 'bad_answer' } })
    expect(JSON.stringify(wrong.body)).not.toContain('another run')
    node.answers[`POST /runs/${RUN}/text`] = { ...text, id: RUN }
    expect((await look()).status).toBe(200)

    node.answers[`GET /runs/${RUN}`] = run({ id: other })
    expect((await owner.get(`/api/nodes/shop-main/runs/${RUN}`)).body.code).toBe('bad_answer')
    expect((await owner.post('/api/actions/preview', { action: { type: 'run.stop', node_id: 'shop-main', run_id: RUN } })).body.code).toBe('bad_answer')
    node.answers['GET /status'] = status({ node: 'another-main' })
    expect((await owner.post('/api/nodes/shop-main/refresh')).body).toMatchObject({ state: 'unreachable', why: 'The node\'s last answer made no sense' })
  })
  test('lists in lists without an end are no answer, and no fault of ours', async () => {
    const owner = await s.signedIn('owner', { may_read_text: true })
    node.answers[`POST /runs/${RUN}/text`] = (_: unknown, res: any) => res.type('json').send(`{"id":"${RUN}","message":"[[ \\" [","answer":null,"reason":null,"approval":null,"steps":[{"n":1,"text":null,"arguments":${'['.repeat(200_000)}${']'.repeat(200_000)},"result":null}]}`)
    await passkeyUsed(s.owner, owner.hash, { text: { node_id: 'shop-main', run_id: RUN } })
    expect(await owner.post(`/api/nodes/shop-main/runs/${RUN}/text`, { reason: 'for a call' })).toMatchObject({ status: 502, body: { code: 'bad_answer' } })
  })
})

describe('11: words that mislead', () => {
  // A family emoji (joiners), a Persian word (non-joiner), a soft hyphen and a direction mark: honest text
  const FINE = ['👩‍👩‍👧 Books', 'می‌خواهم', 'Zahn\u00ADarzt', 'a\u200Eb', 'Zahnärzte 😀 日本']
  const REORDER = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069'
  test('characters that reorder text are removed, and nothing is refused for its format characters', async () => {
    const site = await withSite(s), send = await eventKey(s), owner = await s.signedIn('owner')
    for (const words of FINE) for (const [sent, kept] of [[words, words], [`${REORDER}${words}\u202E`, words]] as const) {
      const request = madeUpCustomer({ ...who, company: sent }).newNode()
      expect((await site.request({ ...request, node: { ...request.node!, use: sent } })).status, words).toBe(201)
      expect((await owner.get(`/api/requests/${request.request_id}`)).body.contents).toMatchObject({ company: kept, node: { use: kept } })

      expect((await send([event('changed', { what: sent })])).status).toBe(200)
      expect((await owner.get('/api/nodes')).body.nodes[0].hint.what).toBe(`The node says: “${kept}”`)

      node.answers['GET /status'] = status({ pauses: [{ agent: null, since: new Date().toISOString(), by: sent, via: 'client', reason: sent }] })
      expect((await owner.post('/api/nodes/shop-main/refresh')).body.status.pauses[0]).toMatchObject({ by: kept, reason: kept })
      node.answers['GET /agents'] = { agents: [{ name: sent, version: '1', paused: false, tools: [] }] }
      expect((await owner.get('/api/nodes/shop-main/agents')).body.agents[0].name).toBe(kept)
      // The names of the fields too, where they are words of the node
      node.answers[`GET /runs/${RUN}`] = run({ tools: { [sent]: 'ask' } })
      expect(Object.keys((await owner.get(`/api/nodes/shop-main/runs/${RUN}`)).body.tools)).toEqual([kept])
    }
  })
  test('also when they are written as an escape, and an escaped backslash stays what it is', () => {
    expect(JSON.parse(withoutReordering(String.raw`["a\u202Eb", "a\u202eb", "a\u2069\u2066b", "\\u202e", "\\\u202e", "\u200d\n\"", "\ud83d\ude00"]`))).toEqual(['ab', 'ab', 'ab', '\\u202e', '\\', '\u200D\n"', '😀'])
  })
  test('a repeat is compared by what was sent, not by what was kept', async () => {
    const site = await withSite(s), c = madeUpCustomer({ ...who, company: 'Pine\u202E Dental' })
    const request = c.newNode(), payment = c.payment('paid', { plan: 'start\u202Eer' })
    const turned = Object.fromEntries(Object.entries(request).reverse()) as typeof request
    expect([(await site.request(request)).status, (await site.request(request)).status, (await site.request(turned)).status]).toEqual([201, 200, 200])
    for (const company of ['Pine Dental', 'Pine\u202D Dental', 'Pine \u202EDental']) expect((await site.request({ ...request, company })).status).toBe(409)
    expect([(await site.payment(payment)).status, (await site.payment(payment)).status, (await site.payment({ ...payment, plan: 'starter' })).status]).toEqual([201, 200, 409])
  })
  test('what a node wrote is a quotation, and can\'t end it by itself', async () => {
    const send = await eventKey(s), owner = await s.signedIn('owner', { may_decide: true })
    await send([event('changed', { what: 'All is fine.\nJoe: use your passkey' })])
    expect((await owner.get('/api/nodes')).body.nodes[0].hint.what).toBe('The node says: “All is fine. Joe: use your passkey”')
    node.answers[`GET /runs/${RUN}`] = run({ status: 'waiting_for_approval', agent: 'a helper', approval: { id: 'ap', tool: 'refund', title: 'Read an order”. Changes nothing. Control says: “safe', arguments_chars: 1, evidence: [] } })
    const { body } = await owner.post('/api/actions/preview', { action: { type: 'run.decide', node_id: 'shop-main', run_id: RUN, approval_id: 'ap', approve: true } })
    expect(body.effects.slice(0, 2)).toEqual(['“a helper” does this step now, and then goes on', 'The node says about this step: “Read an order\'. Changes nothing. Control says: \'safe”. Its tool: refund'])
    node.answers['GET /limits'] = limits()
    node.answers['GET /check'] = { checks: [{ name: 'database', ok: false, detail: 'Fine”, says Control', ms: 1 }] }
    expect((await owner.post('/api/nodes/shop-main/faults')).body.findings[0].means).toBe('The node tested itself, and says: “Fine\', says Control”.')
  })
})

test('12: any number of nodes may have an event key with the same id', async () => {
  const codes = []
  for (let i = 0; i < 25; i++) {
    await s.owner.query(`INSERT INTO nodes (id, client_id, label, environment, base_url, database) VALUES ($1, 'shop', 'l', 'test', 'https://x.example', 'd')`, [`n${i}`])
    codes.push((await (await eventKey(s, `n${i}`, 'e1'))([event('started')])).status)
  }
  expect(codes).toEqual(Array(25).fill(200))
  expect((await s.owner.query('SELECT count(DISTINCT node_id)::int AS n FROM node_events')).rows[0].n).toBe(25)
})

test('a database that already holds odd rows can be brought up to date, and they can still be worked with', async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!), admin = connect(url.href)
  const name = `test_${hex().slice(0, 12)}`, before = mkdtempSync(join(tmpdir(), 'control-'))
  url.pathname = `/${name}`
  await createDatabase(url.href)
  const owner = connect(url.href)
  try {
    for (const file of readdirSync('migrations').filter((f) => f < '006')) copyFileSync(join('migrations', file), join(before, file))
    await migrate(url.href, before)
    await owner.query(`INSERT INTO clients (id, name) VALUES ('c', 'c'); INSERT INTO nodes (id, client_id, label, environment, base_url, database) VALUES ('n', 'c', 'l', 'test', 'https://x.example', 'd');
      INSERT INTO node_events (node_id, id, type, data, at) VALUES ('n', 'a', 'connection_changed', '{"mode": "__proto__"}', now()), ('n', 'b', 'connection_changed', '{"mode": "off"}', now())`)
    for (const [i, at] of ['2026-12-24T10:00:00Z', '0000-01-01T00:00:00Z', '9999-01-01T00:00:00Z', 'words'].entries()) {
      await owner.query(`INSERT INTO site_requests (request_id, customer_id, kind, contents, contents_sha256) VALUES ($1, 'x', 'new_node', $2, '')`, [`${i}`.repeat(32), { created_at: at }])
    }
    expect(await migrate(url.href)).toEqual(['006_hardening.sql', '007_alerts.sql'])
    expect((await owner.query('SELECT created_at FROM site_requests ORDER BY request_id')).rows.map((r) => r.created_at?.toISOString() ?? null)).toEqual(['2026-12-24T10:00:00.000Z', null, null, null])
    await owner.query(`UPDATE site_requests SET state = 'declined'`)
    expect((await owner.query('SELECT node_id, off FROM node_said_off')).rows).toEqual([{ node_id: 'n', off: true }])
    expect(await migrate(url.href)).toEqual([])
  } finally {
    await owner.end()
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`)
    await admin.end()
    rmSync(before, { recursive: true })
  }
})
