/** Alerts across clients (docs/alerts.md): each kind, one alert for one problem, how it closes, order of events, rights and the call view. */
import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Request, Response } from 'express'
import { afterEach, describe, expect, test } from 'vitest'
import { checkAlerts } from '../../src/server/alerts.ts'
import { connect } from '../../src/server/db.ts'
import { createDatabase, migrate } from '../../src/server/migrate.ts'
import { seed, seedAlerts } from '../../src/server/seed.ts'
import { publicText, signPass } from '../../src/shared/pass.ts'
import { startStandin } from '../../src/standin/server.ts'
import { madeUpCustomer, newSiteKey, sitePublicKey, siteSender } from '../../src/standin/site.ts'
import type { Alert } from '../../src/shared/api.ts'
import { closeAll, fakeNode, record, server, status } from './helpers.ts'

// Each test has a database of its own, and Postgres has only so many connections
afterEach(closeAll)

const HOUR = 3600_000
const hex = () => randomBytes(16).toString('hex')
const at = (ago = 0) => new Date(Date.now() - ago).toISOString()
const event = (type: string, data: object = {}, ago = 0) => ({ id: hex(), at: at(ago), type, data })
const counts = (more: object = {}) => ({ running: 0, waiting: 0, runs_24h: 10, failed_24h: 0, oldest_waiting_at: null, ...more })
const service = (health: string) => [{ name: 'app', kind: 'web', health, detail: null }]

/** One client with one node that answers as told, and a way to send its events. */
async function world() {
  const s = await server()
  const node = await fakeNode(s.owner, s.config.encryptionKey, 'shop-main')
  const { privateKey: key } = generateKeyPairSync('ed25519')
  await s.owner.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3)', [node.id, 'ev', publicText(key)])
  const joe = await s.signedIn('owner', { name: 'Joe' })
  let says = status()
  let down = false
  node.answers['GET /status'] = (_req: Request, res: Response) => { down ? res.socket!.destroy() : res.json(says) }
  const answers = async (more: Record<string, unknown> = {}) => {
    down = false
    says = status(more)
    expect((await joe.post(`/api/nodes/${node.id}/refresh`)).status).toBe(200)
  }
  const silent = async () => { down = true; expect((await joe.post(`/api/nodes/${node.id}/refresh`)).body.state).toBe('unreachable') }
  const sends = (...events: unknown[]) => sendEvents(s.url, key, node.id, events)
  /** As the database has them, without working them out again first. */
  const kept = async (kind?: string) => (await s.owner.query('SELECT * FROM alerts WHERE $1::text IS NULL OR kind = $1 ORDER BY n', [kind ?? null])).rows
  const open = async () => ((await joe.get('/api/alerts')).body.open as Alert[]).map((a) => a.kind).sort()
  /** As if this much time had passed since everything so far. */
  const later = (interval: string) => s.owner.query(`UPDATE alerts SET closed_at = closed_at - $1::interval, known_at = known_at - $1::interval, since = since - $1::interval`, [interval])
  return { ...s, node, joe, answers, silent, sends, kept, open, later }
}
async function sendEvents(url: string, key: KeyObject, iss: string, events: unknown[]) {
  const path = '/intake/v1/node-events', body = JSON.stringify({ events })
  const token = signPass({ key, kid: 'ev', iss, aud: 'multipaas-control', use: 'event', method: 'POST', path, body })
  const response = await fetch(url + path, { method: 'POST', body, headers: { authorization: `Bearer ${token}` } })
  return response.status
}

describe('a node is down', () => {
  test('one alert however often it is found, closed by itself with when and why', async () => {
    const w = await world()
    await w.answers()
    expect(await w.open()).toEqual([])
    await w.silent()
    await w.silent()
    await Promise.all(Array.from({ length: 12 }, () => w.joe.get('/api/alerts')))
    await Promise.all([w.silent(), w.silent(), w.silent(), checkAlerts(w.db), checkAlerts(w.db)])
    const { open } = (await w.joe.get('/api/alerts')).body
    expect(open).toMatchObject([{ kind: 'down', level: 'bad', client_name: 'Test Shop', title: 'The node doesn’t answer', to: '/nodes/shop-main', came_back: 0, closed: null, seen: null }])
    expect(open[0].sure).toMatch(/^Likely/)
    expect(await w.kept()).toHaveLength(1)

    await w.answers()
    const after = (await w.joe.get('/api/alerts')).body
    expect(after.open).toEqual([])
    expect(after.closed).toMatchObject([{ kind: 'down', closed: { why: 'The node is healthy again, as it last said' } }])
    expect(Date.parse(after.closed[0].closed.at)).toBeGreaterThan(Date.now() - 60_000)
  })

  test('one that flickers stays one alert; one that comes back later is a new one', async () => {
    const w = await world()
    for (let i = 0; i < 3; i++) { await w.silent(); await w.answers() }
    expect(await w.kept()).toMatchObject([{ came_back: 2, closed_why: 'healthy' }])
    await w.later('31 minutes')
    await w.silent()
    expect(await w.kept()).toMatchObject([{ came_back: 2, closed_why: 'healthy' }, { came_back: 0, closed_at: null }])
  })

  test('switched off, paused or ended isn’t down', async () => {
    const w = await world()
    await w.silent()
    // Switched off, as the node says by itself
    expect(await w.sends(event('connection_changed', { mode: 'off' }))).toBe(200)
    expect(await w.kept()).toMatchObject([{ closed_why: 'switched_off' }])
    expect(await w.open()).toEqual([])
    await w.sends(event('connection_changed', { mode: 'full' }))

    await w.later('1 hour')
    await w.silent()
    expect(await w.open()).toEqual(['down'])
    await w.owner.query(`UPDATE clients SET state = 'paused'`)
    expect(await w.open()).toEqual([])
    expect((await w.kept()).at(-1)).toMatchObject({ closed_why: 'client_paused' })

    await w.owner.query(`UPDATE clients SET state = 'ended'`)
    expect(await w.open()).toEqual([])
  })

  test('switched off is what Control was told when it asked, too', async () => {
    const w = await world()
    await w.silent()
    w.node.answers['GET /status'] = (_req: Request, res: Response) => { res.status(403).json({ error: 'no', code: 'switched_off', since: at() }) }
    await w.joe.post(`/api/nodes/${w.node.id}/refresh`)
    expect(await w.open()).toEqual([])
    expect(await w.kept()).toMatchObject([{ closed_why: 'switched_off' }])
  })

  test('a service that isn’t healthy, from the node’s events; a late or repeated one changes nothing', async () => {
    const w = await world()
    await w.answers()
    const bad = event('service_unhealthy', { service: 'app', detail: 'PRIVATE words of a user' })
    expect(await w.sends(bad)).toBe(200)
    // Made as the event arrived, before anybody looked
    expect(await w.kept()).toMatchObject([{ kind: 'down', sure: 'reported', facts: { cause: 'service', services: 1 }, closed_at: null }])
    await w.sends(bad)
    await w.sends(event('service_healthy', { service: 'app' }, 2 * HOUR)) // Late, and older than what made it
    expect(await w.open()).toEqual(['down'])
    await w.sends(event('service_healthy', { service: 'app' }))
    expect(await w.open()).toEqual([])
    await w.later('1 hour')
    await w.sends({ ...bad, id: hex() }) // Late: older than the word that it's healthy
    await w.sends(bad)
    expect(await w.open()).toEqual([])
    expect(await w.kept()).toHaveLength(1)
    expect(JSON.stringify([await w.kept(), (await w.joe.get('/api/alerts')).body])).not.toContain('PRIVATE')
  })

  test('the last answer wins over an older event, and not knowing doesn’t close it', async () => {
    const w = await world()
    await w.answers({ services: service('unhealthy') })
    expect(await w.open()).toEqual(['down'])
    await w.answers({ services: service('unknown') })
    expect(await w.open()).toEqual(['down'])
    await w.answers()
    expect(await w.open()).toEqual([])
    await w.sends(event('service_unhealthy', { service: 'app' }, HOUR))
    expect(await w.open()).toEqual([])
  })
})

describe('a node that can’t be reached closes nothing else', () => {
  test('failures, a limit and an approval stay, and say why they can’t be checked', async () => {
    const w = await world()
    await w.answers({ counts: counts({ failed_24h: 6, waiting: 1, oldest_waiting_at: at(2 * HOUR) }), today: { usd: 9, usd_limit: 10 } })
    expect(await w.open()).toEqual(['approval', 'failures', 'limit'])
    await w.silent()
    expect(await w.open()).toEqual(['approval', 'down', 'failures', 'limit'])
    const { open } = (await w.joe.get('/api/alerts')).body
    for (const alert of open as Alert[]) if (alert.kind !== 'down') expect(alert.cant_check).toMatch(/can’t be checked/)
    // Also after a day has passed
    await w.later('2 days')
    expect(await w.open()).toEqual(['approval', 'down', 'failures', 'limit'])
    // And switched off: only "down" goes
    await w.sends(event('connection_changed', { mode: 'off' }))
    expect(await w.open()).toEqual(['approval', 'failures', 'limit'])
  })
})

describe('many failures', () => {
  test('from the node’s counts: opens at 5 and a quarter, stays while it isn’t few, closes under 3 or one in ten', async () => {
    const w = await world()
    const failed = (n: number) => w.answers({ counts: counts({ failed_24h: n }) })
    await failed(2)
    await failed(4)
    expect(await w.open()).toEqual([])
    await failed(5)
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ kind: 'failures', detail: '5 of 10 runs failed in 24 hours', to: '/nodes/shop-main/runs?status=failed' }])
    await failed(3)
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ detail: '3 of 10 runs failed in 24 hours' }])
    await failed(2)
    expect(await w.open()).toEqual([])
    expect(await w.kept()).toHaveLength(1)
    const of = (n: number, runs: number) => w.answers({ counts: counts({ failed_24h: n, runs_24h: runs }) })
    await w.later('1 hour')
    await of(5, 21) // Under a quarter
    expect(await w.open()).toEqual([])
    await of(30, 100)
    await of(10, 100)
    expect(await w.open()).toEqual(['failures'])
    await of(9, 100)
    expect(await w.open()).toEqual([])
  })

  test('from events: 5 runs in an hour, each run counted once, closed only by a newer answer', async () => {
    const w = await world()
    await w.answers()
    const runs = Array.from({ length: 5 }, () => event('run_failed', { run: hex(), agent: 'support', reason_code: 'model_error' }))
    await w.sends(...runs.slice(0, 4), { ...runs[0]!, id: hex() })
    expect(await w.open()).toEqual([])
    await w.sends(runs[4])
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ kind: 'failures', detail: '5 runs failed within an hour' }])
    // An hour later there are no events any more. Silence isn't an answer
    await w.owner.query(`UPDATE node_events SET happened_at = DEFAULT, at = at - interval '2 hours'`)
    expect(await w.open()).toEqual(['failures'])
    await w.answers()
    expect(await w.open()).toEqual([])
  })

  test('many batches at once make one alert', async () => {
    const w = await world()
    const batch = () => Array.from({ length: 10 }, () => event('run_failed', { run: hex() }))
    const sent = await Promise.all([...Array.from({ length: 8 }, () => w.sends(...batch())), ...Array.from({ length: 8 }, () => checkAlerts(w.db))])
    expect(sent.slice(0, 8)).toEqual(Array(8).fill(200))
    expect(await w.kept()).toMatchObject([{ kind: 'failures', closed_at: null, facts: { failed: 80 } }])
  })
})

describe('a limit', () => {
  test('near, then reached, is one alert; a lower use closes it', async () => {
    const w = await world()
    await w.answers({ today: { usd: 7.9, usd_limit: 10 } })
    expect(await w.open()).toEqual([])
    await w.answers({ today: { usd: 8, usd_limit: 10 } })
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ kind: 'limit', level: 'warning', title: 'Today’s cost limit is near', detail: '$8.00 of $10.00 used', to: '/nodes/shop-main/limits' }])
    await w.sends(event('limit_reached', { limit: 'usd_per_day', used: 10, value: 10 }))
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ level: 'bad', title: 'Today’s cost limit is reached' }])
    await w.answers({ today: { usd: 10, usd_limit: 20 } }) // The limit was raised
    expect(await w.open()).toEqual([])
    expect(await w.kept()).toHaveLength(1)
  })

  test('yesterday’s word that comes late opens nothing, and a new day closes one, also without asking', async () => {
    const w = await world()
    await w.sends(event('limit_reached', { limit: 'usd_per_day_per_company', used: 1, value: 1 }, 25 * HOUR))
    expect(await w.open()).toEqual([])
    await w.sends(event('limit_reached', { limit: 'usd_per_day_per_company', used: 1, value: 1 }), event('limit_near', { limit: 'runs_per_minute', used: 9, value: 10 }))
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ title: 'Today’s cost limit for one company is reached' }])
    await w.owner.query(`UPDATE node_events SET at = at - interval '1 day' WHERE type LIKE 'limit%'`)
    await w.later('1 day')
    expect(await w.open()).toEqual([])
    expect((await w.kept()).at(-1)).toMatchObject({ closed_why: 'new_day' })
  })
})

describe('an approval that waits', () => {
  test('an hour or more, from the node’s answer; closed when an answer says it no longer waits', async () => {
    const w = await world()
    const waits = (n: number, ago: number) => w.answers({ counts: counts({ waiting: n, oldest_waiting_at: n ? at(ago) : null }) })
    await waits(1, HOUR / 2)
    expect(await w.open()).toEqual([])
    await waits(2, 2 * HOUR)
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ kind: 'approval', detail: '2 runs wait for a person, the oldest for an hour or more', to: '/nodes/shop-main/runs?status=waiting_for_approval' }])
    await waits(1, HOUR / 2) // The old one was decided
    expect(await w.open()).toEqual([])
    await w.later('1 hour')
    await waits(0, 0)
    expect(await w.kept()).toHaveLength(1)
  })

  test('from an event, when nothing newer is known; a failure of that run ends it', async () => {
    const w = await world()
    const run = hex()
    await w.sends(event('run_waiting', { run: hex() }, HOUR / 2))
    expect(await w.open()).toEqual([])
    await w.sends(event('run_waiting', { run }, 2 * HOUR))
    expect((await w.joe.get('/api/alerts')).body.open).toMatchObject([{ kind: 'approval', sure: expect.stringMatching(/reported/) }])
    await w.sends(event('run_failed', { run }))
    await w.answers()
    expect(await w.open()).toEqual([])
  })
})

describe('a payment failed', () => {
  test('opened and closed by what the site says, in any order, with nothing the customer wrote', async () => {
    const w = await world()
    const key = newSiteKey()
    const { kid, public_key } = sitePublicKey(key)
    await w.owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', [kid, public_key])
    const site = siteSender(w.url, key)
    const c = madeUpCustomer({ company: 'SECRET Company', name: 'SECRET Name', email: 'secret@shop.example' })
    const payment = (s: 'failed' | 'paid' | 'none', ago: number) => c.payment(s, { at: at(ago) })
    await site.request(c.newCustomer())
    await site.payment(payment('failed', 3 * HOUR))
    expect(await w.kept()).toEqual([]) // Nobody's yet
    await w.owner.query(`INSERT INTO site_customers (customer_id, client_id) VALUES ($1, 'shop')`, [c.customer_id])
    expect(await w.kept()).toMatchObject([{ kind: 'payment', node_id: null, level: 'warning', sure: 'site', closed_at: null }])
    const failed = payment('failed', 2 * HOUR)
    await Promise.all([site.payment(failed), site.payment(failed), site.payment(payment('failed', HOUR)), checkAlerts(w.db), checkAlerts(w.db)])
    const { open } = (await w.joe.get('/api/alerts')).body
    expect(open).toMatchObject([{ title: 'A payment failed', detail: 'Test or stand-in mode: no real money', node_id: null, to: '/clients/shop' }])
    expect(await w.kept()).toHaveLength(1)

    await site.payment(payment('paid', HOUR / 2))
    expect(await w.kept()).toMatchObject([{ closed_why: 'paid' }])
    await w.later('1 hour')
    await site.payment(payment('failed', HOUR * 1.5)) // Late
    expect(await w.open()).toEqual([])
    await site.payment(payment('failed', 0))
    expect(await w.open()).toEqual(['payment'])
    expect(await w.kept()).toHaveLength(2)
    await site.payment(payment('none', -1000))
    expect((await w.kept()).at(-1)).toMatchObject({ closed_why: 'no_plan' })
    expect(JSON.stringify([await w.kept(), (await w.joe.get('/api/alerts')).body, await record(w.owner)])).not.toMatch(/SECRET/i)
  })
})

describe('who may do what', () => {
  test('a viewer looks; a helper marks one as seen, which hides nothing and is on record once', async () => {
    const w = await world()
    await w.silent()
    const [viewer, helper] = [await w.signedIn('viewer'), await w.signedIn('helper', { name: 'Kim' })]
    const [alert] = (await viewer.get('/api/alerts')).body.open
    const path = `/api/clients/shop/alerts/${alert.id}/seen`
    expect((await viewer.post(path)).status).toBe(403)
    expect((await w.stranger().get('/api/alerts')).status).toBe(401)
    expect((await w.stranger().post(path)).status).toBe(401)
    expect((await helper.post(path, {}, { 'x-control': undefined })).status).toBe(403)
    expect((await helper.post(`/api/clients/other/alerts/${alert.id}/seen`)).status).toBe(404)
    expect((await helper.post('/api/clients/shop/alerts/999/seen')).status).toBe(404)
    expect((await helper.post('/api/clients/shop/alerts/1%20OR%201/seen')).status).toBe(422)
    const marked = await Promise.all(Array.from({ length: 5 }, () => helper.post(path)))
    expect(marked.map((m) => m.status)).toEqual(Array(5).fill(200))
    expect((await viewer.get('/api/alerts')).body.open).toMatchObject([{ id: alert.id, seen: { by: 'Kim' } }])
    expect((await record(w.owner)).filter((l) => l.kind === 'alert.seen')).toMatchObject([{ client_id: 'shop', what: 'Test Shop: marked an alert as seen: The node doesn’t answer' }])
  })

  test('the database holds one open alert for a problem, and neither app user can make or close one', async () => {
    const w = await world()
    await w.silent()
    const again = `INSERT INTO alerts (client_id, node_id, kind, level, sure, facts, since, known_at) VALUES ('shop', 'shop-main', 'down', 'bad', 'answered', '{}', now(), now())`
    await expect(w.owner.query(again)).rejects.toMatchObject({ code: '23505' })
    for (const sql of [again, 'UPDATE alerts SET closed_at = now()', 'DELETE FROM alerts']) await expect(w.db.query(sql)).rejects.toMatchObject({ code: '42501' })
    for (const sql of ['SELECT * FROM alerts', `SELECT alerts_check_node('shop-main')`]) await expect(w.intakeDb.query(sql)).rejects.toMatchObject({ code: '42501' })
    await expect(w.db.query('SELECT * FROM alert_turns')).rejects.toMatchObject({ code: '42501' })
  })

  test('a kept answer of another shape breaks nothing', async () => {
    const w = await world()
    await w.owner.query(`INSERT INTO node_snapshots (node_id, status, seen_at, tried_at) VALUES ('shop-main', '{"counts": {"waiting": "many", "oldest_waiting_at": "soon"}, "services": 3, "today": []}', now(), now())`)
    expect(await w.open()).toEqual([])
  })
})

describe('with the made-up clients and nodes', () => {
  test('every kind shows, and in the call view only the one client’s', async () => {
    const s = await server()
    let keys = {}
    const standin = await startStandin({ port: 0, keys: () => keys, wakeMs: 50 })
    try {
      keys = await seed(s.owner, s.config.encryptionKey, standin.url)
      await seedAlerts(s.owner)
      await seedAlerts(s.owner) // Again: nothing doubles
      const me = await s.signedIn('owner')
      const open = async () => (await me.get('/api/alerts')).body.open as Alert[]
      const seeded = await open()
      expect([...new Set(seeded.map((a) => a.kind))].sort()).toEqual(['approval', 'down', 'failures', 'limit', 'payment'])

      for (const id of Object.keys(keys)) await me.post(`/api/nodes/${id}/refresh`)
      const asked = await open()
      const of = (kind: string) => asked.filter((a) => a.kind === kind).map((a) => a.client_id)
      expect(of('down')).toContain('pine-dental')
      expect(of('down')).not.toContain('old-mill') // It answers
      expect(of('failures')).toContain('pine-dental')
      expect(of('approval')).toContain('harbor-books')
      expect(of('limit')).toContain('northwind-repairs')
      expect(of('payment')).toEqual(['tidy-homes'])
      expect(new Set(asked.map((a) => `${a.client_id} ${a.kind}`)).size).toBe(asked.length)

      const others = /pine|northwind|tidy|old.mill|lakeside|demo.shop/i
      const pine = asked.find((a) => a.client_id === 'pine-dental')!
      expect((await me.post('/api/clients/harbor-books/call-view')).status).toBe(200)
      const inside = (await me.get('/api/alerts')).body
      expect(inside.open.length).toBeGreaterThan(0)
      expect(inside.closed).toBeDefined()
      expect([...inside.open, ...inside.closed].every((a: Alert) => a.client_id === 'harbor-books')).toBe(true)
      expect(JSON.stringify(inside)).not.toMatch(others)
      const refused = await me.post(`/api/clients/pine-dental/alerts/${pine.id}/seen`)
      expect(refused).toMatchObject({ status: 404, body: { code: 'not_found' } })
      // Another's number under this client's address is like one that isn't there
      expect((await me.post(`/api/clients/harbor-books/alerts/${pine.id}/seen`)).body).toEqual((await me.post('/api/clients/harbor-books/alerts/99999/seen')).body)
      expect((await s.owner.query('SELECT 1 FROM alerts WHERE seen_at IS NOT NULL')).rowCount).toBe(0)
    } finally { await standin.close() }
  }, 60_000)
})

describe('the migration on a filled database', () => {
  test('keeps what is there, makes alerts from it, and the intake goes on', async () => {
    const url = new URL(process.env.TEST_DATABASE_URL!)
    const name = `test_${randomBytes(6).toString('hex')}`
    const admin = connect(url.href)
    url.pathname = `/${name}`
    const before = mkdtempSync(join(tmpdir(), 'migrations-'))
    for (const file of readdirSync('migrations').filter((f) => f < '007')) copyFileSync(join('migrations', file), join(before, file))
    await createDatabase(url.href)
    await migrate(url.href, before)
    const owner = connect(url.href)
    url.username = 'control_app'
    const db = connect(url.href)
    url.username = 'control_intake'
    const intake = connect(url.href)
    try {
      await owner.query(`INSERT INTO clients (id, name, state) VALUES ('shop', 'Test Shop', 'active')`)
      await owner.query(`INSERT INTO nodes (id, client_id, label, environment, base_url, database) VALUES ('shop-main', 'shop', 'main', 'test', 'https://node.example', 'Test')`)
      await owner.query(`INSERT INTO node_snapshots (node_id, status, seen_at, tried_at, problem) VALUES ('shop-main', $1, now() - interval '1 day', now(), 'unreachable')`,
        [status({ counts: counts({ failed_24h: 9, waiting: 1, oldest_waiting_at: at(30 * HOUR) }) })])
      await owner.query(`INSERT INTO node_events (node_id, id, type, data, at) VALUES ('shop-main', $1, 'run_failed', '{}', now())`, [hex()])
      await owner.query(`INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ('shop-main', 'ev', 'x')`)

      expect(await migrate(url.href.replace('control_intake@', `${new URL(process.env.TEST_DATABASE_URL!).username}@`))).toContain('007_alerts.sql')
      await checkAlerts(db)
      await checkAlerts(db)
      expect((await owner.query('SELECT kind FROM alerts ORDER BY kind')).rows.map((r) => r.kind)).toEqual(['approval', 'down', 'failures'])
      expect((await owner.query('SELECT count(*)::int AS n FROM node_events')).rows[0].n).toBe(1)
      const { rows: [took] } = await intake.query('SELECT * FROM intake_events($1, $2, $3)', ['shop-main', 'ev', JSON.stringify([event('limit_near', { limit: 'usd_per_day', used: 9, value: 10 })])])
      expect(took).toEqual({ taken: 1, refused: 0 })
      expect((await owner.query(`SELECT 1 FROM alerts WHERE kind = 'limit'`)).rowCount).toBe(1)
    } finally {
      await Promise.all([owner.end(), db.end(), intake.end()])
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`)
      await admin.end()
    }
  })
})
