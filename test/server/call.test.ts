/** Overview, find the fault and the summary: against the made-up nodes, and the refusals. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { Faults, Overview } from '../../src/shared/api.ts'
import { seed } from '../../src/server/seed.ts'
import { startStandin } from '../../src/standin/server.ts'
import { fakeNode, passkeyUsed, record, server, status } from './helpers.ts'

const MARK = 'text-mark-9'
let s: Awaited<ReturnType<typeof server>>
let standin: Awaited<ReturnType<typeof startStandin>>
let owner: Awaited<ReturnType<typeof s.signedIn>>
let node: Awaited<ReturnType<typeof fakeNode>>
let keys = {}
beforeAll(async () => {
  s = await server()
  standin = await startStandin({ port: 0, keys: () => keys, wakeMs: 100, textMark: MARK })
  keys = await seed(s.owner, s.config.encryptionKey, standin.url)
  owner = await s.signedIn('owner', { may_decide: true, name: 'Olive Owner' })
  node = await fakeNode(s.owner, s.config.encryptionKey)
})
afterAll(() => standin.close())

const overview = async (id: string) => (await owner.get(`/api/nodes/${id}/overview`)).body as Overview
const faults = async (id: string) => (await owner.post(`/api/nodes/${id}/faults`)).body as Faults
const groups = (o: Overview) => (o.failures.ok ? o.failures.value.groups.map((g) => g.reason_code) : o.failures.why)

describe('the stories of the made-up nodes', () => {
  test('Pine Dental: fine until the update, then the model is unreachable', async () => {
    const o = await overview('pine-dental-main')
    expect(groups(o)).toContain('model_unreachable')
    expect(o.timeline.lines[0]).toMatchObject({ what: 'Updated the node', before: '1.4.0', after: '1.4.1' })
    const f = await faults('pine-dental-main')
    expect(f.findings.map((x) => x.id)).toEqual(expect.arrayContaining(['check.model_provider', 'after.model_unreachable']))
    expect(f.findings[0]!.severity).toBe('critical')
  })
  test('Northwind Repairs: refusals rose after a tool was made stricter', async () => {
    const o = await overview('northwind-repairs-main')
    expect(o.answers).toMatchObject({ ok: true, value: { change: { state: 'compared', kind: 'tool', what: 'Made send_message of dispatch ask a person' } } })
    const { week, change } = o.answers.ok ? o.answers.value : ({} as never)
    for (const span of [week, change.state === 'compared' ? change.span : week]) {
      expect(['higher', 'much_higher']).toContain(span.rows.find((r) => r.metric === 'refusals')!.word)
      expect(span.rows.find((r) => r.metric === 'handovers')!.word).not.toBe('not_counted')
    }
    expect(['higher', 'much_higher']).toContain(change.state === 'compared' && change.span.rows.find((r) => r.metric === 'refused_claims')!.word)
    const tidy = await overview('tidy-homes-main')
    for (const metric of ['handovers', 'refused_claims', 'unconfirmed']) {
      expect(tidy.answers.ok && tidy.answers.value.week.rows.find((r) => r.metric === metric)!.word).toBe('not_counted')
    }
    expect((await faults('northwind-repairs-main')).findings.map((x) => x.id)).toEqual(expect.arrayContaining(['unusual.refusals', 'tools', 'read_only']))
  })
  test('Demo Shop, Tidy Homes, an old node and a switched off one', async () => {
    expect(groups(await overview('demo-shop-test'))).toContain('tool_unsure')
    expect((await faults('tidy-homes-main')).findings).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'pause.all', means: expect.stringContaining('at the client') })]))
    const old = await overview('old-mill-main')
    expect(old.limits).toEqual({ ok: false, why: 'unsupported' })
    expect(old.answers).toEqual({ ok: false, why: 'unsupported' })
    expect((await faults('old-mill-main')).not_checked).toContain('Limits')
    expect(groups(await overview('lakeside-legal-main'))).toBe('switched_off')
    expect((await faults('lakeside-legal-main')).findings.map((x) => x.id)).toEqual(['off'])
  })
  test('every made-up node’s answers pass the schemas', async () => {
    for (const id of Object.keys(keys)) {
      const o = await overview(id)
      for (const part of [o.failures, o.waiting, o.limits, o.answers, o.timeline.node]) expect(part.ok ? 'ok' : part.why, id).not.toBe('bad_answer')
      expect((await faults(id)).findings.map((f) => f.id), id).not.toContain('answer')
    }
  })
  test('runs by user and by request id', async () => {
    const runs = (query: string) => owner.get(`/api/nodes/harbor-books-main/runs?${query}`)
    const first = (await runs('limit=1')).body.runs[0]
    const full = (await owner.get(`/api/nodes/harbor-books-main/runs/${first.id}`)).body
    expect((await runs(`request_id=${full.request_id}`)).body.runs.map((r: any) => r.id)).toEqual([first.id])
    const users = (await runs(`user=${first.user_id}`)).body.runs
    expect(users.length).toBeGreaterThan(0)
    expect(users.every((r: any) => r.user_id === first.user_id)).toBe(true)
    expect((await runs(`user=${'x'.repeat(200)}`)).status).toBe(422)
  })
  test('the decisions switch: without it, deciding is refused at the preview', async () => {
    const preview = async (id: string) => {
      const run = (await owner.get(`/api/nodes/${id}/runs?status=waiting_for_approval`)).body.runs[0]
      const full = (await owner.get(`/api/nodes/${id}/runs/${run.id}`)).body
      return owner.post('/api/actions/preview', { action: { type: 'run.decide', node_id: id, run_id: run.id, approval_id: full.approval.id, approve: true } })
    }
    expect((await preview('old-mill-main')).body.code).toBe('decisions_off')
    const { body } = await preview('harbor-books-main')
    await passkeyUsed(s.owner, owner.hash, { action: body.id })
    expect((await owner.post(`/api/actions/${body.id}/confirm`, { reason: 'Asked for on a call' })).body.state).toBe('done')
  })
})

describe('the summary', () => {
  test('counts only, on record, and not for a viewer', async () => {
    const viewer = await s.signedIn('viewer')
    expect((await viewer.post('/api/nodes/pine-dental-main/summary')).status).toBe(403)
    expect((await s.stranger().post('/api/nodes/pine-dental-main/summary')).status).toBe(401)
    expect((await s.stranger().get('/api/nodes/pine-dental-main/overview')).status).toBe(401)
    const before = (await record(s.owner)).length

    const runs = (await owner.get('/api/nodes/pine-dental-main/runs?limit=100')).body.runs
    const { body, status: code } = await owner.post('/api/nodes/pine-dental-main/summary')
    expect(code).toBe(200)
    expect(body.text).toContain('the model provider not answering')
    for (const run of runs) expect(body.text).not.toContain(run.user_id)
    expect(body.text).not.toContain(MARK)
    expect(body.text).not.toContain('Olive')
    expect((await record(s.owner)).slice(before)).toMatchObject([{ kind: 'summary.made', node_id: 'pine-dental-main', person: 'Olive Owner', outcome: 'ok' }])
  })
  test('the timeline holds what Control did, once', async () => {
    const node_id = 'harbor-books-main'
    const shown = await owner.post('/api/actions/preview', { action: { type: 'agent.pause', node_id, agent: 'support' } })
    await owner.post(`/api/actions/${shown.body.id}/confirm`, { reason: 'Pausing while we look' })
    const lines = (await overview(node_id)).timeline.lines.filter((l) => l.reason === 'Pausing while we look')
    expect(lines).toHaveLength(1)
    expect((await owner.post(`/api/nodes/${node_id}/summary`)).body.text).toContain('We paused an assistant.')
  })
})

describe('a node that refuses, or is not there', () => {
  test('a wrong clock is said to be the cause', async () => {
    node.answers['GET /status'] = (_req: unknown, res: any) => res.status(401).set('Date', new Date(Date.now() + 600_000).toUTCString()).json({ error: 'no', code: 'wrong_pass' })
    expect((await faults(node.id)).findings).toMatchObject([{ id: 'clock' }])
    node.answers['GET /status'] = (_req: unknown, res: any) => res.status(401).json({ error: 'no', code: 'wrong_pass' })
    expect((await faults(node.id)).findings).toMatchObject([{ id: 'pass' }])
  })
  test('parts it does not have are said, and the rest is there', async () => {
    node.answers['GET /status'] = status()
    const o = await overview(node.id)
    expect(o.limits.ok).toBe(true)
    expect(o.failures).toEqual({ ok: false, why: 'not_found' })
    expect(o.timeline).toEqual({ lines: [], node: { ok: false, why: 'not_found' } })
    expect((await owner.get('/api/nodes/nothing/overview')).status).toBe(404)
  })
})
