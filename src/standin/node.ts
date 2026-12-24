/** What a node answers, once the pass is right and the client allows it. */
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { Bodies, LimitName, RunStatus, type Agents, type Changes, type Check, type Limits, type Metrics, type Run, type RunLine, type RunText, type Status, type View } from '../shared/node-protocol.ts'
import { DAY, HOUR, changed, makeRun, modelStep, newestFirst, step, toolStep, type ChangeLine, type Mode, type NodeData, type SimRun, type Tool } from './data.ts'
import type { Event } from './events.ts'
import type { Claims } from './pass.ts'

export interface Answer { status: number; body: unknown }
export const ok = (body: unknown): Answer => ({ status: 200, body })
const STATUS = {
  wrong_pass: 401, switched_off: 403, changes_off: 403, text_off: 403, decisions_off: 403, not_found: 404, unsupported: 404,
  changed: 409, maybe_done: 409, wrong_state: 409, paused: 409, paused_by_client: 403,
  looser: 422, above_ceiling: 422, invalid: 422, too_many: 429, node_fault: 503,
} as const
export const fail = (code: keyof typeof STATUS, error: string, more: object = {}): Answer => ({ status: STATUS[code], body: { error, code, ...more } })
const notFound = () => fail('not_found', 'Not found')
const invalid = () => fail('invalid', 'The request is not valid')

const iso = (ms: number) => new Date(ms).toISOString()
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms))
const sum = (values: (number | null)[]) => values.reduce<number>((total, v) => total + (v ?? 0), 0)
const money = (value: number) => Math.round(value * 1e6) / 1e6
const cost = (run: SimRun) => money(sum(run.steps.map((s) => s.cost_usd)))
const STRICTNESS: Record<Mode, number> = { on: 0, ask: 1, off: 2 }

export interface Node {
  data: NodeData
  /** Changes that were made, by action_id, with the address and body they came with. */
  actions: Map<string, { sent: string; answer: Answer }>
  /** Sends an event to Control, if sending is on. */
  send?: (event: Event) => void
  /** How near today's cost was to the limit when last looked: 0, 1 (80 %) or 2 (reached). */
  level: number
}
export function newNode(data: NodeData, now: number, send?: Node['send']): Node {
  const node: Node = { data, actions: new Map(), send, level: 0 }
  node.level = level(node, now)
  return node
}

const level = (node: Node, now: number) => {
  const share = used(node, 'usd_per_day', now)! / node.data.limits.usd_per_day.value
  return share >= 1 ? 2 : share >= 0.8 ? 1 : 0
}

/** False if nothing is sent, because the client switched the connection off. `last` is the one that says so. */
export function emit(node: Node, type: Event['type'], at: number, data: Event['data'], last = false): boolean {
  if (node.data.connection.mode === 'off' && !last) return false
  node.send?.({ id: randomBytes(16).toString('hex'), at: iso(at), type, data })
  return true
}

/** Says so when today's cost comes near the limit, or reaches it. */
export function watchLimits(node: Node, now: number) {
  const next = level(node, now)
  if (next > node.level) {
    emit(node, next === 2 ? 'limit_reached' : 'limit_near', now, { limit: 'usd_per_day', used: used(node, 'usd_per_day', now), value: node.data.limits.usd_per_day.value })
  }
  node.level = next
}

type Who = Pick<ChangeLine, 'by' | 'via' | 'person'>
const inControl = (claims: Claims) => ({ by: claims.name, via: 'control', person: claims.sub }) as const

export function record(node: Node, at: number, kind: ChangeLine['kind'], who: Who, what: string, more: Partial<ChangeLine> = {}) {
  const line: ChangeLine = { id: `chg_${node.data.random.hex(12)}`, at, kind, ...who, what, before: null, after: null, reason: null, ...more }
  node.data.changes.unshift(line)
  // The connection has an event of its own
  if (kind !== 'connection') {
    const { at: _, person: __, ...sent } = line
    emit(node, 'changed', at, sent)
  }
}

const toolOf = (node: Node, run: SimRun, name: string): Tool | undefined => node.data.agents.find((a) => a.name === run.agent)?.tools.find((t) => t.name === name)

export function end(node: Node, run: SimRun, at: number, status: 'done' | 'failed' | 'stopped', code: SimRun['reason_code'], why: string | null) {
  run.steps.push(step(at, 'finish', { outcome: code ?? status }))
  Object.assign(run, { status, reason_code: code, reason: why === null ? null : node.data.say(why), ended: at, updated: at, next: null, approval: null })
  if (status === 'failed') emit(node, 'run_failed', at, { run: run.id, agent: run.agent, reason_code: code ?? 'other' })
}

/** Ends the running runs whose time has come. */
export function advance(node: Node, now: number) {
  for (const run of node.data.runs) {
    const next = run.next
    if (!next || next.at > now) continue
    if (next.to === 'stopped') { end(node, run, next.at, 'stopped', 'stopped_by_person', 'A person stopped it'); continue }
    if (next.to === 'paused') { end(node, run, next.at, 'stopped', 'paused', 'The agent was paused'); continue }
    if (node.data.broken) {
      run.steps.push(step(next.at, 'model', { error: true, outcome: 'model_unreachable', tokens_in: 0, tokens_out: 0, cost_usd: 0, ms: 20000 }))
      end(node, run, next.at, 'failed', 'model_unreachable', 'The model provider did not answer')
      continue
    }
    if (next.to === 'approved') {
      const t = toolOf(node, run, run.steps.findLast((s) => s.kind === 'approval')!.tool!)!
      const off = t.mode === 'off'
      run.steps.push(toolStep(node.data, next.at, t, off ? { refused: true, rule: 'tool is off', outcome: 'refused', result: null } : {}))
      if (!off) run.confirmed = true
    }
    run.steps.push(modelStep(node.data, next.at))
    run.outcome = next.to === 'refused' ? 'refused' : 'answered'
    run.answer = node.data.say(next.to === 'refused' ? 'A person said no to that.' : 'That is done.')
    end(node, run, next.at, 'done', null, null)
  }
  watchLimits(node, now)
}

const line = (run: SimRun): RunLine => {
  const models = run.steps.filter((s) => s.kind === 'model')
  return {
    id: run.id, org_id: run.org_id, user_id: run.user_id, agent: run.agent, agent_version: run.agent_version, model: run.model,
    status: run.status, reason_code: run.reason_code, outcome: run.outcome, confirmed: run.confirmed, stopping: run.next?.to === 'stopped' || run.next?.to === 'paused', waiting_for: run.approval?.tool ?? null,
    model_calls: models.length, tokens_in: sum(models.map((s) => s.tokens_in)), tokens_out: sum(models.map((s) => s.tokens_out)), cost_usd: cost(run),
    created_at: iso(run.created), updated_at: iso(run.updated), ended_at: isoOrNull(run.ended),
  }
}

const chars = (value: unknown) => (value === null || value === undefined ? null : (typeof value === 'string' ? value : JSON.stringify(value)).length)

const paused = (node: Node, agent: string) => node.data.pauses.some((p) => p.agent === null || p.agent === agent)

function retryState(node: Node, run: SimRun): { ok: boolean; why: string | null; code?: 'wrong_state' | 'maybe_done' | 'paused' } {
  if (!node.data.can.includes('retry')) return { ok: false, why: 'This version can’t retry' }
  if (run.status !== 'failed' && run.status !== 'stopped') return { ok: false, why: 'Only a failed or stopped run can be retried', code: 'wrong_state' }
  if (changed(node.data, run) !== 'no') return { ok: false, why: 'A change was made, or may have been made', code: 'maybe_done' }
  if (paused(node, run.agent)) return { ok: false, why: 'The agent is paused', code: 'paused' }
  return { ok: true, why: null }
}

const full = (node: Node, run: SimRun): Run => {
  const state = retryState(node, run)
  return {
    ...line(run), request_id: run.request_id, message_chars: run.message.length, answer_chars: run.answer?.length ?? null, tools: run.tools,
    approval: run.approval && {
      id: run.approval.id, tool: run.approval.tool, title: run.approval.title, arguments_chars: chars(run.approval.arguments)!,
      evidence: run.approval.evidence.map((e) => ({ ok: e.ok })),
    },
    steps: run.steps.map((s, i) => ({
      n: i + 1, at: iso(s.at), kind: s.kind, tool: s.tool, rule: s.rule, refused: s.refused, approved: s.approved, by: s.by, via: s.via, outcome: s.outcome,
      tokens_in: s.tokens_in, tokens_out: s.tokens_out, cost_usd: s.cost_usd, ms: s.ms,
      arguments_chars: chars(s.arguments), result_chars: chars(s.result), text_chars: chars(s.text), error: s.error,
    })),
    retry: { ok: state.ok, why: state.why },
  }
}

const text = (run: SimRun): RunText => ({
  id: run.id, message: run.message, answer: run.answer, reason: run.reason,
  approval: run.approval && { arguments: run.approval.arguments, evidence: run.approval.evidence },
  steps: run.steps.map((s, i) => ({ n: i + 1, text: s.text, arguments: s.arguments, result: s.result })),
})

const todays = (node: Node, now: number) => node.data.runs.filter((run) => run.created >= now - (now % DAY))

function used(node: Node, name: LimitName, now: number): number | null {
  if (name === 'usd_per_day') return money(sum(todays(node, now).map(cost)))
  if (name === 'usd_per_day_per_company') {
    const by = new Map<string, number>()
    for (const run of todays(node, now)) by.set(run.org_id, (by.get(run.org_id) ?? 0) + cost(run))
    return money(Math.max(0, ...by.values()))
  }
  if (name === 'runs_per_minute') return node.data.runs.filter((run) => run.created > now - 60_000).length
  return null
}

function status(node: Node, now: number): Status {
  const d = node.data
  const day = d.runs.filter((run) => run.created > now - DAY)
  const waiting = d.runs.filter((run) => run.status === 'waiting_for_approval')
  return {
    protocol: 1, node: d.id, version: d.version, commit: d.commit, started_at: iso(d.started), deployed_at: iso(d.deployed), now: iso(now),
    services: [
      { name: 'agents', kind: 'multipaas', health: d.broken ? 'unhealthy' : 'healthy', detail: d.broken ? 'The model provider does not answer' : null },
      { name: 'database', kind: 'postgres', health: 'healthy', detail: null },
    ],
    connection: { mode: d.connection.mode, text: d.connection.text, decisions: d.connection.decisions, since: isoOrNull(d.connection.since), by: d.connection.by },
    can: d.can,
    pauses: d.pauses.map(({ person: _, ...p }) => ({ ...p, since: iso(p.since) })),
    counts: {
      running: d.runs.filter((run) => run.status === 'running').length, waiting: waiting.length,
      runs_24h: day.length, failed_24h: day.filter((run) => run.status === 'failed').length,
      oldest_waiting_at: waiting.length ? iso(Math.min(...waiting.map((run) => run.approval!.since))) : null,
      last_run_at: d.runs.length ? iso(Math.max(...d.runs.map((run) => run.created))) : null,
    },
    ...(d.refused ? { app_refused_24h: d.refused } : {}),
    today: { usd: used(node, 'usd_per_day', now)!, usd_limit: d.limits.usd_per_day.value },
    model: d.model,
  }
}

const Time = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value))
const RunsQuery = z.strictObject({
  status: RunStatus.optional(), agent: z.string().optional(), org: z.string().optional(), reason_code: z.string().optional(),
  user: z.string().optional(), request_id: z.string().optional(),
  since: Time.optional(), until: Time.optional(), limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().max(300).optional(),
})

function runs(node: Node, query: URLSearchParams): Answer {
  const { data: q } = RunsQuery.safeParse(Object.fromEntries(query))
  if (!q) return invalid()
  let after: SimRun | undefined
  if (q.cursor !== undefined) {
    const [created, id] = Buffer.from(q.cursor, 'base64url').toString().split('|')
    if (!Number.isFinite(Number(created)) || !id) return invalid()
    after = { created: Number(created), id } as SimRun
  }
  const found = node.data.runs.filter((run) =>
    (!q.status || run.status === q.status) && (!q.agent || run.agent === q.agent) && (!q.org || run.org_id === q.org) &&
    (!q.reason_code || run.reason_code === q.reason_code) && (!q.user || run.user_id === q.user) && (!q.request_id || run.request_id === q.request_id) && (q.since === undefined || run.created >= q.since) &&
    (q.until === undefined || run.created < q.until) && (!after || newestFirst(run, after) > 0))
  const page = found.slice(0, q.limit)
  const last = page.at(-1)
  return ok({ runs: page.map(line), next: found.length > page.length && last ? Buffer.from(`${last.created}|${last.id}`).toString('base64url') : null })
}

const MetricsQuery = z.strictObject({ from: Time, to: Time, bucket: z.enum(['hour', 'day']) })

function metrics(node: Node, query: URLSearchParams): Answer {
  const { data: q } = MetricsQuery.safeParse(Object.fromEntries(query))
  if (!q || q.to <= q.from) return invalid()
  const size = q.bucket === 'hour' ? HOUR : DAY
  const start = q.from - (q.from % size)
  const length = Math.ceil((q.to - start) / size)
  if (length > 800) return invalid()
  const points: Metrics['points'] = Array.from({ length }, (_, i) => {
    const from = start + i * size
    const inside = node.data.runs.filter((run) => run.created >= Math.max(from, q.from) && run.created < Math.min(from + size, q.to))
    const models = inside.flatMap((run) => run.steps.filter((s) => s.kind === 'model'))
    const tools = inside.flatMap((run) => run.steps.filter((s) => s.kind === 'tool'))
    const times = inside.flatMap((run) => (run.ended === null ? [] : [(run.ended - run.created) / 1000])).sort((a, b) => a - b)
    const percentile = (p: number) => (times.length ? times[Math.ceil(p * times.length) - 1]! : null)
    const count = (test: (run: SimRun) => boolean) => inside.filter(test).length
    return {
      at: iso(from), done: count((r) => r.status === 'done'), failed: count((r) => r.status === 'failed'),
      stopped: count((r) => r.status === 'stopped'), refused: count((r) => r.outcome === 'refused'), cost_usd: money(sum(inside.map(cost))),
      tokens_in: sum(models.map((s) => s.tokens_in)), tokens_out: sum(models.map((s) => s.tokens_out)),
      seconds_p50: percentile(0.5), seconds_p95: percentile(0.95), tool_calls: tools.length, tool_failures: tools.filter((s) => s.error).length,
      ...(node.data.counts ? {
        handed_over: count((r) => r.outcome === 'handed_over'), refused_claims: count((r) => r.status === 'done' && !!r.claim_refused),
        unconfirmed: count((r) => r.status === 'done' && r.confirmed === false),
      } : {}),
    }
  })
  return ok({ bucket: q.bucket, points })
}

function changes(node: Node, query: URLSearchParams): Answer {
  const { data: q } = z.strictObject({ cursor: z.string().max(300).optional() }).safeParse(Object.fromEntries(query))
  if (!q) return invalid()
  const all = node.data.changes
  // The cursor names the last line seen, so new lines don't move the pages
  const from = q.cursor === undefined ? 0 : all.findIndex((c) => c.id === q.cursor) + 1
  if (q.cursor !== undefined && from === 0) return invalid()
  const page = all.slice(from, from + 200)
  return ok({
    changes: page.map(({ person: _, ...c }) => ({ ...c, at: iso(c.at) })),
    next: from + page.length < all.length ? page.at(-1)!.id : null,
  } satisfies Changes)
}

/** `sent` is the address and body, to tell one request from another. */
export interface Request { params: string[]; query: URLSearchParams; body: unknown; sent: string; claims: Claims; now: number }
export interface Route { method: string; pattern: RegExp; use: 'read' | 'text' | 'change'; can?: string; run: (node: Node, request: Request) => Answer }

const byId = (node: Node, id: string) => node.data.runs.find((run) => run.id === id)
const read = (path: string, can: string | undefined, run: Route['run']): Route => ({ method: 'GET', pattern: new RegExp(`^/control/v1/${path}$`), use: 'read', can, run })

/** A change: the body is checked, and the same request again gets the first answer. */
function change<T extends { action_id: string }>(method: string, path: string, can: string, schema: z.ZodType<T>,
  act: (node: Node, request: Request, body: T) => Answer | { result: Record<string, unknown> }): Route {
  return {
    method, pattern: new RegExp(`^/control/v1/${path}$`), use: 'change', can,
    run(node, request) {
      const { data: body } = schema.safeParse(request.body)
      if (!body) return invalid()
      const first = node.actions.get(body.action_id)
      if (first) return first.sent === request.sent ? first.answer : invalid()
      const outcome = act(node, request, body)
      const answer = 'result' in outcome ? ok({ ok: true, action_id: body.action_id, result: outcome.result }) : outcome
      if (answer.status === 200) node.actions.set(body.action_id, { sent: request.sent, answer })
      return answer
    },
  }
}

const changedState = () => fail('changed', 'It is no longer as you saw it')
const wrongState = (error: string) => fail('wrong_state', error)

export const ROUTES: Route[] = [
  read('status', undefined, (node, { now }) => ok(status(node, now))),
  read('agents', 'agents', (node) => ok({
    agents: node.data.agents.map((a) => ({ name: a.name, version: a.version, paused: paused(node, a.name), tools: a.tools })),
  } satisfies Agents)),
  read('limits', 'limits', (node, { now }) => ok({
    limits: LimitName.options.map((name) => ({ name, ...node.data.limits[name], used: used(node, name, now) })),
  } satisfies Limits)),
  read('runs', 'runs', (node, { query }) => runs(node, query)),
  read('view', 'view', (node) => ok({ ...node.data.view, changed_at: isoOrNull(node.data.view.changed_at) } satisfies View)),
  read('runs/([^/]+)', 'runs', (node, { params }) => {
    const run = byId(node, params[0]!)
    return run ? ok(full(node, run)) : notFound()
  }),
  read('metrics', 'metrics', (node, { query }) => metrics(node, query)),
  read('changes', 'changes', (node, { query }) => changes(node, query)),
  read('check', 'check', (node) => ok({
    checks: [
      { name: 'database', ok: true, detail: 'Answers', ms: 4 },
      { name: 'model_provider', ok: !node.data.broken, detail: node.data.broken ? 'No answer within 20 seconds' : 'Answers', ms: node.data.broken ? 20000 : 180 },
      { name: 'tools_address', ok: true, detail: 'Answers', ms: 35 },
      { name: 'clock', ok: true, detail: 'Within a second', ms: null },
    ],
  } satisfies Check)),

  {
    method: 'POST', pattern: /^\/control\/v1\/runs\/([^/]+)\/text$/, use: 'text', can: 'text',
    run(node, { params, body, claims, now }) {
      if (!z.strictObject({}).safeParse(body).success) return invalid()
      const run = byId(node, params[0]!)
      if (!run) return notFound()
      record(node, now, 'text', inControl(claims), `Read the text of run ${run.id}`, { reason: claims.reason! })
      return ok(text(run))
    },
  },

  change('POST', 'runs/([^/]+)/stop', 'stop', Bodies.stop, (node, { params, claims, now }) => {
    const run = byId(node, params[0]!)
    if (!run) return notFound()
    if (run.status !== 'running' && run.status !== 'waiting_for_approval') return wrongState('The run has already ended')
    record(node, now, 'run', inControl(claims), `Stopped run ${run.id}`, { before: run.status, after: 'stopped', reason: claims.reason! })
    if (run.status === 'waiting_for_approval') end(node, run, now, 'stopped', 'stopped_by_person', 'A person stopped it')
    else {
      // Stopped after an approval: nobody knows whether the tool already ran
      if (run.next?.to === 'approved') {
        const t = toolOf(node, run, run.steps.findLast((s) => s.kind === 'approval')!.tool!)!
        run.steps.push(toolStep(node.data, now, t, { error: true, outcome: 'unsure', result: null }))
      }
      run.next = { at: now + 1000, to: 'stopped' }
      run.updated = now
    }
    return { result: { status: run.status === 'running' ? 'stopping' : 'stopped' } }
  }),

  change('POST', 'runs/([^/]+)/decision', 'decide', Bodies.decide, (node, { params, claims, now }, body) => {
    if (!node.data.connection.decisions) return fail('decisions_off', 'The client does not allow deciding for them')
    const run = byId(node, params[0]!)
    if (!run) return notFound()
    if (run.status !== 'waiting_for_approval') return wrongState('The run does not wait for a decision')
    if (paused(node, run.agent)) return fail('paused', 'The agent is paused')
    if (run.approval?.id !== body.approval_id) return changedState()
    run.steps.push(step(now, 'approval', { tool: run.approval.tool, rule: 'ask a person', approved: body.approve, by: claims.name, via: 'control', outcome: body.approve ? 'approved' : 'refused' }))
    record(node, now, 'run', inControl(claims), `${body.approve ? 'Approved' : 'Refused'} ${run.approval.tool} for run ${run.id}`, { reason: claims.reason! })
    Object.assign(run, { status: 'running', approval: null, updated: now, next: { at: now + 2000, to: body.approve ? 'approved' : 'refused' } })
    return { result: { status: 'running', approved: body.approve } }
  }),

  change('POST', 'runs/([^/]+)/retry', 'retry', Bodies.retry, (node, { params, claims, now }) => {
    const old = byId(node, params[0]!)
    if (!old) return notFound()
    const state = retryState(node, old)
    if (!state.ok) return fail(state.code!, state.why!)
    if (node.data.runs.filter((run) => run.created > now - 60_000).length >= node.data.limits.runs_per_minute.value) return fail('too_many', 'Too many runs this minute')
    const run = makeRun(node.data, now, 'running', old.agent)
    Object.assign(run, { org_id: old.org_id, user_id: old.user_id, message: old.message, updated: now, steps: run.steps.slice(0, 1), next: { at: now + 3000, to: 'done' } })
    node.data.runs.unshift(run)
    node.data.runs.sort(newestFirst)
    record(node, now, 'run', inControl(claims), `Retried run ${old.id} as ${run.id}`, { reason: claims.reason! })
    return { result: { run: run.id } }
  }),

  change('POST', 'pause', 'pause', Bodies.pause, (node, { claims, now }, { agent }) => {
    if (agent !== null && !node.data.agents.some((a) => a.name === agent)) return notFound()
    if (!node.data.pauses.some((p) => p.agent === agent && p.via === 'control')) {
      node.data.pauses.push({ agent, since: now, ...inControl(claims), reason: claims.reason! })
      record(node, now, 'pause', inControl(claims), agent === null ? 'Paused all agents' : `Paused ${agent}`, { reason: claims.reason! })
      // Working runs stop before their next step. Waiting ones keep waiting
      for (const run of node.data.runs) {
        if (run.status === 'running' && (agent === null || run.agent === agent) && run.next?.to !== 'stopped') { run.next = { at: now + 1000, to: 'paused' }; run.updated = now }
      }
    }
    return { result: { agent, paused: true } }
  }),

  change('POST', 'resume', 'pause', Bodies.pause, (node, { claims, now }, { agent }) => {
    if (agent !== null && !node.data.agents.some((a) => a.name === agent)) return notFound()
    const covering = node.data.pauses.filter((p) => agent === null || p.agent === null || p.agent === agent)
    const mine = covering.filter((p) => p.via === 'control' && (agent === null || p.agent === agent))
    if (mine.length === 0) {
      if (covering.some((p) => p.via !== 'control')) return fail('paused_by_client', 'The client paused this, and only the client can resume it')
      if (covering.length) return wrongState('All agents are paused. Resume all of them')
      return { result: { agent, paused: false } }
    }
    node.data.pauses = node.data.pauses.filter((p) => !mine.includes(p))
    record(node, now, 'resume', inControl(claims), agent === null ? 'Resumed all agents' : `Resumed ${agent}`, { reason: claims.reason! })
    return { result: { agent, paused: agent === null ? node.data.pauses.length > 0 : paused(node, agent) } }
  }),

  change('PUT', 'agents/([^/]+)/tools/([^/]+)', 'tools', Bodies.tool, (node, { params, claims, now }, { mode, expected }) => {
    const t = node.data.agents.find((a) => a.name === params[0])?.tools.find((x) => x.name === params[1])
    if (!t) return notFound()
    if (t.mode !== expected) return changedState()
    const next = mode ?? t.file_mode
    if (STRICTNESS[next] < STRICTNESS[t.file_mode]) return fail('looser', 'A tool can’t be looser than the agents file says')
    record(node, now, 'tool', inControl(claims), `Set ${params[0]}/${t.name}`, { before: t.mode, after: next, reason: claims.reason! })
    t.mode = next
    return { result: { mode: next } }
  }),

  change('PUT', 'view', 'view', Bodies.view, (node, { claims, now }, { parts, expected }) => {
    const ids = Object.keys(parts)
    const found = ids.map((id) => node.data.view.parts.find((p) => p.id === id))
    if (!ids.length || found.some((p) => !p) || Object.keys(expected).length !== ids.length || ids.some((id) => !Object.hasOwn(expected, id))) return invalid()
    if (found.some((p) => p!.shown !== expected[p!.id])) return changedState()
    for (const p of found) p!.shown = parts[p!.id] ?? p!.file_shown
    Object.assign(node.data.view, { changed_at: now, by: claims.name, via: 'control' })
    const listed = (shown: boolean) => found.filter((p) => p!.shown === shown).map((p) => p!.name.toLowerCase()).join(', ')
    const what = ['Changed what the client sees', ...(listed(true) ? [`Shown: ${listed(true)}`] : []), ...(listed(false) ? [`Hidden: ${listed(false)}`] : [])].join('. ')
    record(node, now, 'other', inControl(claims), what.slice(0, 500), { reason: claims.reason! })
    return { result: { parts: Object.fromEntries(node.data.view.parts.map((p) => [p.id, p.shown])) } }
  }),

  change('PUT', 'limits/([^/]+)', 'set_limits', Bodies.limit, (node, { params, claims, now }, { value, expected }) => {
    const { data: name } = LimitName.safeParse(params[0])
    if (!name) return notFound()
    const limit = node.data.limits[name]
    if (limit.value !== expected) return changedState()
    const next = value ?? limit.file_value
    if ((name === 'model_calls_per_run' || name === 'runs_per_minute') && !Number.isInteger(next)) return invalid()
    if (next > limit.ceiling) return fail('above_ceiling', 'Above the ceiling set at the node')
    record(node, now, 'limit', inControl(claims), `Set the limit ${name}`, { before: String(limit.value), after: String(next), reason: claims.reason! })
    limit.value = next
    return { result: { value: next } }
  }),
]
