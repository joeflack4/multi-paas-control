/** What is unusual about the answers: mostly wrong answers, not failures. Worked out from a node's hourly metrics. */
import type { AnswerMetric, AnswerRow, Answers, AnswerSpan, AnswerWord, Part, Unusual } from '../shared/api.ts'
import type { Change, Metrics } from '../shared/node-protocol.ts'

const HOUR = 3600_000
const WEEK = 7 * 24 * HOUR
/** So few runs say nothing. */
export const MIN_RUNS = 20
/** What may change how the assistant answers. The connection to Control doesn't. */
const CHANGES = ['version', 'tool', 'limit']

type Point = Metrics['points'][number]

/**
 * The p50 or p95 of many hours, from each hour's own two numbers: its slowest runs count with its p95, the rest with its p50.
 * With the few runs that an hour mostly has, this is close to the real one. It isn't exact.
 */
function percentile(points: Point[], share: number) {
  const values: [number, number][] = []
  for (const p of points) {
    const runs = ended(p)
    if (!runs || p.seconds_p50 === null || p.seconds_p95 === null) continue
    const slow = runs - Math.ceil(0.95 * runs) + 1
    values.push([p.seconds_p95, slow], [p.seconds_p50, runs - slow])
  }
  values.sort((a, b) => a[0] - b[0])
  const total = values.reduce((sum, [, n]) => sum + n, 0)
  let seen = 0
  for (const [value, n] of values) if ((seen += n) >= Math.ceil(share * total) && n) return value
  return null
}

const ended = (p: Point) => p.done + p.failed + p.stopped
const newest = (changes: Change[]) => changes.filter((c) => CHANGES.includes(c.kind)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]

function measure(points: Point[]) {
  const sum = (of: (p: Point) => number) => points.reduce((total, p) => total + of(p), 0)
  const runs = sum(ended)
  const done = sum((p) => p.done)
  const counted = points.some((p) => p.unconfirmed !== undefined)
  return {
    runs,
    refusals: done ? sum((p) => p.refused) / done : null,
    failures: runs ? sum((p) => p.failed) / runs : null,
    unconfirmed: counted && done ? sum((p) => p.unconfirmed ?? 0) / done : null,
    p50: percentile(points, 0.5), p95: percentile(points, 0.95),
    cost: runs ? sum((p) => p.cost_usd) / runs : null,
  }
}

const rose = (before: number, after: number, by: number, times: number) => after - before >= by && after >= before * times

function compare(before: Point[], after: Point[], since: Unusual['since']): Unusual[] {
  const a = measure(before), b = measure(after)
  if (a.runs < MIN_RUNS || b.runs < MIN_RUNS) return []
  const found: Unusual[] = []
  const look = (metric: Unusual['metric'], unusual: (x: number, y: number) => boolean) => {
    const x = a[metric], y = b[metric]
    if (x !== null && y !== null && unusual(x, y)) found.push({ metric, before: x, after: y, since })
  }
  const share = (x: number, y: number) => rose(x, y, 0.1, 1.5) || rose(x, y, 0.05, 3)
  look('refusals', share)
  look('failures', share)
  look('unconfirmed', share)
  look('p50', (x, y) => rose(x, y, 2, 1.5))
  look('p95', (x, y) => rose(x, y, 5, 1.5))
  look('cost', (x, y) => rose(x, y, 0.0005, 1.5))
  return found
}

/**
 * Since the last change at the node, if there was one this week, and this week against the week before.
 * A thing that the first already says isn't said again. `points`: the last 14 days, by the hour.
 */
export function unusual(points: Point[], changes: Change[], now: number): Unusual[] {
  const at = (p: Point) => Date.parse(p.at)
  const last = newest(changes)
  let since: Unusual[] = []
  if (last && Date.parse(last.at) > now - WEEK) {
    // The hour of the change holds both, so it counts to neither
    const changed = Date.parse(last.at)
    since = compare(points.filter((p) => at(p) + 3600_000 <= changed), points.filter((p) => at(p) >= changed), { at: last.at, kind: last.kind })
  }
  const week = compare(points.filter((p) => at(p) < now - WEEK), points.filter((p) => at(p) >= now - WEEK), null)
  return [...since, ...week.filter((w) => !since.some((s) => s.metric === w.metric))]
}

/** The hours that lie wholly in a stretch of time. One that holds both sides of an edge counts to neither. */
function inside(points: Point[], from: number, to: number, now: number) {
  return points.filter((p) => {
    const at = Date.parse(p.at)
    return at >= from && at < to && (at + HOUR <= to || to >= now)
  })
}

/** How big a difference has to be before it's called one. `count`: how many runs' worth of it, for a share. */
const BARS: Record<Exclude<AnswerMetric, 'handovers'>, number> = { refusals: 5, unconfirmed: 5, failures: 5, p50: 1, p95: 3, cost: 0.0005 }
const RUNS_APART = 3

function word(metric: keyof typeof BARS, now: number, before: number, runs: number): AnswerWord {
  const more = now - before
  const share = metric === 'refusals' || metric === 'unconfirmed' || metric === 'failures'
  // Of few runs, one or two more say nothing
  if (Math.abs(more) < BARS[metric] || (share && (Math.abs(more) / 100) * runs < RUNS_APART)) return 'same'
  const [big, small] = more > 0 ? [now, before] : [before, now]
  if (big < small * 1.25) return 'same'
  const much = big >= small * 2 && Math.abs(more) >= 2 * BARS[metric]
  return more > 0 ? (much ? 'much_higher' : 'higher') : (much ? 'much_lower' : 'lower')
}

/** The numbers of one stretch, and how many runs each is worked out from. A null value: there is nothing to work it out from. */
function figures(points: Point[]) {
  const sum = (of: (p: Point) => number) => points.reduce((total, p) => total + of(p), 0)
  const runs = sum(ended)
  const done = sum((p) => p.done)
  const per100 = (n: number) => (done ? (100 * n) / done : null)
  // An hour with finished runs and no number for it: the node didn't count it all the way through
  const counted = points.some((p) => p.unconfirmed !== undefined) && points.every((p) => !p.done || p.unconfirmed !== undefined)
  return {
    runs, done, counted,
    values: {
      refusals: per100(sum((p) => p.refused)), unconfirmed: counted ? per100(sum((p) => p.unconfirmed ?? 0)) : null,
      failures: runs ? (100 * sum((p) => p.failed)) / runs : null,
      p50: percentile(points, 0.5), p95: percentile(points, 0.95), cost: runs ? sum((p) => p.cost_usd) / runs : null,
    },
  }
}

function span(now: Point[], before: Point[]): AnswerSpan {
  const a = figures(now), b = figures(before)
  const row = (metric: AnswerMetric): AnswerRow => {
    // No node tells it: the protocol has no number for hand-overs
    if (metric === 'handovers') return { metric, now: null, before: null, word: 'not_counted' }
    const x = a.values[metric], y = b.values[metric]
    if (metric === 'unconfirmed' && ((a.done && !a.counted) || (b.done && !b.counted) || (!a.done && !b.done && !a.counted))) return { metric, now: x, before: y, word: 'not_counted' }
    const share = metric === 'refusals' || metric === 'unconfirmed'
    const [m, n] = share ? [a.done, b.done] : [a.runs, b.runs]
    if (x === null || y === null || m < MIN_RUNS || n < MIN_RUNS) return { metric, now: x, before: y, word: 'too_few' }
    return { metric, now: x, before: y, word: word(metric, x, y, m) }
  }
  return {
    runs: { now: a.runs, before: b.runs }, done: { now: a.done, before: b.done },
    rows: (['refusals', 'unconfirmed', 'handovers', 'failures', 'p50', 'p95', 'cost'] as const).map(row),
  }
}

/**
 * The last 7 days against the 7 before, and since the last change against the same length of time before it.
 * `points`: the last 14 days, by the hour. So a change older than 7 days has too little before it.
 */
export function answers(points: Point[], changes: Part<Change[]>, now: number): Answers {
  const week = span(inside(points, now - WEEK, now, now), inside(points, now - 2 * WEEK, now - WEEK, now))
  if (!changes.ok) return { week, change: { state: 'unknown', why: changes.why } }
  const last = newest(changes.value)
  if (!last) return { week, change: { state: 'none' } }
  const named = { at: last.at, kind: last.kind, what: last.what }
  const at = Date.parse(last.at)
  if (now - at > WEEK) return { week, change: { state: 'too_old', ...named } }
  return { week, change: { state: 'compared', ...named, span: span(inside(points, at, now, now), inside(points, at - (now - at), at, now)) } }
}
