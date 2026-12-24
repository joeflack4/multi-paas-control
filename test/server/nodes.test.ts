import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { nodeState } from '../../src/server/node-state.ts'
import { Status } from '../../src/shared/node-protocol.ts'
import { fakeNode, passkeyUsed, record, refuse, RUN, run, server, status } from './helpers.ts'

describe('state', () => {
  const now = new Date('2026-12-23T12:00:00Z')
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000)
  const see = (more: Record<string, unknown> = {}, known = {}) => nodeState({ status: Status.parse(status(more)), seen_at: ago(1), tried_at: ago(1), problem: null, ...known }, now)
  const counts = (more: object) => ({ counts: { running: 0, waiting: 0, runs_24h: 8, failed_24h: 0, oldest_waiting_at: null, ...more } })
  const pause = (agent: string | null) => ({ agent, since: ago(5).toISOString(), by: 'x', via: 'client', reason: null })

  test.each([
    ['fine', see(), 'healthy', null],
    ['never asked', nodeState({ status: null, seen_at: null, tried_at: null, problem: null }, now), 'unknown', 'Not asked yet'],
    ['old', see({}, { seen_at: ago(3 * 24 * 60) }), 'unknown', 'Was healthy 3 days ago. Not asked since'],
    ['old and failing', see(counts({ failed_24h: 6 }), { seen_at: ago(3 * 24 * 60) }), 'unhealthy', '6 of 8 runs failed in 24 hours'],
    ['switched off', see({}, { problem: 'switched_off' }), 'switched_off', 'The client switched the connection off'],
    ['no answer', see({}, { problem: 'unreachable' }), 'unreachable', 'The node did not answer the last time'],
    ['fault', see({}, { problem: 'node_fault' }), 'unhealthy', 'The node answers, but has a fault, such as no database'],
    ['service down', see({ services: [{ name: 'Database', kind: 'postgres', health: 'unhealthy', detail: 'secret words' }], pauses: [pause(null)] }), 'unhealthy', 'Database is not healthy'],
    ['limit reached', see({ today: { usd: 10, usd_limit: 10 } }), 'unhealthy', 'Today\'s cost limit of $10.00 is reached'],
    ['limit near', see({ today: { usd: 8, usd_limit: 10 } }), 'attention', '$8.00 of today\'s $10.00 is used'],
    ['some failed', see(counts({ failed_24h: 1 })), 'attention', '1 of 8 runs failed in 24 hours'],
    ['few failed', see(counts({ failed_24h: 1, runs_24h: 100 })), 'healthy', null],
    ['2 of 2 failed', see(counts({ failed_24h: 2, runs_24h: 2 })), 'attention', '2 of 2 runs failed in 24 hours'],
    ['all paused', see({ pauses: [pause('a'), pause(null)] }), 'attention', 'All agents are paused'],
    ['one paused', see({ pauses: [pause('support')] }), 'attention', 'support is paused'],
    ['old approval', see(counts({ waiting: 2, oldest_waiting_at: ago(150).toISOString() })), 'attention', '2 runs waiting for approval, the oldest for 2 hours'],
    ['new approval', see(counts({ waiting: 2, oldest_waiting_at: ago(10).toISOString() })), 'healthy', null],
  ])('%s', (_name, got, state, why) => expect(got).toEqual({ state, why }))
})

describe('routes', () => {
  let s: Awaited<ReturnType<typeof server>>
  let node: Awaited<ReturnType<typeof fakeNode>>
  let viewer: Awaited<ReturnType<typeof s.signedIn>>
  const here = '/api/nodes/shop-main'
  beforeAll(async () => {
    s = await server()
    node = await fakeNode(s.owner, s.config.encryptionKey)
    viewer = await s.signedIn('viewer')
  })
  afterEach(() => vi.restoreAllMocks())

  test('the list and one node never ask the node. Refresh does, and keeps the answer', async () => {
    expect((await viewer.get('/api/nodes')).body.nodes).toMatchObject([{ id: 'shop-main', client_name: 'Test Shop', state: 'unknown', status: null, seen_at: null }])
    expect((await viewer.get(here)).body.state).toBe('unknown')
    expect(node.seen).toHaveLength(0)
    expect((await viewer.post(`${here}/refresh`)).body).toMatchObject({ state: 'healthy', status: { version: '1.0' } })
    expect((await viewer.get(here)).body.seen_at).toMatch(/Z$/)
    expect((await viewer.get('/api/nodes/other')).status).toBe(404)
  })

  test('switched off: refresh says so, reads refuse, and no old status is shown', async () => {
    node.answers['GET /status'] = (_: any, res: any) => res.status(403).json({ error: 'x', code: 'switched_off', since: '2026-12-20T10:00:00Z' })
    expect((await viewer.post(`${here}/refresh`)).body).toMatchObject({ state: 'switched_off', switched_off_since: '2026-12-20T10:00:00.000Z', status: null })
    node.answers['GET /agents'] = refuse(403, 'switched_off')
    expect(await viewer.get(`${here}/agents`)).toMatchObject({ status: 409, body: { code: 'switched_off', error: 'The client switched the connection off.' } })
    node.answers['GET /status'] = status()
    expect((await viewer.post(`${here}/refresh`)).body).toMatchObject({ state: 'healthy', switched_off_since: null })
  })

  test('filters and cursors go through, others don\'t, and unknown fields of an answer are dropped', async () => {
    node.answers['GET /runs'] = { runs: [{ ...run(), message: 'text of a user' }], next: 'c2' }
    const got = await viewer.get(`${here}/runs?status=failed&agent=a%26b&limit=20&cursor=x%2By`)
    expect(node.seen.at(-1)!.path).toBe('/control/v1/runs?status=failed&agent=a%26b&limit=20&cursor=x%2By')
    expect(got.body.next).toBe('c2')
    expect(JSON.stringify(got.body)).not.toContain('text of a user')
    expect((await viewer.get(`${here}/runs?limit=101`)).status).toBe(422)
    expect((await viewer.get(`${here}/runs?evil=1`)).status).toBe(422)
    expect((await viewer.get(`${here}/runs/..%2Fstatus`)).status).toBe(422)
    node.answers['GET /changes'] = { changes: [], next: null }
    expect((await viewer.get(`${here}/changes?cursor=a%20b`)).body).toEqual({ changes: [], next: null })
    expect(node.seen.at(-1)!.path).toBe('/control/v1/changes?cursor=a+b')
    node.answers['GET /metrics'] = { bucket: 'day', points: [] }
    expect((await viewer.get(`${here}/metrics?range=30d`)).body.bucket).toBe('day')
    expect((await viewer.get(`${here}/check`)).body.code).toBe('not_found')
  })

  test('a run in a wrong shape is refused, and doesn\'t make the node look bad', async () => {
    node.answers[`GET /runs/${RUN}`] = { id: RUN }
    expect(await viewer.get(`${here}/runs/${RUN}`)).toMatchObject({ status: 502, body: { code: 'bad_answer' } })
    expect((await viewer.get(here)).body.state).toBe('healthy')
  })

  test('text: only with the right and a reason, on record before the node is asked, and never kept', async () => {
    const logs = (['log', 'error', 'warn', 'info'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    const secret = 'the secret words of a user'
    const reader = await s.signedIn('viewer', { may_read_text: true, name: 'Reader' })
    const path = `${here}/runs/${RUN}/text`
    const look = async () => {
      await passkeyUsed(s.owner, reader.hash, { text: { node_id: 'shop-main', run_id: RUN } })
      return reader.post(path, { reason: 'The client asked' })
    }
    let atAsk: any[] = []
    node.answers[`POST /runs/${RUN}/text`] = async (_: any, res: any) => {
      atAsk = await record(s.owner)
      res.json({ id: RUN, message: secret, answer: null, reason: null, approval: null, steps: [] })
    }
    expect((await viewer.post(path, { reason: 'Because' })).status).toBe(403)
    expect((await reader.post(path, { reason: 'x' })).status).toBe(422)
    expect(atAsk).toHaveLength(0)
    expect((await look()).body.message).toBe(secret)
    expect(atAsk.at(-1)).toMatchObject({ kind: 'text.read', person: 'Reader', outcome: 'started', reason: 'The client asked', node_id: 'shop-main', client_id: 'shop' })
    expect(node.seen.at(-1)!.claims).toMatchObject({ use: 'text', reason: 'The client asked' })

    node.answers[`POST /runs/${RUN}/text`] = refuse(403, 'text_off')
    expect((await look()).body.code).toBe('text_off')
    node.answers[`POST /runs/${RUN}/text`] = { id: RUN, message: 5, answer: secret }
    expect((await look()).body.code).toBe('bad_answer')
    expect((await record(s.owner)).map((l) => l.outcome)).toEqual(['refused', 'started', 'ok', 'started', 'refused', 'started', 'unsure'])

    const { rows } = await s.owner.query(`SELECT string_agg(t::text, ' ') AS all FROM (SELECT to_jsonb(r) t FROM record r UNION ALL SELECT to_jsonb(n) FROM node_snapshots n UNION ALL SELECT to_jsonb(a) FROM actions a) x`)
    expect(rows[0].all).not.toContain(secret)
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(secret)
  })
})
