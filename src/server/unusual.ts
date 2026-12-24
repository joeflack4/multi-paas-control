/** What is unusual about the answers: mostly wrong answers, not failures. Worked out from a node's hourly metrics. */
import type { Unusual } from '../shared/api.ts'
import type { Change, Metrics } from '../shared/node-protocol.ts'

const DAY = 24 * 3600_000
const WEEK = 7 * DAY
/** So few runs say nothing. */
const MIN_BEFORE = 20
const MIN_AFTER = 8
const CHANGES = ['version', 'tool', 'limit', 'connection']

type Point = Metrics['points'][number]

/** The middle of the hours' values, each hour counting as often as it had finished runs. Close to the real one, not exact. */
function middle(points: Point[], key: 'seconds_p50' | 'seconds_p95') {
  const values = points.filter((p) => p[key] !== null).map((p) => [p[key]!, p.done + p.failed + p.stopped] as const).sort((a, b) => a[0] - b[0])
  const total = values.reduce((sum, [, n]) => sum + n, 0)
  let seen = 0
  for (const [value, n] of values) if ((seen += n) * 2 >= total) return value
  return null
}

function measure(points: Point[]) {
  const sum = (of: (p: Point) => number) => points.reduce((total, p) => total + of(p), 0)
  const runs = sum((p) => p.done + p.failed + p.stopped)
  const done = sum((p) => p.done)
  const counted = points.some((p) => p.unconfirmed !== undefined)
  return {
    runs,
    refusals: done ? sum((p) => p.refused) / done : null,
    failures: runs ? sum((p) => p.failed) / runs : null,
    unconfirmed: counted && done ? sum((p) => p.unconfirmed ?? 0) / done : null,
    p50: middle(points, 'seconds_p50'), p95: middle(points, 'seconds_p95'),
    cost: runs ? sum((p) => p.cost_usd) / runs : null,
  }
}

const rose = (before: number, after: number, by: number, times: number) => after - before >= by && after >= before * times

function compare(before: Point[], after: Point[], since: Unusual['since']): Unusual[] {
  const a = measure(before), b = measure(after)
  if (a.runs < MIN_BEFORE || b.runs < MIN_AFTER) return []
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
  const last = changes.filter((c) => CHANGES.includes(c.kind) && Date.parse(c.at) > now - WEEK).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
  let since: Unusual[] = []
  if (last) {
    // The hour of the change holds both, so it counts to neither
    const changed = Date.parse(last.at)
    since = compare(points.filter((p) => at(p) + 3600_000 <= changed), points.filter((p) => at(p) >= changed), { at: last.at, kind: last.kind })
  }
  const week = compare(points.filter((p) => at(p) < now - WEEK), points.filter((p) => at(p) >= now - WEEK), null)
  return [...since, ...week.filter((w) => !since.some((s) => s.metric === w.metric))]
}
