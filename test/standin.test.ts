import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { z } from 'zod'
import { Agents, Changes, Check, Done, Limits, Metrics, NodeError, Run, RunText, Runs, Status } from '../src/shared/node-protocol.ts'
import { NODE_IDS, makeNode } from '../src/standin/data.ts'
import { checkPass } from '../src/standin/pass.ts'
import { startStandin } from '../src/standin/server.ts'
import { newId, standin } from './standin.helpers.ts'

interface Case { name: string; accept: boolean; method: string; path: string; body: string; use: string; token: string }
const file = JSON.parse(readFileSync('contract/control-passes.json', 'utf8')) as { keys: Record<string, string>; now: number; aud: string; cases: Case[] }

test.each(file.cases)('pass: $name', ({ accept, name: _, ...sent }) => {
  expect(checkPass({ keys: file.keys, aud: file.aud, now: file.now, ...sent }) !== null).toBe(accept)
})

/** The answer matches the schema, and has nothing the schema doesn't know. */
function match<T extends z.ZodType>(schema: T, answer: { status: number; body: unknown }): z.infer<T> {
  expect(answer.status).toBe(200)
  const parsed = schema.parse(answer.body)
  expect(parsed).toEqual(answer.body)
  return parsed
}
const refused = (answer: { status: number; body: unknown }, status: number, code: string) => {
  expect([answer.status, NodeError.parse(answer.body).code]).toEqual([status, code])
}
const range = () => `from=${new Date(Date.now() - 30 * 86_400_000).toISOString()}&to=${new Date().toISOString()}&bucket=day`

describe('the made-up data', () => {
  let s: Awaited<ReturnType<typeof standin>>
  beforeAll(async () => { s = await standin() })
  afterAll(() => s.server.close())

  test('is the same each time', () => {
    const now = Date.now()
    for (const id of NODE_IDS) {
      expect(makeNode(id, now).runs).toEqual(makeNode(id, now).runs)
      const n = makeNode(id, now).runs.length
      expect(n).toBeGreaterThanOrEqual(150)
      expect(n).toBeLessThanOrEqual(300)
    }
  })

  test.each(NODE_IDS.filter((id) => !['lakeside-legal-main', 'old-mill-main'].includes(id)))('%s answers as the protocol says', async (id) => {
    const status = match(Status, await s.get(id, 'status'))
    match(Agents, await s.get(id, 'agents'))
    match(Limits, await s.get(id, 'limits'))
    match(Changes, await s.get(id, 'changes'))
    match(Check, await s.get(id, 'check'))
    const metrics = match(Metrics, await s.get(id, `metrics?${range()}`))
    expect(metrics.points.length).toBeGreaterThanOrEqual(30)
    let cursor = '', seen: string[] = []
    do {
      const page = match(Runs, await s.get(id, `runs?limit=100${cursor}`))
      seen = seen.concat(page.runs.map((r) => r.id))
      cursor = page.next ? `&cursor=${page.next}` : ''
    } while (cursor)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.length).toBeGreaterThanOrEqual(150)
    for (const run of seen) {
      const line = match(Run, await s.get(id, `runs/${run}`))
      expect(line.cost_usd).toBeLessThanOrEqual(0.004)
    }
    expect(status.connection.mode).toBe(id === 'northwind-repairs-main' ? 'read' : 'full')
  })

  test('each node has its own trouble', async () => {
    const pine = match(Runs, await s.get('pine-dental-main', `runs?limit=100&since=${new Date(Date.now() - 2 * 3_600_000).toISOString()}`)).runs
    expect(pine.filter((r) => r.reason_code === 'model_unreachable').length / pine.length).toBeGreaterThan(0.7)
    const before = match(Runs, await s.get('pine-dental-main', `runs?limit=100&reason_code=model_unreachable&until=${new Date(Date.now() - 2 * 3_600_000).toISOString()}`))
    expect(before.runs).toEqual([])
    const north = match(Status, await s.get('northwind-repairs-main', 'status'))
    expect(north.today.usd / north.today.usd_limit).toBeGreaterThan(0.85)
    expect(north.today.usd).toBeLessThan(north.today.usd_limit)
    expect(match(Status, await s.get('harbor-books-main', 'status')).counts.waiting).toBeGreaterThanOrEqual(3)
    expect(match(Status, await s.get('tidy-homes-main', 'status')).pauses).toHaveLength(1)
    expect(match(Runs, await s.get('demo-shop-test', 'runs?reason_code=tool_unsure')).runs.length).toBeGreaterThanOrEqual(9)
    expect(match(Runs, await s.get('demo-shop-test', 'runs?reason_code=tool_failed')).runs).toEqual([])
  })

  test('the old node lacks things', async () => {
    const id = 'old-mill-main'
    const status = match(Status, await s.get(id, 'status'))
    for (const can of ['metrics', 'limits', 'set_limits', 'retry', 'text', 'check']) expect(status.can).not.toContain(can)
    const run = match(Runs, await s.get(id, 'runs')).runs[0]!.id
    for (const path of ['metrics', 'limits', 'check']) refused(await s.get(id, path), 404, 'unsupported')
    refused(await s.post(id, `runs/${run}/retry`, { action_id: newId() }), 404, 'unsupported')
    refused(await s.post(id, `runs/${run}/text`, {}, 'POST', 'text'), 404, 'unsupported')
    refused(await s.post(id, 'limits/usd_per_day', { action_id: newId(), value: 1, expected: 2 }, 'PUT'), 404, 'unsupported')
    match(Agents, await s.get(id, 'agents'))
    match(Changes, await s.get(id, 'changes'))
  })

  test('switched off tells nothing else, but only to a right pass', async () => {
    for (const path of ['status', 'runs', 'nothing-here']) {
      const answer = await s.get('lakeside-legal-main', path)
      refused(answer, 403, 'switched_off')
      expect(Object.keys(answer.body).sort()).toEqual(['code', 'error', 'since'])
    }
    refused(await s.send('lakeside-legal-main', 'GET', '/control/v1/status'), 401, 'wrong_pass')
    await s.helper('lakeside-legal-main', 'connection', { mode: 'full' })
    match(Status, await s.get('lakeside-legal-main', 'status'))
    match(Run, await s.get('lakeside-legal-main', `runs/${match(Runs, await s.get('lakeside-legal-main', 'runs')).runs[0]!.id}`))
  })

  test('reading only refuses changes', async () => {
    refused(await s.post('northwind-repairs-main', 'pause', { action_id: newId(), agent: null }), 403, 'changes_off')
  })

  test('a pass for another node, a used jti and the wrong use are refused', async () => {
    const path = '/control/v1/status'
    refused(await s.send('harbor-books-main', 'GET', path, '', s.pass('demo-shop-test', 'GET', path, '', 'read')), 401, 'wrong_pass')
    refused(await s.send('harbor-books-main', 'GET', path, '', s.pass('harbor-books-main', 'GET', path, '', 'change')), 401, 'wrong_pass')
    const read = s.pass('harbor-books-main', 'GET', path, '', 'read')
    expect((await s.send('harbor-books-main', 'GET', path, '', read)).status).toBe(200)
    expect((await s.send('harbor-books-main', 'GET', path, '', read)).status).toBe(200)
    const body = JSON.stringify({ action_id: newId(), agent: null })
    const change = s.pass('harbor-books-main', 'POST', '/control/v1/pause', body, 'change')
    expect((await s.send('harbor-books-main', 'POST', '/control/v1/pause', body, change)).status).toBe(200)
    refused(await s.send('harbor-books-main', 'POST', '/control/v1/pause', body, change), 401, 'wrong_pass')
    await s.helper('harbor-books-main', 'reset')
    refused(await s.send('harbor-books-main', 'POST', '/control/v1/pause', body, change), 401, 'wrong_pass')
  })

  test('a node without keys, an unknown node and unknown addresses are not there', async () => {
    refused(await s.get('nobody', 'status'), 404, 'not_found')
    refused(await s.get('harbor-books-main', 'nothing'), 404, 'unsupported')
    refused(await s.post('harbor-books-main', 'nothing'), 404, 'unsupported')
    refused(await s.get('harbor-books-main', `runs/${newId()}`), 404, 'not_found')
    refused(await s.get('harbor-books-main', 'runs?limit=101'), 422, 'invalid')
  })
})

describe('changes', () => {
  let s: Awaited<ReturnType<typeof standin>>
  const id = 'harbor-books-main'
  beforeAll(async () => { s = await standin() })
  afterAll(() => s.server.close())

  const run = async (run: string) => match(Run, await s.get(id, `runs/${run}`))
  const first = async (query: string) => match(Runs, await s.get(id, `runs?${query}`)).runs[0]!
  const newest = async () => match(Changes, await s.get(id, 'changes')).changes[0]!

  test('stop: a running run ends a moment later, and the same request again gets the first answer', async () => {
    const { id: target } = await first('status=running')
    const body = { action_id: newId() }
    const done = match(Done, await s.post(id, `runs/${target}/stop`, body))
    expect(await newest()).toMatchObject({ kind: 'run', by: 'Test Person', via: 'control', reason: 'Testing this' })
    expect(await run(target)).toMatchObject({ status: 'running', stopping: true })
    s.forward(2000)
    expect(await run(target)).toMatchObject({ status: 'stopped', stopping: false })
    expect(match(Done, await s.post(id, `runs/${target}/stop`, body))).toEqual(done)
    refused(await s.post(id, `runs/${target}/stop`, { action_id: newId() }), 409, 'wrong_state')
    refused(await s.post(id, 'pause', { action_id: body.action_id, agent: null }), 422, 'invalid')
    refused(await s.post(id, `runs/${newId()}/stop`, body), 422, 'invalid')
  })

  test('an action_id is not used up by an error', async () => {
    const action_id = newId()
    const set = () => s.post(id, 'limits/usd_per_day', { action_id, value: 3, expected: 2 }, 'PUT')
    match(Done, await s.post(id, 'limits/usd_per_day', { action_id: newId(), value: 4, expected: 2 }, 'PUT'))
    refused(await set(), 409, 'changed')
    match(Done, await s.post(id, 'limits/usd_per_day', { action_id: newId(), value: null, expected: 4 }, 'PUT'))
    match(Done, await set())
    match(Done, await s.post(id, 'limits/usd_per_day', { action_id: newId(), value: null, expected: 3 }, 'PUT'))
  })

  test('decision: the run goes on', async () => {
    const [yes, no] = match(Runs, await s.get(id, 'runs?status=waiting_for_approval')).runs
    refused(await s.post(id, `runs/${yes!.id}/decision`, { action_id: newId(), approval_id: 'other', approve: true }), 409, 'changed')
    for (const [target, approve] of [[yes!, true], [no!, false]] as const) {
      const { approval } = await run(target.id)
      match(Done, await s.post(id, `runs/${target.id}/decision`, { action_id: newId(), approval_id: approval!.id, approve }))
      s.forward(3000)
      const after = await run(target.id)
      expect(after).toMatchObject({ status: 'done', outcome: approve ? 'answered' : 'refused' })
      expect(after.steps.find((step) => step.via === 'control')).toMatchObject({ approved: approve, by: 'Test Person' })
      expect(after.steps.some((step) => step.kind === 'tool' && step.tool === approval!.tool)).toBe(approve)
    }
  })

  test('retry: only when no change can have been made', async () => {
    const { id: failed } = await s.helper(id, 'fail', { reason_code: 'model_error' })
    const done = match(Done, await s.post(id, `runs/${failed}/retry`, { action_id: newId() }))
    const next = done.result.run as string
    expect((await run(next)).status).toBe('running')
    s.forward(4000)
    expect((await run(next)).status).toBe('done')
    const { id: unsure } = await s.helper(id, 'fail', { reason_code: 'tool_unsure' })
    expect((await run(unsure)).retry.ok).toBe(false)
    refused(await s.post(id, `runs/${unsure}/retry`, { action_id: newId() }), 409, 'maybe_done')
    refused(await s.post(id, `runs/${next}/retry`, { action_id: newId() }), 409, 'wrong_state')
    const { id: again } = await s.helper(id, 'fail', { reason_code: 'model_error', agent: 'stock' })
    refused(await s.post(id, `runs/${again}/retry`, { action_id: newId() }), 409, 'paused')
    const { id: said } = await s.helper(id, 'fail', { reason_code: 'refused' })
    expect(await run(said)).toMatchObject({ status: 'done', outcome: 'refused', reason_code: null })
  })

  test('stopping just after an approval leaves it unsure', async () => {
    const waiting = await first('status=waiting_for_approval')
    const { approval } = await run(waiting.id)
    match(Done, await s.post(id, `runs/${waiting.id}/decision`, { action_id: newId(), approval_id: approval!.id, approve: true }))
    match(Done, await s.post(id, `runs/${waiting.id}/stop`, { action_id: newId() }))
    s.forward(2000)
    refused(await s.post(id, `runs/${waiting.id}/retry`, { action_id: newId() }), 409, 'maybe_done')
  })

  test('pause and resume', async () => {
    const pauses = async (node = id) => match(Status, await s.get(node, 'status')).pauses.map((p) => [p.agent, p.via])
    const send = (what: string, agent: string | null, node = id) => s.post(node, what, { action_id: newId(), agent })
    expect(await pauses()).toEqual([['stock', 'control']])
    match(Done, await send('pause', null))
    refused(await send('resume', 'support'), 409, 'wrong_state')
    match(Done, await send('resume', null))
    expect((await newest()).kind).toBe('resume')
    expect(await pauses()).toEqual([])
    refused(await send('pause', 'nobody'), 404, 'not_found')

    const tidy = 'tidy-homes-main'
    refused(await send('resume', null, tidy), 403, 'paused_by_client')
    refused(await send('resume', 'bookings', tidy), 403, 'paused_by_client')
    // Control's own pause on top of the client's can be taken away again, and the client's stays
    match(Done, await send('pause', null, tidy))
    expect(match(Done, await send('resume', null, tidy)).result).toEqual({ agent: null, paused: true })
    expect(await pauses(tidy)).toEqual([[null, 'client']])
  })

  test('a pause stops working runs, ends new ones at once, and holds waiting ones', async () => {
    await s.helper(id, 'reset')
    const working = await first('status=running')
    const waiting = await first('status=waiting_for_approval')
    const { approval } = await run(waiting.id)
    match(Done, await s.post(id, 'pause', { action_id: newId(), agent: null }))
    expect(await run(working.id)).toMatchObject({ status: 'running', stopping: true })
    s.forward(2000)
    expect(await run(working.id)).toMatchObject({ status: 'stopped', reason_code: 'paused', stopping: false })
    expect((await run(waiting.id)).status).toBe('waiting_for_approval')
    refused(await s.post(id, `runs/${waiting.id}/decision`, { action_id: newId(), approval_id: approval!.id, approve: true }), 409, 'paused')
    const { id: fresh } = await s.helper(id, 'fail', { reason_code: 'model_error' })
    expect(await run(fresh)).toMatchObject({ status: 'stopped', reason_code: 'paused', cost_usd: 0 })
    refused(await s.post(id, `runs/${fresh}/retry`, { action_id: newId() }), 409, 'paused')
    match(Done, await s.post(id, 'resume', { action_id: newId(), agent: null }))
  })

  test('changes come in pages', async () => {
    for (let i = 0; i < 110; i++) for (const what of ['pause', 'resume']) await s.post(id, what, { action_id: newId(), agent: 'support' })
    const first = match(Changes, await s.get(id, 'changes'))
    expect(first.changes).toHaveLength(200)
    await s.post(id, 'pause', { action_id: newId(), agent: 'support' })
    const rest = match(Changes, await s.get(id, `changes?cursor=${first.next}`))
    expect(rest.next).toBeNull()
    expect(rest.changes.length).toBeGreaterThan(20)
    expect(new Set([...first.changes, ...rest.changes].map((c) => c.id)).size).toBe(200 + rest.changes.length)
    refused(await s.get(id, 'changes?cursor=nothing'), 422, 'invalid')
  })

  test('tools: never looser than the file, and expected is checked', async () => {
    const set = (tool: string, mode: string | null, expected: string) => s.post(id, `agents/support/tools/${tool}`, { action_id: newId(), mode, expected }, 'PUT')
    refused(await set('refund_order', 'off', 'on'), 409, 'changed')
    match(Done, await set('refund_order', 'off', 'ask'))
    match(Done, await set('refund_order', null, 'off'))
    match(Done, await set('find_order', 'ask', 'on'))
    match(Done, await set('find_order', null, 'ask'))
    refused(await set('send_email', 'on', 'ask'), 422, 'invalid')
  })

  test('limits: not above the ceiling, and expected is checked', async () => {
    const set = (value: number | null, expected: number) => s.post(id, 'limits/usd_per_day', { action_id: newId(), value, expected }, 'PUT')
    refused(await set(3, 1), 409, 'changed')
    refused(await set(11, 2), 422, 'above_ceiling')
    match(Done, await set(10, 2))
    match(Done, await set(null, 10))
    expect(await newest()).toMatchObject({ kind: 'limit', before: '10', after: '2' })
    refused(await s.post(id, 'limits/usd_per_day', { action_id: newId(), value: 1, expected: 2, extra: 1 }, 'PUT'), 422, 'invalid')
  })

  test('a look at text needs text allowed, and is written down', async () => {
    const target = await first('limit=1')
    refused(await s.post(id, `runs/${target.id}/text`, {}, 'POST', 'text'), 403, 'text_off')
    await s.helper(id, 'connection', { mode: 'full', text: true })
    match(RunText, await s.post(id, `runs/${target.id}/text`, {}, 'POST', 'text'))
    expect(await newest()).toMatchObject({ kind: 'text', by: 'Test Person', reason: 'Testing this' })
  })
})

test('without text: no other answer has any of it', async () => {
  const mark = 'zebrafinch'
  const s = await standin({ textMark: mark })
  const id = 'demo-shop-test'
  const answers: unknown[] = []
  const keep = async (answer: Promise<{ status: number; body: unknown }>) => { const a = await answer; answers.push(a.body); return a }
  const texts: z.infer<typeof RunText>[] = []
  try {
    const list = async (query: string) => match(Runs, await keep(s.get(id, `runs?${query}`))).runs
    const [running] = await list('status=running')
    const [waiting] = await list('status=waiting_for_approval')
    const [unsure] = await list('reason_code=tool_unsure')
    for (const target of [running!, waiting!, unsure!]) texts.push(match(RunText, await s.post(id, `runs/${target.id}/text`, {}, 'POST', 'text')))
    const approval = match(Run, await keep(s.get(id, `runs/${waiting!.id}`))).approval!
    await keep(s.post(id, `runs/${waiting!.id}/decision`, { action_id: newId(), approval_id: approval.id, approve: true }))
    await keep(s.post(id, `runs/${running!.id}/stop`, { action_id: newId() }))
    const failed = await s.helper(id, 'fail', { reason_code: 'model_error' })
    await keep(s.post(id, `runs/${failed.id}/retry`, { action_id: newId() }))
    await keep(s.post(id, `runs/${unsure!.id}/retry`, { action_id: newId() }))
    await keep(s.post(id, `runs/${unsure!.id}/stop`, { action_id: newId() }))
    s.forward(5000) // The approved run ends before the pause would stop it
    await keep(s.post(id, 'pause', { action_id: newId(), agent: null }))
    await keep(s.post(id, 'resume', { action_id: newId(), agent: null }))
    await keep(s.post(id, 'agents/support/tools/refund_order', { action_id: newId(), mode: 'off', expected: 'ask' }, 'PUT'))
    await keep(s.post(id, 'limits/usd_per_day', { action_id: newId(), value: 3, expected: 2 }, 'PUT'))
    s.forward(10_000)
    for (const path of ['status', 'agents', 'limits', 'changes', 'check', `metrics?${range()}`]) await keep(s.get(id, path))
    let cursor = ''
    do {
      const page = match(Runs, await keep(s.get(id, `runs?limit=100${cursor}`)))
      for (const line of page.runs) await keep(s.get(id, `runs/${line.id}`))
      cursor = page.next ? `&cursor=${page.next}` : ''
    } while (cursor)

    expect(answers.length).toBeGreaterThan(150)
    expect(JSON.stringify(answers)).not.toContain(mark)

    // And the mark really is in every text field
    const marked = (value: unknown) => expect(JSON.stringify(value)).toContain(mark)
    for (const t of texts) {
      marked(t.message)
      for (const step of t.steps) for (const value of [step.text, step.arguments, step.result]) if (value !== null) marked(value)
      if (t.approval) { marked(t.approval.arguments); for (const e of t.approval.evidence) { marked(e.check); marked(e.detail) } }
    }
    const after = match(RunText, await s.post(id, `runs/${waiting!.id}/text`, {}, 'POST', 'text'))
    marked(after.answer)
    marked(match(RunText, await s.post(id, `runs/${unsure!.id}/text`, {}, 'POST', 'text')).reason)
  } finally {
    await s.server.close()
  }
})

describe('test helpers and keys', () => {
  test('down, slow, sleep, reset', async () => {
    const s = await standin({ wakeMs: 300 })
    const timed = async (node: string) => { const from = Date.now(); await s.get(node, 'status'); return Date.now() - from }
    expect(await timed('tidy-homes-main')).toBeGreaterThanOrEqual(290)
    expect(await timed('tidy-homes-main')).toBeLessThan(250)
    s.forward(61_000)
    expect(await timed('tidy-homes-main')).toBeGreaterThanOrEqual(290)
    await s.helper('demo-shop-test', 'slow', { ms: 200 })
    expect(await timed('demo-shop-test')).toBeGreaterThanOrEqual(190)
    await s.helper('demo-shop-test', 'down', { mode: 'drop' })
    await expect(s.get('demo-shop-test', 'status')).rejects.toThrow()
    await s.helper('demo-shop-test', 'down', { mode: '503' })
    expect((await fetch(`${s.server.url}/demo-shop-test/control/v1/status`)).status).toBe(503)
    await s.helper('demo-shop-test', 'reset')
    expect((await s.get('demo-shop-test', 'status')).status).toBe(200)
    const web = await fetch(`${s.server.url}/_test/demo-shop-test/reset`, { method: 'POST', headers: { origin: 'https://example.com' } })
    expect(web.status).toBe(404)
    await s.server.close()
  })

  test('the key file is read again when it changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'standin-'))
    const path = join(dir, 'keys.json')
    const server = await startStandin({ port: 0, keys: path })
    const get = async () => (await fetch(`${server.url}/demo-shop-test/control/v1/status`)).status
    expect(await get()).toBe(404)
    writeFileSync(path, JSON.stringify({ 'demo-shop-test': { a: file.keys.k1 } }))
    expect(await get()).toBe(401)
    writeFileSync(path, JSON.stringify({}))
    expect(await get()).toBe(404)
    await server.close()
    rmSync(dir, { recursive: true })
  })
})

test('what the client sees: changed all or none, and said in the changes', async () => {
  const s = await standin()
  const node = 'harbor-books-main'
  const read = async () => (await s.get(node, 'view')).body
  const shown = async () => Object.fromEntries((await read()).parts.map((p: any) => [p.id, p.shown]))
  const put = (parts: object, expected: object) => s.post(node, 'view', { action_id: newId(), parts, expected }, 'PUT')
  expect(await shown()).toEqual({ cost_total: false, cost_run: false, cost_parts: false, tokens: false, limit: false, cost_evals: false, models: true })
  refused(await put({ cost_total: true, models: false }, { cost_total: false, models: false }), 409, 'changed')
  refused(await put({ cost_total: true, nothing: true }, { cost_total: false, nothing: false }), 422, 'invalid')
  refused(await put({ cost_total: true }, { models: true }), 422, 'invalid')
  expect((await shown()).cost_total).toBe(false)
  expect((await put({ cost_total: true, models: false }, { cost_total: false, models: true })).status).toBe(200)
  expect(await read()).toMatchObject({ by: 'Test Person', via: 'control' })
  expect((await s.get(node, 'changes')).body.changes[0]).toMatchObject({ kind: 'other', what: 'Changed what the client sees. Shown: cost in total and by day. Hidden: names of models' })
  expect((await put({ models: null }, { models: false })).body.result.parts.models).toBe(true)
  refused(await s.get('old-mill-main', 'view'), 404, 'unsupported')
  await s.server.close()
})
