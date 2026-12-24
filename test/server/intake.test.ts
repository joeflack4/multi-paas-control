import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect as plainConnection } from 'node:net'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { openIntake } from '../../src/server/intake.ts'
import { cleanIntake } from '../../src/server/requests.ts'
import { publicText, signPass } from '../../src/shared/pass.ts'
import { madeUpCustomer, newSiteKey, sitePublicKey, siteSender } from '../../src/standin/site.ts'
import { fakeNode, onlineConfig, record, server, status } from './helpers.ts'

type Server = Awaited<ReturnType<typeof server>>
const hex = () => randomBytes(16).toString('hex')
const who = { company: 'Pine Dental', name: 'Robin Hale', email: 'robin@pinedental.example' }

async function withSite(s: Server) {
  const key = newSiteKey()
  const { kid, public_key } = sitePublicKey(key)
  await s.owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', [kid, public_key])
  return { key, site: siteSender(s.url, key) }
}
async function withNode(s: Server, id = 'shop-main') {
  const node = await fakeNode(s.owner, s.config.encryptionKey, id)
  const { privateKey: key } = generateKeyPairSync('ed25519')
  await s.owner.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3)', [id, `ev-${id}`, publicText(key)])
  return { node, send: (events: unknown[], more = {}) => sendEvents(s.url, { key, kid: `ev-${id}`, iss: id }, events, more) }
}
const PATH = '/intake/v1/node-events'
async function sendEvents(url: string, by: { key: KeyObject; kid: string; iss: string }, events: unknown[], more = {}) {
  const body = JSON.stringify({ events })
  const token = signPass({ ...by, aud: 'multipaas-control', use: 'event', method: 'POST', path: PATH, body, ...more })
  const response = await fetch(url + PATH, { method: 'POST', body, headers: { authorization: `Bearer ${token}` } })
  return { status: response.status, body: await response.json() as any }
}
const event = (type: string, data: object = {}, at = new Date().toISOString()) => ({ id: hex(), at, type, data })

describe('passes: every case of the contract, through the real route', () => {
  for (const name of ['site', 'event']) {
    const file = JSON.parse(readFileSync(`contract/${name}-passes.json`, 'utf8')) as { keys: Record<string, string>; now: number; cases: { name: string; accept: boolean; method: string; path: string; body: string; token: string }[] }
    describe(name, () => {
      let s: Server
      beforeAll(async () => {
        s = await server({ intake: { now: () => file.now * 1000 } })
        await fakeNode(s.owner, s.config.encryptionKey, 'shop-main')
        await s.owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', ['k1', file.keys.k1])
        await s.owner.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3)', ['shop-main', 'k1', file.keys.k1])
      })
      beforeEach(async () => { await s.owner.query('DELETE FROM intake_passes') }) // The cases share a jti
      test.each(file.cases)('$name', async ({ accept, method, path, body, token }) => {
        const response = await fetch(s.url + path, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) })
        const answer = await response.json() as { code: string; error: string }
        // A right pass gets as far as the body, which is made up, or to a request that isn't there
        if (accept) expect(answer.code).toBe(method === 'GET' ? 'not_found' : 'invalid')
        // Another address is another route: nothing is there to refuse
        else if (path.endsWith('x')) expect(response.status).toBe(404)
        else expect({ status: response.status, answer }).toEqual({ status: 401, answer: { error: 'This pass is not valid.', code: 'wrong_pass' } })
      })
    })
  }
})

describe('the site', () => {
  let s: Server, site: ReturnType<typeof siteSender>, key: ReturnType<typeof newSiteKey>
  beforeAll(async () => { s = await server(); ({ site, key } = await withSite(s)) })

  test('in the site\'s order: a new customer, a payment, a node. Repeats, other contents, and the state', async () => {
    const c = madeUpCustomer(who)
    const early = c.payment('trial')
    expect(await site.payment(early)).toMatchObject({ status: 404, body: { code: 'not_found' } })
    const first = c.newCustomer()
    const taken = await site.request(first)
    expect(taken).toMatchObject({ status: 201, body: { request_id: first.request_id, state: 'received', node_url: null } })
    expect(await site.request(first)).toEqual({ status: 200, body: taken.body })
    // The same contents in another order are the same
    expect((await site.request(Object.fromEntries(Object.entries(first).reverse()) as typeof first)).status).toBe(200)
    expect(await site.request({ ...first, company: 'Another' })).toMatchObject({ status: 409, body: { code: 'different' } })
    expect((await site.state(first.request_id)).body).toEqual(taken.body)

    expect(await site.payment(early)).toEqual({ status: 201, body: { event_id: early.event_id, taken: true } })
    expect(await site.payment(early)).toEqual({ status: 200, body: { event_id: early.event_id, taken: true } })
    expect(await site.payment({ ...early, plan: 'other' })).toMatchObject({ status: 409, body: { code: 'different' } })
    expect((await site.request(c.newNode())).status).toBe(201)
    expect((await site.state(hex())).status).toBe(404)
    expect((await site.state('x')).status).toBe(404)
  })

  test('the same request twice at once is kept once', async () => {
    const request = madeUpCustomer(who).newCustomer()
    const answers = await Promise.all(Array.from({ length: 6 }, () => site.request(request)))
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 200, 200, 201])
  })

  test('an older payment is kept and doesn\'t change what is shown. One from the future can\'t block later ones', async () => {
    const viewer = await s.signedIn('viewer')
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
    const c = madeUpCustomer(who)
    const request = c.newCustomer({ created_at: at(-60) })
    await site.request(request)
    const shown = async () => (await viewer.get(`/api/requests/${request.request_id}`)).body
    expect((await shown()).payment).toBeNull()
    await site.payment(c.payment('paid', { at: at(-5) }))
    await site.payment(c.payment('trial', { at: at(-30) }))
    expect((await shown()).payment.status).toBe('paid')
    expect((await shown()).payments.map((p: any) => p.payment.status)).toEqual(['paid', 'trial'])
    await site.payment(c.payment('failed', { at: at(60 * 24 * 365) }))
    await new Promise((done) => setTimeout(done, 5))
    await site.payment(c.payment('none'))
    const { payment, payments } = await shown()
    expect(payment.status).toBe('none') // The one from the future counts as when it came
    expect(Date.parse(payments[0].at)).toBeLessThanOrEqual(Date.now())
  })

  test('a pass works once, and an ended key doesn\'t', async () => {
    const path = `/intake/v1/site/requests/${hex()}`
    const headers = { authorization: `Bearer ${signPass({ ...key, iss: 'multipaas-site', aud: 'multipaas-control', use: 'state', method: 'GET', path })}` }
    expect((await fetch(s.url + path, { headers })).status).toBe(404)
    expect((await fetch(s.url + path, { headers })).status).toBe(401)
    const other = await withSite(s)
    await s.owner.query('UPDATE site_keys SET retired_at = now() WHERE kid = $1', [other.key.kid])
    expect((await other.site.state(hex())).status).toBe(401)
  })

  test('wrong contents: which fields, but never what was sent', async () => {
    const c = madeUpCustomer(who)
    const bad = await site.send('POST', '/intake/v1/site/requests', 'request', { ...c.newCustomer(), contact_email: 'secret-typo', evil_name_from_outside: 1 })
    expect(bad.status).toBe(422)
    expect(bad.body.fields).toEqual(['contact_email'])
    expect(JSON.stringify(bad.body)).not.toMatch(/secret|evil/)
    for (const use of ['a\0b', 'a\ud800b']) {
      const request = c.newNode()
      expect((await site.request({ ...request, node: { ...request.node!, use } })).status).toBe(422)
    }
    expect((await site.payment({ ...c.payment('paid'), at: '0000-01-01T00:00:00Z' })).status).toBe(422)
    expect((await site.send('POST', '/intake/v1/site/requests', 'request', [])).status).toBe(422)
  })

  test('too long: refused before it is read, and without asking who it is', async () => {
    const big = await fetch(`${s.url}/intake/v1/site/requests`, { method: 'POST', body: 'x'.repeat(33 * 1024) })
    expect(big.status).toBe(413)
    expect(await big.json()).toMatchObject({ code: 'too_long' })
    // Only the length is announced. The answer comes although nothing follows
    const { hostname, port } = new URL(s.url)
    const answer = await new Promise<string>((done) => {
      const socket = plainConnection(Number(port), hostname, () => socket.write('POST /intake/v1/node-events HTTP/1.1\r\nHost: x\r\nContent-Length: 999999999\r\n\r\n'))
      socket.once('data', (data) => { done(data.toString()); socket.destroy() })
    })
    expect(answer).toContain(' 413 ')
  })

  test('the app\'s own rules don\'t apply here, and nothing here opens the app', async () => {
    const owner = await s.signedIn('owner')
    expect((await owner.get(`/intake/v1/site/requests/${hex()}`)).status).toBe(401)
    expect((await owner.get('/intake/v1/other')).status).toBe(404)
    expect((await owner.get('/intake')).status).toBe(404)
    const path = '/api/requests'
    const token = signPass({ ...key, iss: 'multipaas-site', aud: 'multipaas-control', use: 'state', method: 'GET', path })
    expect((await fetch(s.url + path, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401)
  })
})

test('limits for each key and each address. Without the key, nobody can use up its share', async () => {
  const s = await server({ intake: { perKey: 3, perAddress: 8 } })
  const { key, site } = await withSite(s)
  const forged = siteSender(s.url, { ...newSiteKey(), kid: key.kid })
  for (let i = 0; i < 3; i++) expect((await forged.state(hex())).status).toBe(401)
  for (let i = 0; i < 3; i++) expect((await site.state(hex())).status).toBe(404)
  expect(await site.state(hex())).toMatchObject({ status: 429, body: { code: 'too_many' } })
  expect((await forged.state(hex())).status).toBe(401)
  expect((await forged.state(hex())).status).toBe(429)
})

describe('events', () => {
  let s: Server, node: Awaited<ReturnType<typeof withNode>>, viewer: Awaited<ReturnType<Server['signedIn']>>
  beforeEach(async () => { s = await server(); node = await withNode(s); viewer = await s.signedIn('viewer') })
  const read = async (query = '') => (await viewer.get(`/api/nodes/shop-main/events${query}`)).body

  test('each is kept once, only the fields we know, and nobody asks the node', async () => {
    const failed = event('run_failed', { run: 'r1', agent: 'support', reason_code: 'model_unreachable', message: 'words of a user' })
    expect(await node.send([failed])).toMatchObject({ status: 200, body: { taken: 1, refused: 0 } })
    expect(await node.send([failed, event('started', { version: '1.2', commit: null })])).toMatchObject({ status: 200, body: { taken: 1 } })
    const { events } = await read()
    expect(events.map((e: any) => e.type)).toEqual(['started', 'run_failed'])
    expect(events[1]).toMatchObject({ what: 'A run of support failed: model unreachable', data: { run: 'r1', agent: 'support', reason_code: 'model_unreachable' } })
    const { rows } = await s.owner.query('SELECT data FROM node_events')
    expect(JSON.stringify(rows)).not.toContain('words of a user')
    expect(node.node.seen).toHaveLength(0)
    expect((await s.owner.query('SELECT 1 FROM actions')).rowCount).toBe(0)
  })

  test('pages by time, and filters', async () => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    await node.send([event('started', { version: 'b' }, at(2)), event('started', { version: 'c' }, at(1)), event('run_failed', {}, at(4)), event('started', { version: 'a' }, at(3))])
    const first = await read('?limit=3')
    expect(first.events.map((e: any) => e.data.version)).toEqual(['c', 'b', 'a'])
    expect((await read(`?limit=3&before=${first.next}`)).events.map((e: any) => e.type)).toEqual(['run_failed'])
    expect((await read('?type=run_failed')).events).toHaveLength(1)
    expect((await read(`?since=${encodeURIComponent(at(2.5))}`)).events).toHaveLength(2)
    expect((await viewer.get('/api/nodes/shop-main/events?type=evil')).status).toBe(422)
    expect((await s.stranger().get('/api/nodes/shop-main/events')).status).toBe(401)
  })

  test('a hint beside the state: it never changes the state, and a newer answer ends it', async () => {
    await viewer.post('/api/nodes/shop-main/refresh')
    await node.send([event('service_unhealthy', { service: 'Database', detail: null })])
    const line = (await viewer.get('/api/nodes/shop-main')).body
    expect(line).toMatchObject({ state: 'healthy', hint: { type: 'service_unhealthy', what: 'Database is not healthy' } })
    expect((await viewer.get('/api/nodes')).body.nodes[0].hint.what).toBe('Database is not healthy')
    expect((await viewer.post('/api/nodes/shop-main/refresh')).body.hint).toBeNull()
    // Late news from before the answer is no hint, and one with a clock in the future only counts as when it came
    await node.send([event('run_failed', {}, new Date(Date.now() - 60_000).toISOString())])
    expect((await viewer.get('/api/nodes/shop-main')).body.hint).toBeNull()
    await node.send([event('run_failed', {}, new Date(Date.now() + 3600_000).toISOString())])
    expect((await viewer.get('/api/nodes/shop-main')).body.hint).not.toBeNull()
    expect((await viewer.post('/api/nodes/shop-main/refresh')).body.hint).toBeNull()
  })

  test('switched off: one last word, then nothing until the client switches it on', async () => {
    expect((await node.send([event('started'), event('connection_changed', { mode: 'off' }), event('started')])).body).toEqual({ taken: 2, refused: 1 })
    expect(await node.send([event('run_failed')])).toMatchObject({ status: 403, body: { code: 'switched_off' } })
    expect((await node.send([event('connection_changed', { mode: 'read' }), event('run_failed')])).body).toEqual({ taken: 2, refused: 0 })
    // Control hears it itself, when asking
    node.node.answers['GET /status'] = (_: any, res: any) => res.status(403).json({ error: 'x', code: 'switched_off', since: null })
    await viewer.post('/api/nodes/shop-main/refresh')
    expect((await node.send([event('run_failed')])).status).toBe(403)
    node.node.answers['GET /status'] = status()
    await viewer.post('/api/nodes/shop-main/refresh')
    expect((await node.send([event('run_failed')])).status).toBe(200)
  })

  test('a node speaks only for itself', async () => {
    const other = await withNode(s, 'other-main')
    expect((await node.send([event('started')], { iss: 'other-main' })).status).toBe(401)
    const same = event('started')
    expect((await node.send([same])).body.taken).toBe(1)
    expect((await other.send([same])).body.taken).toBe(1) // It can't take another node's id away
    expect((await read()).events).toHaveLength(1)
    expect((await node.send(Array.from({ length: 101 }, () => event('started')))).status).toBe(422)
    expect((await node.send([event('drop_tables')])).status).toBe(422)
  })
})

test('control_intake can add to its tables and look up keys, and nothing else', async () => {
  const s = await server()
  await withNode(s)
  const may = async (sql: string) => s.intakeDb.query(sql).then(() => true, (e: { code: string }) => { if (e.code === '42501') return false; throw e })
  for (const table of ['people', 'sessions', 'passkeys', 'links', 'challenges', 'record', 'actions', 'clients', 'nodes', 'node_snapshots', 'setups', 'setup_steps', 'site_customers', 'migrations']) {
    expect(await may(`SELECT 1 FROM ${table}`), table).toBe(false)
  }
  expect(await may('SELECT secret FROM node_keys')).toBe(false)
  expect(await may('SELECT contents FROM site_requests')).toBe(false)
  expect(await may('SELECT contents FROM site_payments')).toBe(false)
  expect(await may('SELECT data FROM node_events')).toBe(false)
  expect(await may('SELECT jti FROM intake_passes')).toBe(false)
  expect(await may('SELECT customer_id FROM site_deletes')).toBe(false)
  for (const work of ['SELECT site_forget_old()', `SELECT site_forget('x', NULL)`, 'DELETE FROM site_requests', `UPDATE site_requests SET message = 'x'`]) expect(await may(work), work).toBe(false)
  for (const table of ['site_requests', 'site_payments', 'site_deletes']) await expect(s.db.query(`DELETE FROM ${table}`), table).rejects.toThrow('permission denied')
  expect(await may(`INSERT INTO site_keys (kid, public_key) VALUES ('x', 'x')`)).toBe(false)
  expect(await may(`INSERT INTO record (person, kind, what, outcome) VALUES ('x', 'x', 'x', 'ok')`)).toBe(false)
  expect(await may(`INSERT INTO site_requests (request_id, customer_id, kind, contents, contents_sha256, state) VALUES ('${hex()}', 'x', 'x', '{}', 'x', 'ready')`)).toBe(false)
  // Everything it was given, so that a later migration can't add to it by accident
  const { rows } = await s.owner.query(`SELECT c.relname || ' ' || p.right AS what FROM pg_class c, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p("right")
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v') AND has_any_column_privilege('control_intake', c.oid, p.right)
    UNION SELECT c.relname || ' ' || p.right FROM pg_class c, unnest(ARRAY['DELETE', 'TRUNCATE']) p("right") WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v') AND has_table_privilege('control_intake', c.oid, p.right) ORDER BY 1`)
  expect(rows.map((r) => r.what)).toEqual([
    'intake_nodes SELECT', 'intake_passes INSERT', 'node_event_keys SELECT', 'node_events INSERT', 'site_deletes INSERT', 'site_deletes SELECT', 'site_keys SELECT',
    'site_payments INSERT', 'site_payments SELECT', 'site_requests INSERT', 'site_requests SELECT',
  ])
  await (await openIntake(s.intakeUrl)).end()
  await expect(openIntake(s.appUrl)).rejects.toThrow('may do too much')
})

test('nothing of a request gets into a log, also when the database fails', async () => {
  const s = await server()
  const { key } = await withSite(s)
  const logs = (['log', 'error', 'warn', 'info'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
  await s.owner.query(`ALTER TABLE site_requests ADD CHECK (contents->>'company' <> 'Secret Company')`)
  const answer = await siteSender(s.url, key).request(madeUpCustomer({ ...who, company: 'Secret Company' }).newCustomer())
  const said = JSON.stringify(logs.map((l) => l.mock.calls))
  vi.restoreAllMocks()
  expect(answer).toEqual({ status: 500, body: { error: 'Something went wrong in Control.', code: 'failed' } })
  expect(said).toContain('23514')
  expect(said).not.toMatch(/Secret Company|robin/)
})

describe('deleting, as the site asks', () => {
  let s: Server, site: ReturnType<typeof siteSender>, owner: Awaited<ReturnType<Server['signedIn']>>
  beforeAll(async () => { s = await server(); ({ site } = await withSite(s)); owner = await s.signedIn('owner') })
  /** Everything that is kept about requests, payments, deletions and in the record, as text. */
  const kept = async () => (await s.owner.query(`SELECT coalesce(string_agg(t::text, ' '), '') AS all FROM (SELECT to_jsonb(r) t FROM site_requests r UNION ALL SELECT to_jsonb(p) FROM site_payments p
    UNION ALL SELECT to_jsonb(d) FROM site_deletes d UNION ALL SELECT to_jsonb(c) FROM record c) x`)).rows[0].all as string
  const customer = async (company: string) => {
    const c = madeUpCustomer({ company, name: `${company} Person`, email: `${company.toLowerCase()}@shop.example` })
    const [first, node, payment] = [c.newCustomer(), c.newNode(), c.payment('paid')]
    for (const answer of [await site.request(first), await site.payment(payment), await site.request(node)]) expect(answer.status).toBe(201)
    return { ...c, first, node, payment }
  }

  test('one request: its contents go, its id and state stay, and the rest of the customer stays', async () => {
    const c = await customer('Oneonly')
    await owner.post(`/api/requests/${c.node.request_id}/answer`, { state: 'declined', message: 'Dear Oneonly', node_url: null })
    const wish = c.delete(c.node.request_id)
    expect(await site.delete(wish)).toEqual({ status: 200, body: { delete_id: wish.delete_id, taken: true } })
    expect(await site.delete(wish)).toEqual({ status: 200, body: { delete_id: wish.delete_id, taken: true } })
    expect((await site.state(c.node.request_id)).status).toBe(404)
    expect((await site.state(c.first.request_id)).status).toBe(200)
    const { rows: [row] } = await s.owner.query('SELECT * FROM site_requests WHERE request_id = $1', [c.node.request_id])
    expect(row).toMatchObject({ state: 'declined', contents: null, message: '', node_url: null, contents_sha256: '' })
    // It can't come again as something new
    expect(await site.request(c.node)).toMatchObject({ status: 409, body: { code: 'different' } })
    expect((await owner.get(`/api/requests/${c.node.request_id}`)).body).toEqual({ request_id: c.node.request_id, state: 'declined', deleted_at: expect.any(String), client: null, setup_id: null })
    expect((await owner.get('/api/requests')).body.requests.map((r: any) => r.request_id)).not.toContain(c.node.request_id)
    expect((await owner.post(`/api/requests/${c.node.request_id}/answer`, { state: 'ready', message: 'x', node_url: null })).status).toBe(409)
    expect((await owner.post(`/api/requests/${c.node.request_id}/client`, { client_id: 'gone', name: 'Gone' })).status).toBe(409)
    expect((await record(s.owner)).filter((l) => l.kind === 'site.deleted')).toMatchObject([{ person: 'Public site', what: `Deleted what came with request ${c.node.request_id}`, outcome: 'ok' }])
    expect((await owner.get('/api/record/check')).body.ok).toBe(true)
  })

  test('everything: nothing of the customer is left anywhere, not even their id', async () => {
    const c = await customer('Everything')
    expect((await site.delete(c.delete())).status).toBe(200)
    expect(await kept()).not.toMatch(new RegExp(`Everything Person|everything@|${c.customer_id}`))
    for (const r of [c.first, c.node]) expect((await site.state(r.request_id)).status).toBe(404)
    expect(await site.payment({ ...c.payment, event_id: hex() })).toMatchObject({ status: 404, body: { code: 'not_found' } })
    expect((await owner.get('/api/home')).body.deletions).toEqual([])
  })

  test('a client stays, with its node, and somebody is told until they tick it off', async () => {
    const c = await customer('Becomes')
    await owner.post(`/api/requests/${c.node.request_id}/client`, { client_id: 'becomes', name: 'A Client' })
    const { node } = await withNode(s, 'becomes-main')
    const wish = c.delete()
    expect((await site.delete(wish)).status).toBe(200)
    expect(await kept()).not.toMatch(/Becomes Person|becomes@/)
    expect((await owner.get('/api/clients/becomes')).body.client.name).toBe('A Client')
    expect((await owner.get('/api/clients/becomes/payments')).body.payments).toEqual([])
    expect(node.seen).toHaveLength(0)
    expect((await owner.get(`/api/requests/${c.node.request_id}`)).body.client).toEqual({ id: 'becomes', name: 'A Client' })
    expect((await owner.get('/api/home')).body.deletions).toEqual([{ delete_id: wish.delete_id, at: expect.any(String), request_id: null, client: { id: 'becomes', name: 'A Client' } }])
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'site.deleted', client_id: 'becomes' })
    const seen = `/api/site-deletions/${wish.delete_id}/seen`
    expect((await (await s.signedIn('helper')).post(seen)).status).toBe(403)
    expect((await owner.post(seen)).status).toBe(200)
    expect((await owner.post(seen)).status).toBe(404)
    expect((await owner.get('/api/home')).body.deletions).toEqual([])
  })

  test('nothing to delete, somebody else\'s request, or another wish with the same id', async () => {
    const [a, b] = [await customer('Alpha'), await customer('Beta')]
    const lines = (await record(s.owner)).length
    expect((await site.delete(madeUpCustomer(who).delete())).status).toBe(200)
    expect((await site.delete(a.delete(b.node.request_id))).status).toBe(200)
    expect((await site.state(b.node.request_id)).status).toBe(200)
    expect(await record(s.owner)).toHaveLength(lines)
    const wish = a.delete(a.first.request_id)
    await site.delete(wish)
    expect(await site.delete({ ...wish, request_id: null })).toMatchObject({ status: 409, body: { code: 'different' } })
    expect((await site.state(a.node.request_id)).status).toBe(200)
  })

  test('a repeat doesn\'t delete what came in between', async () => {
    const c = await customer('Later')
    const wish = c.delete()
    await site.delete(wish)
    const again = c.newCustomer()
    await site.request(again)
    expect((await site.delete(wish)).status).toBe(200)
    expect((await site.state(again.request_id)).status).toBe(200)
  })

  test('the safety net: 27 months after the site last sent anything, and never for a client', async () => {
    const [quiet, paying, client] = [await customer('Quiet'), await customer('Paying'), await customer('Clientele')]
    await owner.post(`/api/requests/${client.node.request_id}/client`, { client_id: 'clientele', name: 'Clientele' })
    const age = (table: string, months: number, id: string) => s.owner.query(`UPDATE ${table} SET received_at = now() - make_interval(months => $1, days => 1) WHERE customer_id = $2`, [months, id])
    for (const c of [quiet, paying, client]) { await age('site_requests', 27, c.customer_id); await age('site_payments', 27, c.customer_id) }
    await age('site_payments', 26, paying.customer_id)
    await s.owner.query(`UPDATE intake_passes SET ends_at = now() - interval '1 day'`)
    expect(await cleanIntake(s.db)).toBe(1)
    expect(await kept()).not.toMatch(/Quiet Person/)
    expect(await kept()).toMatch(/Paying Person/)
    expect(await kept()).toMatch(/Clientele Person/)
    expect((await s.owner.query('SELECT 1 FROM intake_passes')).rowCount).toBe(0)
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'site.deleted', person: 'Control' })
    expect(await cleanIntake(s.db)).toBe(0)
  })
})

test('outside development, its database must prove who it is, and without one nothing is taken in', async () => {
  const at = 'postgresql://control_intake:hunter2@db.example.com/control'
  expect(() => onlineConfig({ CONTROL_INTAKE_DATABASE_URL: at })).toThrow('CONTROL_INTAKE_DATABASE_URL: must be an address with sslmode=verify-full')
  expect(onlineConfig({ CONTROL_INTAKE_DATABASE_URL: `${at}?sslmode=verify-full` }).intakeDatabaseUrl).toContain('control_intake')
  expect(onlineConfig().intakeDatabaseUrl).toBeUndefined()
})
