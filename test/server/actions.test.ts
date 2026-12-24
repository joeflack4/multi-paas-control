import { randomUUID } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { settleActions } from '../../src/server/actions.ts'
import { checkRecord } from '../../src/server/record.ts'
import { agents, fakeNode, limits, passkeyUsed, record, refuse, RUN, run, server, status } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let node: Awaited<ReturnType<typeof fakeNode>>
let owner: Awaited<ReturnType<typeof s.signedIn>>, helper: typeof owner, viewer: typeof owner
beforeAll(async () => {
  s = await server({ client: { timeoutMs: 400 } })
  node = await fakeNode(s.owner, s.config.encryptionKey)
  owner = await s.signedIn('owner', { may_decide: true })
  helper = await s.signedIn('helper')
  viewer = await s.signedIn('viewer')
})
beforeEach(async () => {
  for (const key of Object.keys(node.answers)) delete node.answers[key]
  Object.assign(node.answers, { 'GET /status': status(), [`GET /runs/${RUN}`]: run(), 'GET /runs': { runs: [run()], next: null }, 'GET /agents': agents(), 'GET /limits': limits() })
  node.seen.length = 0
  // The brake has its own tests. Here, nobody made a change yet
  await s.owner.query(`UPDATE actions SET confirmed_at = confirmed_at - interval '1 hour'`)
})

const node_id = 'shop-main'
const stop = { type: 'run.stop', node_id, run_id: RUN }
const retry = { type: 'run.retry', node_id, run_id: RUN }
const tool = (tool: string, mode: string | null) => ({ type: 'tool.set', node_id, agent: 'support', tool, mode })
const limit = (value: number | null) => ({ type: 'limit.set', node_id, limit: 'usd_per_day', value })
const pause = (agent: string | null) => ({ type: 'agent.pause', node_id, agent })
const resume = (agent: string | null) => ({ type: 'agent.resume', node_id, agent })
const decide = (approve: boolean, approval_id = 'ap1') => ({ type: 'run.decide', node_id, run_id: RUN, approval_id, approve })
const waiting = run({ status: 'waiting_for_approval', approval: { id: 'ap1', tool: 'refund', title: 'Refund', arguments_chars: 9, evidence: [{ ok: false }, { ok: true }] } })
const paused = (...list: [agent: string | null, via: string][]) => status({ pauses: list.map(([agent, via]) => ({ agent, since: new Date().toISOString(), by: 'x', via, reason: null })) })

const preview = (who: typeof owner, action: unknown) => who.post('/api/actions/preview', { action })
const confirm = (who: typeof owner, id: string, reason = 'The client asked') => who.post(`/api/actions/${id}/confirm`, { reason })
/** With the passkey, if the preview asks for it. */
const both = async (who: typeof owner, action: unknown) => {
  const { body } = await preview(who, action)
  if (body.passkey) await passkeyUsed(s.owner, who.hash, { action: body.id })
  return confirm(who, body.id)
}
const lines = async (id: string) => (await record(s.owner)).filter((l) => l.action_id === id).map((l) => [l.kind, l.outcome])

test('preview shows, and changes nothing. Confirm does it, with a line before and one after', async () => {
  const { body } = await preview(helper, stop)
  expect(body).toMatchObject({ title: 'Stop this run', before: 'Working', after: 'Stopped', passkey: false })
  expect(node.changes()).toHaveLength(0)
  expect(await lines(body.id)).toEqual([])
  let during: unknown
  node.answers[`POST /runs/${RUN}/stop`] = async (_: any, res: any, json: any) => {
    during = await lines(body.id)
    res.json({ ok: true, action_id: json.action_id, result: { run: RUN, note: 'words of a user' } })
  }
  expect((await confirm(helper, body.id)).body).toEqual({ id: body.id, state: 'done', message: 'The node confirmed it.', result: { run: RUN } })
  expect(during).toEqual([['action.confirmed', 'started']])
  expect(await lines(body.id)).toEqual([['action.confirmed', 'started'], ['action.finished', 'ok']])
  expect(node.changes()).toMatchObject([{ body: { action_id: body.id }, claims: { sub: helper.id, reason: 'The client asked' } }])
})

describe('confirm is refused', () => {
  test('for somebody else, also an owner, and that is on record', async () => {
    const { body } = await preview(helper, stop)
    expect((await confirm(owner, body.id)).status).toBe(404)
    expect(await lines(body.id)).toEqual([['action.refused', 'refused']])
    expect((await confirm(helper, body.id)).body.state).toBe('done')
  })
  test('the second time, also at the same moment', async () => {
    const { body } = await preview(helper, stop)
    const answers = await Promise.all(Array.from({ length: 8 }, () => confirm(helper, body.id)))
    expect(answers.map((a) => a.status)).toEqual(Array(8).fill(200))
    expect(answers.filter((a) => a.body.message === 'The node confirmed it.')).toHaveLength(1)
    expect((await confirm(helper, body.id)).body).toMatchObject({ state: 'done', message: 'This was confirmed before, and it was done then.' })
    expect(node.changes()).toHaveLength(1)
  })
  test('after 5 minutes, without a reason, or for an unknown id', async () => {
    const { body } = await preview(helper, stop)
    expect((await confirm(helper, body.id, ' x ')).status).toBe(422)
    await s.owner.query('UPDATE actions SET expires_at = now() WHERE id = $1', [body.id])
    expect((await confirm(helper, body.id)).body.code).toBe('expired')
    expect((await confirm(helper, 'b'.repeat(32))).status).toBe(404)
    expect(node.changes()).toHaveLength(0)
  })
  test('when the role was lowered in between', async () => {
    const other = await s.signedIn('owner')
    const { body } = await preview(other, limit(5))
    await s.owner.query(`UPDATE people SET role = 'viewer' WHERE id = $1`, [other.id])
    expect((await confirm(other, body.id)).body.code).toBe('not_allowed')
    await s.owner.query(`UPDATE people SET role = 'owner' WHERE id = $1`, [other.id])
    expect((await confirm(other, body.id)).body.state).toBe('refused')
    expect(await lines(body.id)).toEqual([['action.refused', 'refused']])
    expect(node.changes()).toHaveLength(0)
  })
  test('for a risky one until the passkey was used for it', async () => {
    const { body } = await preview(owner, limit(12))
    expect(body.passkey).toBe(true)
    expect(await confirm(owner, body.id)).toMatchObject({ status: 403, body: { code: 'passkey_needed' } })
    expect(node.changes()).toHaveLength(0)
    await passkeyUsed(s.owner, owner.hash, { action: body.id })
    expect((await confirm(owner, body.id)).body.state).toBe('done')
  })
})

test('who may do what', async () => {
  const may = async (who: typeof owner, action: unknown) => (await preview(who, action)).body.code ?? 'yes'
  const table: [action: object, helper: string, owner: string][] = [
    [stop, 'yes', 'yes'], [pause(null), 'yes', 'yes'], [tool('mail', 'off'), 'yes', 'yes'], [tool('refund', 'off'), 'yes', 'yes'],
    [tool('refund', null), 'not_allowed', 'yes'], [limit(5), 'not_allowed', 'yes'], [limit(12), 'not_allowed', 'yes'], [retry, 'not_allowed', 'changed'], [resume(null), 'not_allowed', 'changed'],
  ]
  for (const [action, h, o] of table) {
    expect(await may(viewer, action), `viewer ${JSON.stringify(action)}`).toBe('not_allowed')
    expect(await may(helper, action), `helper ${JSON.stringify(action)}`).toBe(h)
    expect(await may(owner, action), `owner ${JSON.stringify(action)}`).toBe(o)
  }
  node.answers[`GET /runs/${RUN}`] = waiting
  expect(await may(helper, decide(false))).toBe('not_allowed')
  expect(await may(await s.signedIn('owner'), decide(true))).toBe('not_allowed')
  expect(await may(await s.signedIn('viewer', { may_decide: true }), decide(true))).toBe('not_allowed')
  expect(await may(await s.signedIn('helper', { may_decide: true }), decide(true))).toBe('yes')
})

test('what is sent for each kind', async () => {
  const sent = async (action: object) => {
    node.seen.length = 0
    const { body } = await both(owner, action)
    const [{ method, path, body: { action_id, ...rest } }] = node.changes() as [any]
    expect([body.state, action_id]).toEqual(['done', body.id])
    return [method, path.replace('/control/v1', ''), rest]
  }
  expect(await sent(tool('mail', 'off'))).toEqual(['PUT', '/agents/support/tools/mail', { mode: 'off', expected: 'ask' }])
  expect(await sent(tool('refund', null))).toEqual(['PUT', '/agents/support/tools/refund', { mode: null, expected: 'ask' }])
  expect(await sent(limit(12.5))).toEqual(['PUT', '/limits/usd_per_day', { value: 12.5, expected: 10 }])
  expect(await sent(pause('support'))).toEqual(['POST', '/pause', { agent: 'support' }])
  node.answers['GET /status'] = paused([null, 'control'])
  expect(await sent(resume(null))).toEqual(['POST', '/resume', { agent: null }])
  node.answers['GET /status'] = status()
  node.answers[`GET /runs/${RUN}`] = waiting
  expect(await sent(decide(true))).toEqual(['POST', `/runs/${RUN}/decision`, { approval_id: 'ap1', approve: true }])
  node.answers[`GET /runs/${RUN}`] = run({ status: 'failed', retry: { ok: true, why: null } })
  expect(await sent(retry)).toEqual(['POST', `/runs/${RUN}/retry`, {}])
})

test('a pause says how many working runs stop, and what happens to their users', async () => {
  const effects = async (action: object) => (await preview(owner, action)).body.effects.join('. ')
  node.answers['GET /status'] = status({ counts: { running: 3, waiting: 0, runs_24h: 8, failed_24h: 0, oldest_waiting_at: null } })
  expect(await effects(pause(null))).toMatch(/^3 working runs stop before their next step. Their users get no answer. New runs end at once, without an answer, until/)
  expect(await effects(pause('support'))).toMatch(/^1 working run stops/)
  expect(node.seen.at(-1)!.path).toBe('/control/v1/runs?status=running&agent=support&limit=100')
  node.answers['GET /runs'] = { runs: [run()], next: 'more' }
  expect(await effects(pause('support'))).toMatch(/^1\+ working runs stop/)
  node.answers['GET /runs'] = { runs: [], next: null }
  expect(await effects(pause('support'))).toMatch(/^No run is working right now/)
})

test('a tool that asks says what it means for the client\'s people', async () => {
  node.answers['GET /agents'] = { agents: [{ name: 'support', version: '1', paused: false, tools: [{ name: 'mail', title: 'Mail', changes: true, file_mode: 'on', mode: 'on' }] }] }
  const { body } = await preview(owner, tool('mail', 'ask'))
  expect(body.effects.join('. ')).toContain('Until somebody at the client approves it in their node\'s dashboard, the run waits and the user gets no answer')
  node.answers['PUT /agents/support/tools/mail'] = refuse(403, 'paused_by_client')
  expect((await confirm(owner, body.id)).body).toMatchObject({ state: 'refused', message: 'The client set this tool, so only the client can loosen it.' })
})

test('approving says what, and how many facts support it', async () => {
  node.answers[`GET /runs/${RUN}`] = run({ status: 'waiting_for_approval', approval: { id: 'ap1', tool: 'refund', title: 'Refund an order', arguments_chars: 9, evidence: [{ ok: true }, { ok: false }, { ok: true }] } })
  const { body } = await preview(owner, decide(true))
  expect(body.effects).toContain('Facts that support it: 2. Facts that don\'t: 1')
  expect(body.effects.slice(0, 2)).toEqual(['support does this step now, and then goes on', 'The node says about this step: “Refund an order”. Its tool: refund'])
  expect(body.warnings).toContain('1 of 3 facts don\'t support this step')
})

test('a limit says what it means now', async () => {
  const see = async (name: string, value: number, used: number | null, next: number) => {
    node.answers['GET /limits'] = { limits: [{ name, value, file_value: value, ceiling: 1000, used }] }
    const { body } = await preview(owner, { type: 'limit.set', node_id, limit: name, value: next })
    return body.code ?? [...body.effects.slice(1), ...body.warnings].join('. ')
  }
  expect(await see('usd_per_day', 10, 10, 20)).toBe('The limit is reached now. New runs start again at once. The client can spend more')
  expect(await see('usd_per_day', 10, 12, 11)).toContain('Still reached: $12 is used already')
  expect(await see('usd_per_day', 10, 6, 5)).toContain('$6 is used already, so runs will be refused right away')
  expect(await see('runs_per_minute', 30, 4, 2)).toContain('4 runs started in the last minute, so runs will be refused right away')
  expect(await see('runs_per_minute', 30, 4, 2.5)).toBe('invalid')
  const spent = (org_id: string, cost_usd: number) => run({ id: randomUUID().replaceAll('-', ''), org_id, cost_usd })
  node.answers['GET /runs'] = { runs: [spent('a', 0.3), spent('a', 0.3), spent('b', 0.55), spent('c', 0.5), spent('d', 0.1)], next: null }
  expect(await see('usd_per_day_per_company', 1, 0.6, 0.5)).toBe('3 companies are over this already today, so their new runs are refused until tomorrow (UTC). Some of the client\'s users are stopped right away')
  expect(await see('usd_per_day_per_company', 0.5, 0.6, 0.58)).toContain('2 companies stopped by this limit can start runs again at once. 1 company is over this already today')
  expect(node.seen.filter((x) => x.path.startsWith('/control/v1/runs?since=')).length).toBe(2)
})

test('preview says no when it can know', async () => {
  const code = async (action: object) => (await preview(owner, action)).body.code
  expect(await code(tool('mail', null))).toBe('changed')
  expect(await code({ ...tool('mail', 'ask'), tool: 'other' })).toBe('not_found')
  expect(await code(limit(51))).toBe('invalid')
  expect(await code(limit(-1))).toBe('invalid')
  expect(await code({ ...limit(5), limit: '../../pause' })).toBe('not_found')
  expect(await code({ ...stop, run_id: '../status' })).toBe('not_found')
  expect(await code({ ...stop, extra: 1 })).toBe('invalid')
  expect(await code(decide(true))).toBe('changed')
  node.answers[`GET /runs/${RUN}`] = waiting
  expect(await code(decide(true, 'ap2'))).toBe('changed')
  node.answers['GET /status'] = paused(['support', 'client'])
  expect((await preview(owner, decide(true))).body.error).toBe('The agent is paused. Resume it first.')
  node.answers[`GET /runs/${RUN}`] = run({ status: 'failed', retry: { ok: true, why: null } })
  expect((await preview(owner, retry)).body.error).toBe('The agent is paused. Resume it first.')
  node.answers[`GET /runs/${RUN}`] = run({ stopping: true })
  expect(await code(stop)).toBe('changed')
  node.answers[`GET /runs/${RUN}`] = run({ status: 'done' })
  expect(await code(stop)).toBe('changed')

  node.answers['GET /status'] = status({ can: ['runs'] })
  expect(await code(limit(5))).toBe('unsupported')
  node.answers['GET /status'] = status({ connection: { mode: 'read', text: false, since: null, by: null } })
  expect(await code(stop)).toBe('changes_off')
  expect(node.changes()).toHaveLength(0)
})

test('resume: only what Control paused', async () => {
  const see = async (action: object, ...list: Parameters<typeof paused>) => {
    node.answers['GET /status'] = paused(...list)
    const { body } = await preview(owner, action)
    return body.code ?? [body.after, body.warnings]
  }
  expect(await see(resume(null), [null, 'client'])).toBe('not_allowed')
  expect(await see(resume('support'), [null, 'client'])).toBe('not_allowed')
  expect(await see(resume('support'), [null, 'control'])).toBe('changed')
  expect(await see(resume(null), ['support', 'control'])).toEqual(['Working', []])
  expect(await see(resume(null), [null, 'control'], ['support', 'client'])).toEqual(['Working', ['The client paused support too, and that stays']])
  expect(await see(resume('support'), ['support', 'control'], [null, 'client'])).toEqual(['Still paused', ['The client paused all agents too, and that stays']])
  expect(await see(pause(null), [null, 'control'])).toBe('changed')
  expect((await see(pause(null), [null, 'client']))[1]).toContain('It\'s paused already. This adds a pause from Control, which stays when the other one ends')
  expect((await preview(owner, resume(null))).body).toEqual({ code: 'not_allowed', error: 'The client paused this, so only the client can resume it.' })
})

describe('when it goes wrong at the node', () => {
  const at = `POST /runs/${RUN}/stop`
  test('it changed in between: look again', async () => {
    const { body } = await preview(owner, tool('mail', 'off'))
    node.answers['PUT /agents/support/tools/mail'] = refuse(409, 'changed')
    expect(await confirm(owner, body.id)).toMatchObject({ status: 409, body: { code: 'changed' } })
    expect(await lines(body.id)).toEqual([['action.confirmed', 'started'], ['action.finished', 'refused']])
  })
  test('refused, in our words', async () => {
    for (const [status, code] of [[403, 'changes_off'], [409, 'wrong_state'], [401, 'wrong_pass']] as const) {
      const { body } = await preview(helper, stop)
      node.answers[at] = refuse(status, code)
      const answer = (await confirm(helper, body.id)).body
      expect(answer).toMatchObject({ state: 'refused', result: null })
      expect(answer.message).toMatch(/\.$/)
      expect(answer.message).not.toContain('words of the node')
    }
  })
  test.each([
    ['no answer in time', () => {}],
    ['cut off', (req: any) => req.socket.destroy()],
    ['a fault', refuse(503, 'node_fault')],
    ['nonsense', (_: any, res: any) => res.send('ok')],
    ['a redirect', (_: any, res: any) => res.redirect('/')],
    ['an answer about another action', (_: any, res: any) => res.json({ ok: true, action_id: 'c'.repeat(32), result: {} })],
  ])('%s: unsure, never failed', async (_name, answer) => {
    const { body } = await preview(helper, stop)
    node.answers[at] = answer
    expect((await confirm(helper, body.id)).body).toMatchObject({ state: 'unsure', result: null })
    expect(await lines(body.id)).toEqual([['action.confirmed', 'started'], ['action.finished', 'unsure']])
  })
  test('nobody there: failed for sure, nothing was sent', async () => {
    const { body } = await preview(helper, stop)
    await s.owner.query(`UPDATE nodes SET base_url = 'http://127.0.0.1:1'`)
    const answer = await confirm(helper, body.id)
    await s.owner.query('UPDATE nodes SET base_url = $1', [node.url])
    expect(answer).toMatchObject({ status: 502, body: { code: 'unreachable' } })
    expect((await confirm(helper, body.id)).body.state).toBe('refused')
    expect(await lines(body.id)).toEqual([['action.confirmed', 'started'], ['action.finished', 'failed']])
  })
  test('no line in the record, no change', async () => {
    const { body } = await preview(helper, stop)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await s.owner.query('REVOKE INSERT ON record FROM control_app')
    const answer = await confirm(helper, body.id)
    await s.owner.query('GRANT INSERT ON record TO control_app')
    vi.restoreAllMocks()
    expect(answer).toMatchObject({ status: 500, body: { error: 'Something went wrong in Control.', code: 'failed' } })
    expect(node.changes()).toHaveLength(0)
    expect((await confirm(helper, body.id)).body.state).toBe('done')
  })
  test('Control stopped in the middle: unsure after the next start', async () => {
    const { body } = await preview(helper, stop)
    await s.owner.query(`UPDATE actions SET state = 'running', reason = 'x y z', confirmed_at = now() - interval '3 minutes' WHERE id = $1`, [body.id])
    await settleActions(s.db)
    await settleActions(s.db)
    expect(await lines(body.id)).toEqual([['action.finished', 'unsure']])
  })
})

test('the record is still whole, and shows it all to a viewer', async () => {
  expect((await checkRecord(s.db)).ok).toBe(true)
  const { body } = await viewer.get(`/api/record?node=shop-main&kind=action&person=${helper.id}&limit=200`)
  expect(body.lines.length).toBeGreaterThan(10)
  expect(new Set(body.lines.map((l: any) => l.person))).toEqual(new Set(['Test helper']))
  expect(Object.keys(body.lines[0]).sort()).toEqual(['at', 'client_id', 'kind', 'n', 'node_id', 'node_label', 'outcome', 'person', 'reason', 'what'])
})
