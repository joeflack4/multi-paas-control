/** Routes for a call: the overview of one node, "Find the fault" and the summary for the client. */
import { z } from 'zod'
import type { ActionRequest, FailureGroup, Faults, Overview, Part, Person, Summary, TimelineLine, WaitingRun } from '../shared/api.ts'
import { Agents, Changes, Check, Limits, Metrics, Runs, type Change, type RunLine } from '../shared/node-protocol.ts'
import type { Db } from './db.ts'
import { noteOnCall } from './calls.ts'
import { NODE } from './caps.ts'
import { findFaults, type Gathered } from './faults.ts'
import { Refused, route } from './http.ts'
import { within, type NodeClient } from './node-client.ts'
import { getNode, read, readStatus, type NodeRow } from './nodes.ts'
import { addLine, readLines } from './record.ts'
import { summaryText } from './summary.ts'
import { answers, unusual } from './unusual.ts'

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

const only = (status: RunLine['status']) => (answer: Runs) => answer.runs.every((r) => r.status === status)

function reader(db: Db, ask: NodeClient, node: NodeRow, person: Person, now: number) {
  const get = <S extends z.ZodType>(path: string, schema: S, fits?: (value: z.output<S>) => boolean) => read(db, ask, node, person, path, schema, fits)
  return {
    failures: () => part(async () => {
      const runs: RunLine[] = []
      let cursor: string | null = null
      for (let page = 0; page < PAGES; page++) {
        const query: URLSearchParams = new URLSearchParams({ status: 'failed', since: new Date(now - DAY).toISOString(), limit: '100', ...(cursor ? { cursor } : {}) })
        let answer: Runs
        // What was read until then is still true
        try { answer = await get(`/runs?${query}`, Runs, only('failed')) } catch (error) { if (page && error instanceof Refused) break; throw error }
        runs.push(...answer.runs)
        cursor = answer.next
        if (!cursor) break
      }
      return { groups: groupFailures(runs), total: runs.length, more: !!cursor }
    }),
    waiting: () => part(async (): Promise<WaitingRun[]> => (await get('/runs?status=waiting_for_approval&limit=100', Runs, only('waiting_for_approval'))).runs
      .map((r) => ({ id: r.id, agent: r.agent, tool: r.waiting_for, since: r.updated_at })).sort((a, b) => Date.parse(a.since) - Date.parse(b.since))),
    changes: () => part(async () => (await get('/changes', Changes)).changes),
    /** Also says whether the last 24 hours are all there. */
    lastDay: () => part(async () => {
      const { changes, next } = await get('/changes', Changes)
      const day = changes.filter((c) => Date.parse(c.at) > now - DAY)
      return { changes, day, more: next !== null && day.length === changes.length }
    }),
    limits: () => part(async () => (await get('/limits', Limits)).limits),
    agents: () => part(() => get('/agents', Agents)),
    check: () => part(() => get('/check', Check)),
    /** The last 14 days by the hour, with `complete_from` if the node left some out. */
    metrics: () => part(() => get(`/metrics?${new URLSearchParams({ from: new Date(now - 14 * DAY).toISOString(), to: new Date(now).toISOString(), bucket: 'hour' })}`, Metrics)),
  }
}

/** The node's changes and Control's own record of actions on this node, newest first. */
export async function timeline(db: Db, nodeId: string, changes: Change[] | null, only: string | null = null): Promise<TimelineLine[]> {
  const fromNode: TimelineLine[] = (changes ?? []).filter((c) => c.kind !== 'text').map((c) => (
    { at: c.at, from: 'node', by: c.by, via: c.via, what: c.what, before: c.before, after: c.after, reason: c.reason, outcome: null }
  ))
  const { lines } = await readLines(db, { node: nodeId, kind: 'action', limit: 100 }, only)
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
    route('get', '/api/nodes/:node/overview', { role: 'viewer' }, one, async ({ db, person, only }, input): Promise<Overview> => {
      const node = await getNode(db, input.node)
      const now = Date.now()
      const r = reader(db, within(ask, NODE.allMs), node, person, now)
      const [failures, waiting, changes, limits, metrics] = await Promise.all([r.failures(), r.waiting(), r.changes(), r.limits(), r.metrics()])
      return {
        failures, waiting, limits,
        timeline: { lines: await timeline(db, node.id, value(changes), only), node: changes.ok ? { ok: true, value: null } : changes },
        answers: metrics.ok ? { ok: true, value: answers(metrics.value.points, changes, now, metrics.value.complete_from) } : metrics,
      }
    }),

    route('post', '/api/nodes/:node/faults', { role: 'viewer' }, one, async ({ db, person }, input): Promise<Faults> => {
      const node = await getNode(db, input.node)
      await noteOnCall(db, person, node, 'Ran “Find the fault”')
      const now = Date.now()
      const soon = within(ask, NODE.allMs)
      const status = await readStatus(db, soon, node, person)
      const empty: Gathered = { status, check: null, agents: null, limits: null, failures: null, waiting: null, changes: null, unusual: null, usualRuns: null }
      // A node that gives no status gives nothing else either
      if (!status.ok) return { findings: findFaults(empty, now), checked_at: new Date(now).toISOString(), not_checked: ['Everything that the node would have to answer'] }
      const r = reader(db, soon, node, person, now)
      const [check, agents, limits, failures, waiting, changes, metrics] = await Promise.all([r.check(), r.agents(), r.limits(), r.failures(), r.waiting(), r.changes(), r.metrics()])
      const numbers = value(metrics)
      const found = numbers ? unusual(numbers.points, value(changes) ?? [], now, numbers.complete_from) : null
      // What the node left out can't count, so the usual day is taken from the time that is whole
      const since = Math.max(now - 7 * DAY, numbers?.complete_from ? Date.parse(numbers.complete_from) : 0)
      const week = numbers?.points.filter((p) => Date.parse(p.at) >= since)
      const findings = findFaults({
        ...empty, check: value(check), agents: value(agents), limits: value(limits), failures: value(failures), waiting: value(waiting), changes: value(changes),
        unusual: found,
        usualRuns: week && now - since >= DAY ? week.reduce((sum, p) => sum + p.done + p.failed + p.stopped, 0) / ((now - since) / DAY) : null,
      }, now)
      const parts: [string, Part<unknown>][] = [['The node’s own check', check], ['Agents and tools', agents], ['Limits', limits], ['Failed runs', failures], ['Waiting runs', waiting], ['Changes', changes], ['Numbers over time', metrics]]
      const notChecked = parts.filter(([, p]) => !p.ok).map(([name]) => name)
      if (numbers && !found) notChecked.push('The week before')
      return { findings, checked_at: new Date(now).toISOString(), not_checked: notChecked }
    }),

    route('post', '/api/nodes/:node/summary', { role: 'helper' }, one, async ({ db, person }, input): Promise<Summary> => {
      const node = await getNode(db, input.node)
      const now = Date.now()
      const soon = within(ask, NODE.allMs)
      const status = await readStatus(db, soon, node, person)
      let failures = null, changes = null, numbers = null
      if (status.ok) {
        const r = reader(db, soon, node, person, now)
        const [f, c, m] = await Promise.all([r.failures(), r.lastDay(), r.metrics()])
        failures = value(f)
        changes = value(c)
        numbers = value(m)
      }
      // One that is still running, or whose end nobody knows, may have been done
      const { rows: done } = await db.query<{ type: ActionRequest['type']; at: Date; sure: boolean }>(
        `SELECT request->>'type' AS type, confirmed_at AS at, state = 'done' AS sure FROM actions
         WHERE node_id = $1 AND state IN ('done', 'unsure', 'running') AND confirmed_at > $2 ORDER BY confirmed_at`, [node.id, new Date(now - DAY)])
      const text = summaryText({
        status: status.ok ? status.value : null, problem: status.ok ? null : status.code, failures,
        unusual: numbers ? unusual(numbers.points, changes?.changes ?? [], now, numbers.complete_from) : null,
        changes: changes && { day: changes.day, more: changes.more },
        done: done.map((a) => ({ type: a.type, at: a.at.toISOString(), sure: a.sure })),
      }, null)
      await addLine(db, { person, kind: 'summary.made', what: 'Made a summary for the client', node, outcome: 'ok' })
      return { text, made_at: new Date(now).toISOString() }
    }),
  ]
}
