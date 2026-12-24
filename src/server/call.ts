/** Routes for a call: the overview of one node, "Find the fault" and the summary for the client. */
import { z } from 'zod'
import type { ActionRequest, FailureGroup, Faults, Overview, Part, Person, Summary, TimelineLine, WaitingRun } from '../shared/api.ts'
import { Agents, Changes, Check, Limits, Metrics, Runs, type Change, type RunLine } from '../shared/node-protocol.ts'
import type { Db } from './db.ts'
import { noteOnCall } from './calls.ts'
import { findFaults, type Gathered } from './faults.ts'
import { Refused, route } from './http.ts'
import type { NodeClient } from './node-client.ts'
import { getNode, read, readStatus, type NodeRow } from './nodes.ts'
import { addLine, readLines } from './record.ts'
import { summaryText } from './summary.ts'
import { unusual } from './unusual.ts'

const DAY = 24 * 3600_000
const PAGES = 5 // Of 100 runs
const LINES = 30

/** A part that the node can't or won't give is said so, and the rest is still shown. */
async function part<T>(work: () => Promise<T>): Promise<Part<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.code }
    throw error
  }
}
const value = <T>(p: Part<T>) => (p.ok ? p.value : null)

export function groupFailures(runs: RunLine[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>()
  for (const run of [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    const code = run.reason_code ?? 'other'
    const group = groups.get(code)
    if (group) { group.count++; group.began_at = run.created_at }
    else groups.set(code, { reason_code: code, count: 1, began_at: run.created_at, latest_at: run.created_at, latest_run: run.id })
  }
  return [...groups.values()] // In the order of their newest run
}

function reader(db: Db, ask: NodeClient, node: NodeRow, person: Person, now: number) {
  const get = <S extends z.ZodType>(path: string, schema: S) => read(db, ask, node, person, path, schema)
  return {
    failures: () => part(async () => {
      const runs: RunLine[] = []
      let cursor: string | null = null
      for (let page = 0; page < PAGES; page++) {
        const query: URLSearchParams = new URLSearchParams({ status: 'failed', since: new Date(now - DAY).toISOString(), limit: '100', ...(cursor ? { cursor } : {}) })
        const answer: Runs = await get(`/runs?${query}`, Runs)
        runs.push(...answer.runs)
        cursor = answer.next
        if (!cursor) break
      }
      return { groups: groupFailures(runs), total: runs.length, more: !!cursor }
    }),
    waiting: () => part(async (): Promise<WaitingRun[]> => (await get('/runs?status=waiting_for_approval&limit=100', Runs)).runs
      .map((r) => ({ id: r.id, agent: r.agent, tool: r.waiting_for, since: r.updated_at })).sort((a, b) => Date.parse(a.since) - Date.parse(b.since))),
    changes: () => part(async () => (await get('/changes', Changes)).changes),
    limits: () => part(async () => (await get('/limits', Limits)).limits),
    agents: () => part(() => get('/agents', Agents)),
    check: () => part(() => get('/check', Check)),
    /** The last 14 days by the hour. */
    metrics: () => part(async () => (await get(`/metrics?${new URLSearchParams({ from: new Date(now - 14 * DAY).toISOString(), to: new Date(now).toISOString(), bucket: 'hour' })}`, Metrics)).points),
  }
}

/** The node's changes and Control's own record of actions on this node, newest first. */
export async function timeline(db: Db, nodeId: string, changes: Change[] | null): Promise<TimelineLine[]> {
  const fromNode: TimelineLine[] = (changes ?? []).filter((c) => c.kind !== 'text').map((c) => (
    { at: c.at, from: 'node', by: c.by, via: c.via, what: c.what, before: c.before, after: c.after, reason: c.reason, outcome: null }
  ))
  const { lines } = await readLines(db, { node: nodeId, kind: 'action', limit: 100 })
  const fromControl: TimelineLine[] = lines
    // What was begun shows with its end
    .filter((l) => l.kind === 'action.finished' || l.kind === 'action.refused')
    // What the node tells of itself isn't said twice
    .filter((l) => !(l.outcome === 'ok' && fromNode.some((c) => c.via === 'control' && c.reason === l.reason && Math.abs(Date.parse(c.at) - new Date(l.at).getTime()) < 120_000)))
    .map((l) => ({ at: new Date(l.at).toISOString(), from: 'control', by: l.person, via: 'control', what: l.what, before: null, after: null, reason: l.reason, outcome: l.outcome }))
  return [...fromNode, ...fromControl].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, LINES)
}

const one = z.strictObject({ node: z.string().min(1).max(80) })

export function callRoutes(ask: NodeClient) {
  return [
    route('get', '/api/nodes/:node/overview', { role: 'viewer' }, one, async ({ db, person }, input): Promise<Overview> => {
      const node = await getNode(db, input.node)
      const now = Date.now()
      const r = reader(db, ask, node, person, now)
      const [failures, waiting, changes, limits, metrics] = await Promise.all([r.failures(), r.waiting(), r.changes(), r.limits(), r.metrics()])
      return {
        failures, waiting, limits,
        timeline: { lines: await timeline(db, node.id, value(changes)), node: changes.ok ? { ok: true, value: null } : changes },
        unusual: metrics.ok ? { ok: true, value: unusual(metrics.value, value(changes) ?? [], now) } : metrics,
      }
    }),

    route('post', '/api/nodes/:node/faults', { role: 'viewer' }, one, async ({ db, person }, input): Promise<Faults> => {
      const node = await getNode(db, input.node)
      await noteOnCall(db, person, node, 'Ran “Find the fault”')
      const now = Date.now()
      const status = await readStatus(db, ask, node, person)
      const empty: Gathered = { status, check: null, agents: null, limits: null, failures: null, waiting: null, changes: null, unusual: null, usualRuns: null }
      // A node that gives no status gives nothing else either
      if (!status.ok) return { findings: findFaults(empty, now), checked_at: new Date(now).toISOString(), not_checked: ['Everything that the node would have to answer'] }
      const r = reader(db, ask, node, person, now)
      const [check, agents, limits, failures, waiting, changes, metrics] = await Promise.all([r.check(), r.agents(), r.limits(), r.failures(), r.waiting(), r.changes(), r.metrics()])
      const points = value(metrics)
      const week = points?.filter((p) => Date.parse(p.at) >= now - 7 * DAY)
      const findings = findFaults({
        ...empty, check: value(check), agents: value(agents), limits: value(limits), failures: value(failures), waiting: value(waiting), changes: value(changes),
        unusual: points ? unusual(points, value(changes) ?? [], now) : null,
        usualRuns: week ? week.reduce((sum, p) => sum + p.done + p.failed + p.stopped, 0) / 7 : null,
      }, now)
      const parts: [string, Part<unknown>][] = [['The node’s own check', check], ['Agents and tools', agents], ['Limits', limits], ['Failed runs', failures], ['Waiting runs', waiting], ['Changes', changes], ['Numbers over time', metrics]]
      return { findings, checked_at: new Date(now).toISOString(), not_checked: parts.filter(([, p]) => !p.ok).map(([name]) => name) }
    }),

    route('post', '/api/nodes/:node/summary', { role: 'helper' }, one, async ({ db, person }, input): Promise<Summary> => {
      const node = await getNode(db, input.node)
      const now = Date.now()
      const status = await readStatus(db, ask, node, person)
      let failures = null, changes: Change[] = [], points = null
      if (status.ok) {
        const r = reader(db, ask, node, person, now)
        const [f, c, m] = await Promise.all([r.failures(), r.changes(), r.metrics()])
        failures = value(f)
        changes = value(c) ?? []
        points = value(m)
      }
      const { rows: done } = await db.query<{ type: ActionRequest['type']; at: Date }>(
        `SELECT request->>'type' AS type, finished_at AS at FROM actions WHERE node_id = $1 AND state = 'done' AND finished_at > $2 ORDER BY finished_at`,
        [node.id, new Date(now - DAY)])
      const text = summaryText({
        status: status.ok ? status.value : null, failures,
        unusual: points ? unusual(points, changes, now) : [],
        changes: changes.filter((c) => Date.parse(c.at) > now - DAY),
        done: done.map((a) => ({ type: a.type, at: a.at.toISOString() })),
      }, null)
      await addLine(db, { person, kind: 'summary.made', what: 'Made a summary for the client', node, outcome: 'ok' })
      return { text, made_at: new Date(now).toISOString() }
    }),
  ]
}
