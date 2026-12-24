/** The parts of a call that work without asking anything: faults, what is unusual, the summary, times. */
import { describe, expect, test } from 'vitest'
import { findFaults, type Gathered } from '../src/server/faults.ts'
import { summaryText } from '../src/server/summary.ts'
import { answers, unusual } from '../src/server/unusual.ts'
import type { Change, Metrics, Status } from '../src/shared/node-protocol.ts'
import { unusualWords } from '../src/shared/unusual.ts'
import { fromLocal, pasted } from '../src/web/data/zone.ts'
import { roundUp } from '../src/web/ui/Chart.tsx'

const HOUR = 3600_000
const now = Date.parse('2026-12-23T12:00:00.000Z')
const ago = (hours: number) => new Date(now - hours * HOUR).toISOString()

const status = (more: Partial<Status> = {}): Status => ({
  protocol: 1, node: 'shop-main', version: '1.0', commit: null, started_at: ago(200), deployed_at: null, now: ago(0),
  services: [{ name: 'agents', kind: 'multipaas', health: 'healthy', detail: null }], connection: { mode: 'full', text: false, since: null, by: null },
  can: ['check', 'metrics', 'limits', 'retry', 'text'], pauses: [], counts: { running: 0, waiting: 0, runs_24h: 20, failed_24h: 0, oldest_waiting_at: null, last_run_at: ago(0.1) },
  today: { usd: 1, usd_limit: 10 }, model: 'm', ...more,
})
const gathered = (more: Partial<Gathered> = {}, s: Partial<Status> = {}): Gathered => ({
  status: { ok: true, value: status(s) }, check: null, agents: null, limits: null, failures: null, waiting: null, changes: null, unusual: null, usualRuns: null, ...more,
})
const ids = (g: Gathered) => findFaults(g, now).map((f) => f.id)
const change = (kind: Change['kind'], hours: number): Change => ({ id: kind, at: ago(hours), kind, by: 'user_9', via: 'client', what: `A ${kind}`, before: null, after: null, reason: 'Secret reason' })
const group = (count: number, began: number, reason_code = 'model_unreachable') => ({ reason_code, count, began_at: ago(began), latest_at: ago(0.1), latest_run: 'a'.repeat(32) })

describe('find the fault', () => {
  test('a healthy node has no findings', () => expect(ids(gathered())).toEqual([]))

  test('a node that gives no status: only why', () => {
    const not = (code: 'unreachable' | 'wrong_pass' | 'switched_off' | 'node_fault' | 'not_found' | 'bad_answer', skewMs?: number) =>
      findFaults(gathered({ status: { ok: false, code, since: null, skewMs }, failures: { groups: [group(9, 1)], total: 9 } }), now)
    expect(not('unreachable').map((f) => f.id)).toEqual(['unreachable'])
    expect(not('switched_off').map((f) => f.id)).toEqual(['off'])
    expect(not('node_fault').map((f) => f.id)).toEqual(['fault'])
    expect(not('not_found').map((f) => f.id)).toEqual(['setup'])
    expect(not('bad_answer').map((f) => f.id)).toEqual(['answer'])
    expect(not('wrong_pass', 500).map((f) => f.id)).toEqual(['pass'])
    expect(not('wrong_pass').map((f) => f.id)).toEqual(['pass'])
    expect(not('wrong_pass', 120_000)[0]).toMatchObject({ id: 'clock', means: expect.stringContaining('120 seconds ahead of ours') })
    expect(not('wrong_pass', -90_000)[0]!.means).toContain('90 seconds behind ours')
  })

  test('the node’s own check says it, or else its services', () => {
    const services = [{ name: 'agents', kind: 'multipaas', health: 'unhealthy' as const, detail: 'No model' }]
    expect(ids(gathered({}, { services }))).toEqual(['service.agents'])
    const check = { checks: [{ name: 'model_provider', ok: false, detail: 'No answer', ms: 20000 }, { name: 'database', ok: true, detail: 'Fine', ms: 1 }, { name: 'clock', ok: null, detail: 'Unknown', ms: null }] }
    expect(ids(gathered({ check }, { services }))).toEqual(['check.model_provider'])
  })

  test('limits reached or near, also for a node that can’t list them', () => {
    expect(findFaults(gathered({}, { today: { usd: 10, usd_limit: 10 } }), now)[0]).toMatchObject({ id: 'limit.usd_per_day', severity: 'critical' })
    expect(findFaults(gathered({}, { today: { usd: 8, usd_limit: 10 } }), now)[0]).toMatchObject({ severity: 'warning' })
    const limits = [{ name: 'runs_per_minute' as const, value: 30, used: 30, file_value: 30, ceiling: 60 }, { name: 'usd_per_run' as const, value: 1, used: null, file_value: 1, ceiling: 2 }]
    expect(ids(gathered({ limits }))).toEqual(['limit.runs_per_minute'])
  })

  test('pauses and who made them, stricter tools, old approvals, read only, an old version', () => {
    const found = findFaults(gathered({
      agents: { agents: [{ name: 'support', version: '1', paused: false, tools: [{ name: 'mail', title: 'Mail', changes: true, file_mode: 'on', mode: 'off' }, { name: 'find', title: 'Find', changes: false, file_mode: 'on', mode: 'on' }] }] },
      waiting: [{ id: 'a'.repeat(32), agent: 'support', tool: 'mail', since: ago(3) }, { id: 'b'.repeat(32), agent: 'support', tool: 'mail', since: ago(0.2) }],
    }, {
      pauses: [{ agent: null, since: ago(5), by: 'user_9', via: 'client', reason: 'Holiday' }], connection: { mode: 'read', text: false, since: ago(100), by: 'user_9' }, can: ['metrics', 'limits', 'retry', 'text'],
    }), now)
    expect(found.map((f) => f.id)).toEqual(['pause.all', 'tools', 'waiting', 'read_only', 'old'])
    expect(found[0]).toMatchObject({ severity: 'critical', means: expect.stringContaining('by user_9 at the client'), next: expect.stringContaining('Only they') })
    expect(found[1]!.means).toContain('support: mail is off')
    expect(found[2]!.title).toBe('1 run has waited long for a person')
    expect(found[4]!.means).toContain('test itself')
  })

  test('many failures for one reason, and failures right after a change', () => {
    const failures = { groups: [group(9, 1.9), group(2, 1, 'tool_failed'), group(4, 20, 'tool_unsure')], total: 15 }
    const found = findFaults(gathered({ failures, changes: [change('version', 2)] }), now)
    expect(found.map((f) => f.id)).toEqual(['after.model_unreachable', 'failures.tool_unsure'])
    expect(found[0]).toMatchObject({ severity: 'critical', title: 'Failures began right after an update', to: 'runs?status=failed&reason_code=model_unreachable&time=24h' })
    // A change long before is not the cause
    expect(ids(gathered({ failures, changes: [change('version', 8)] }))).toEqual(['failures.model_unreachable', 'failures.tool_unsure'])
  })

  test('silence and refused requests', () => {
    const quiet = { counts: { ...status().counts, last_run_at: ago(30) } }
    expect(ids(gathered({}, quiet))).toEqual(['silent'])
    expect(ids(gathered({ usualRuns: 2 }, quiet))).toEqual([])
    expect(ids(gathered({ usualRuns: 100 }, { counts: { ...status().counts, last_run_at: ago(7) } }))).toEqual(['silent'])
    expect(ids(gathered({}, { counts: { ...status().counts, last_run_at: null } }))).toEqual([])
    const refused = findFaults(gathered({}, { app_refused_24h: { wrong_key: 6, too_many: 1, invalid: 0 } }), now)
    expect(refused[0]).toMatchObject({ id: 'refused', severity: 'critical', means: expect.stringContaining('6 with a wrong key, 1 as too many') })
    expect(ids(gathered({}, { app_refused_24h: { wrong_key: 1, too_many: 1, invalid: 0 } }))).toEqual([])
  })

  test('a rise in failures isn’t said twice', () => {
    const unusual = [{ metric: 'failures' as const, before: 0.05, after: 0.9, since: null }]
    expect(ids(gathered({ unusual }))).toEqual(['unusual.failures'])
    expect(ids(gathered({ unusual, failures: { groups: [group(9, 1)], total: 9 } }))).toEqual(['failures.model_unreachable'])
  })

  test('worst first', () => {
    const found = findFaults(gathered({ unusual: [{ metric: 'p50', before: 2, after: 9, since: null }] }, { today: { usd: 11, usd_limit: 10 }, connection: { mode: 'read', text: false, since: null, by: null } }), now)
    expect(found.map((f) => f.severity)).toEqual(['critical', 'info', 'info'])
  })
})

/** 14 days by the hour, two runs an hour. */
function points(of: (hoursAgo: number) => Partial<Metrics['points'][number]> = () => ({})): Metrics['points'] {
  return Array.from({ length: 14 * 24 }, (_, i) => {
    const hours = 14 * 24 - i
    return { at: ago(hours), done: 2, refused: 0, failed: 0, stopped: 0, cost_usd: 0.002, tokens_in: 1, tokens_out: 1, seconds_p50: 3, seconds_p95: 6, tool_calls: 1, tool_failures: 0, ...of(hours) }
  })
}

describe('what is unusual', () => {
  test('nothing when nothing changed, and nothing from too few runs', () => {
    expect(unusual(points(), [change('tool', 26)], now)).toEqual([])
    expect(unusual(points((h) => ({ done: h === 1 ? 2 : 0, refused: h === 1 ? 2 : 0 })), [], now)).toEqual([])
  })

  test('refusals since a change, said once', () => {
    const found = unusual(points((h) => ({ refused: h <= 26 && h % 2 ? 1 : 0 })), [change('tool', 26), change('pause', 1)], now)
    expect(found).toEqual([{ metric: 'refusals', before: 0, after: 0.25, since: { at: ago(26), kind: 'tool' } }])
    expect(unusualWords(found![0]!, () => '10:05')).toBe('Refusals went from 0% to 25% since the tool change at 10:05')
  })

  test('failures, time and cost against the week before', () => {
    const found = unusual(points((h) => (h <= 168 ? { done: 1, failed: 1, seconds_p50: 9, seconds_p95: 30, cost_usd: 0.01 } : {})), [], now)
    expect(found!.map((u) => u.metric)).toEqual(['failures', 'p50', 'p95', 'cost'])
    expect(found!.every((u) => u.since === null)).toBe(true)
  })

  test('unconfirmed work only where the node counts it', () => {
    expect(unusual(points((h) => ({ unconfirmed: h <= 168 ? 1 : 0 })), [], now)!.map((u) => u.metric)).toEqual(['unconfirmed'])
    expect(unusual(points(), [], now)).toEqual([])
  })
})

describe('wrong answers against the week before, and since the last change', () => {
  const of = (p: Metrics['points'], changes = [] as ReturnType<typeof change>[], completeFrom?: string) => answers(p, { ok: true, value: changes }, now, completeFrom)
  const row = (span: ReturnType<typeof of>['week'], metric: string) => span.rows.find((r) => r.metric === metric)!
  const since = (a: ReturnType<typeof of>) => (a.change.state === 'compared' ? a.change.span : null)!

  test('empty weeks and no runs: too few to say, and no number made up', () => {
    for (const p of [[], points(() => ({ done: 0, cost_usd: 0, seconds_p50: null, seconds_p95: null }))]) {
      const { week, change: c } = of(p)
      expect(c).toEqual({ state: 'none' })
      expect(week.runs).toEqual({ now: 0, before: 0 })
      for (const r of week.rows) expect(r).toMatchObject({ now: null, before: null, word: ['handovers', 'unconfirmed', 'refused_claims'].includes(r.metric) ? 'not_counted' : 'too_few' })
    }
    // Runs this week only
    const { week } = of(points((h) => (h > 168 ? { done: 0, cost_usd: 0, seconds_p50: null, seconds_p95: null } : {})))
    expect(row(week, 'cost')).toMatchObject({ now: expect.closeTo(0.001, 6), before: null, word: 'too_few' })
  })

  test('each number for each run, with a word for the difference', () => {
    const { week } = of(points((h) => (h <= 168 ? { done: 2, refused: 1, seconds_p50: 9, seconds_p95: 30, cost_usd: 0.01, unconfirmed: 0 } : { unconfirmed: 0 })))
    expect(week.runs).toEqual({ now: 336, before: 336 })
    expect(row(week, 'refusals')).toEqual({ metric: 'refusals', now: 50, before: 0, word: 'much_higher' })
    expect(row(week, 'unconfirmed')).toMatchObject({ now: 0, before: 0, word: 'same' })
    expect(row(week, 'p50')).toMatchObject({ now: 9, before: 3, word: 'much_higher' })
    expect(row(week, 'p95')).toMatchObject({ now: 30, before: 6, word: 'much_higher' })
    expect(row(week, 'cost')).toMatchObject({ now: expect.closeTo(0.005, 6), before: expect.closeTo(0.001, 6), word: 'much_higher' })
    expect(row(week, 'failures').word).toBe('same')
  })

  test('small differences are about the same, and falls are said too', () => {
    const { week } = of(points((h) => (h <= 168 ? { cost_usd: 0.0022, seconds_p50: 3.5 } : { refused: 1 })))
    expect(row(week, 'cost').word).toBe('same')
    expect(row(week, 'p50').word).toBe('same')
    expect(row(week, 'refusals')).toMatchObject({ now: 0, before: 50, word: 'much_lower' })
  })

  test('one or two runs more are not called higher', () => {
    const { week } = of(points((h) => ({ done: h % 12 === 0 ? 2 : 0, failed: 0, refused: h === 12 || h === 24 ? 1 : 0 })))
    expect(week.done).toEqual({ now: 28, before: 28 })
    expect(row(week, 'refusals')).toMatchObject({ before: 0, word: 'same' })
  })

  test.each([['handovers', 'handed_over'], ['refused_claims', 'refused_claims'], ['unconfirmed', 'unconfirmed']] as const)('%s: a share of the finished runs, and not counted only if no hour has it', (metric, field) => {
    expect(row(of(points()).week, metric)).toEqual({ metric, now: null, before: null, word: 'not_counted' })
    expect(row(of(points((h) => ({ [field]: h <= 168 ? 1 : 0 }))).week, metric)).toEqual({ metric, now: 50, before: 0, word: 'much_higher' })
    // Every second hour has it: the rate is of those hours' runs, not of all
    expect(row(of(points((h) => (h % 2 ? { [field]: 1 } : {}))).week, metric)).toEqual({ metric, now: 50, before: 50, word: 'same' })
    // Only one side has it: nothing to compare with, but the node does count it
    expect(row(of(points((h) => (h <= 168 ? { [field]: 1 } : {}))).week, metric)).toEqual({ metric, now: 50, before: null, word: 'too_few' })
    expect(row(of(points((h) => (h > 168 ? { [field]: 1 } : {}))).week, metric)).toEqual({ metric, now: null, before: 50, word: 'too_few' })
    // So few hours have it that they say nothing
    expect(row(of(points((h) => (h % 40 === 1 ? { [field]: 1 } : {}))).week, metric).word).toBe('too_few')
  })

  test('runs left out of the older side: no comparison, and this week is still shown', () => {
    const { week } = of(points((h) => (h > 200 ? { done: 1, refused: 1 } : {})), [], ago(200))
    expect(week.left_out).toBe('before')
    expect(week.done).toEqual({ now: 336, before: 0 })
    expect(row(week, 'refusals')).toEqual({ metric: 'refusals', now: 0, before: null, word: 'left_out' })
    expect(row(week, 'cost')).toMatchObject({ now: expect.closeTo(0.001, 6), before: null, word: 'left_out' })
    expect(row(week, 'handovers').word).toBe('not_counted')
  })

  test('runs left out of both sides, and a complete_from after the last hour: no rows and no numbers', () => {
    for (const from of [ago(100), ago(-5)]) {
      const { week } = of(points(), [], from)
      expect(week).toMatchObject({ left_out: 'both', rows: [] })
    }
    expect(of(points(), [], ago(-5)).week.runs).toEqual({ now: 0, before: 0 })
  })

  test('complete_from hides only what reaches before it: a short stretch since a change can still be compared', () => {
    const found = of(points(), [change('tool', 24)], ago(100))
    expect(found.week.left_out).toBe('both')
    expect(since(found).left_out).toBeUndefined()
    expect(since(found).runs).toEqual({ now: 48, before: 48 })
    expect(since(of(points(), [change('tool', 60)], ago(100))).left_out).toBe('before')
    // Older than the numbers: nothing is left out
    expect(of(points(), [], ago(400)).week.left_out).toBeUndefined()
  })

  test('“Find the fault” and the summary keep to it too', () => {
    // Before the cut there are fewer runs and no failures, which would look like a rise
    const cut = points((h) => (h > 168 ? { done: 1 } : { done: 1, failed: 1 }))
    expect(unusual(cut, [], now)!.map((u) => u.metric)).toEqual(['failures'])
    expect(unusual(cut, [], now, ago(250))).toBeNull()
    expect(unusual(cut, [], now, ago(-5))).toBeNull()
    const risen = points((h) => ({ refused: h <= 24 ? 1 : 0 }))
    expect(unusual(risen, [change('tool', 24)], now, ago(100))).toMatchObject([{ metric: 'refusals', before: 0, since: { kind: 'tool' } }])
    expect(unusual(risen, [change('tool', 24)], now, ago(40))).toBeNull()
  })

  test('a change 2 days ago is compared with the 2 days before it', () => {
    // A rise long before the change is in neither side
    const found = of(points((h) => ({ refused: h <= 48 ? 1 : h > 96 ? 2 : 0 })), [change('tool', 48)])
    expect(found.change).toMatchObject({ state: 'compared', kind: 'tool', at: ago(48) })
    expect(since(found).runs).toEqual({ now: 96, before: 96 })
    expect(row(since(found), 'refusals')).toMatchObject({ now: 50, before: 0, word: 'much_higher' })
  })

  test('hours that hold both sides of an edge count to neither', () => {
    // The change is in the middle of an hour: that hour is left out on both sides
    const found = of(points(), [change('version', 47.5)])
    expect(since(found).runs).toEqual({ now: 94, before: 94 })
    // Hours that start half an hour off: one holds the edge of the week
    const shifted = points().map((p) => ({ ...p, at: new Date(Date.parse(p.at) + 1800_000).toISOString() }))
    expect(of(shifted).week.runs).toEqual({ now: 336, before: 334 })
  })

  test('a change 20 days ago is named but not compared, and pauses and the connection are not changes', () => {
    expect(of(points(), [change('limit', 480)]).change).toMatchObject({ state: 'too_old', kind: 'limit' })
    expect(of(points(), [change('pause', 1), change('connection', 2), change('version', 100), change('tool', 30)]).change).toMatchObject({ state: 'compared', kind: 'tool' })
    expect(of(points(), [change('pause', 1)]).change).toEqual({ state: 'none' })
    expect(answers(points(), { ok: false, why: 'unsupported' }, now).change).toEqual({ state: 'unknown', why: 'unsupported' })
  })
})

describe('the summary', () => {
  const facts = {
    problem: null, status: status({ pauses: [{ agent: 'support', since: ago(5), by: 'Jo Secret', via: 'client' as const, reason: 'Secret reason' }] }),
    failures: { groups: [group(9, 2)], total: 9 }, unusual: [{ metric: 'refusals' as const, before: 0.02, after: 0.31, since: null }],
    changes: { day: [change('version', 2)], more: false }, done: [{ type: 'run.stop', at: ago(1), sure: true }],
  }
  test('counts and codes, and no names or reasons', () => {
    const text = summaryText(facts, null)
    expect(text).toContain('9 requests failed out of 20: 9 because of the model provider not answering. The first was on 23 Dec, 10:00 UTC.')
    expect(text).toContain('Refusals went from 2% to 31% this week')
    expect(text).toContain('- 23 Dec, 10:00 UTC: The software was updated.\n- 23 Dec, 11:00 UTC: We stopped a run.')
    expect(text).toContain('The pause was set on your side')
    expect(text).not.toMatch(/Secret|user_9|support|aaaa/)
  })
  test('no cost or tokens, which the client may not see, and a change of what they see is said', () => {
    const text = summaryText({ ...facts, unusual: [{ metric: 'cost', before: 0.01, after: 0.09, since: null }], done: [{ type: 'view.set', at: ago(1), sure: true }] }, null)
    expect(text).toContain('We changed what you see in your dashboard.')
    expect(text).not.toMatch(/\$|token|0\.09/i)
  })
  test('in the client’s time zone, when there is one', () => expect(summaryText(facts, 'America/New_York')).toContain('23 Dec, 05:00'))
  test('a node that doesn’t answer, and a quiet one', () => {
    const none = { status: null, problem: 'unreachable' as const, failures: null, unusual: [], changes: { day: [], more: false }, done: [] }
    expect(summaryText(none, null)).toContain('can’t reach')
    expect(summaryText({ ...none, status: status() }, null)).toContain('no failures in the last 24 hours and nothing unusual')
  })
})

describe('times and pasting', () => {
  test('a time on another clock, also where it changes', () => {
    expect(fromLocal('2026-12-23T10:00', 'Europe/Berlin')).toBe('2026-12-23T09:00:00.000Z')
    expect(fromLocal('2026-07-01T10:00', 'America/New_York')).toBe('2026-07-01T14:00:00.000Z')
    expect(fromLocal('2026-03-29T12:00', 'Europe/Berlin')).toBe('2026-03-29T10:00:00.000Z')
    expect(fromLocal('', null)).toBeUndefined()
    expect(fromLocal('nonsense', null)).toBeUndefined()
  })
  test('a run id, a request id, or neither', () => {
    expect(pasted('0123456789abcdef'.repeat(2))).toBe('run')
    expect(pasted('req_0123abcd')).toBe('request')
    expect(pasted('support')).toBeNull()
  })
  test('the end of an axis', () => expect([0, 1, 7, 42, 0.0031].map(roundUp)).toEqual([1, 1, 10, 50, 0.004]))
})
