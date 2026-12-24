/** What Control and a node say to each other. The words are in docs/node-protocol.md. */
import { z } from 'zod'
import { At as at, LINE, LINES } from './checks.ts'

export const PROTOCOL = 1
export const PASS_SECONDS = 60

const text = (max: number) => z.string().max(max).regex(LINE)
const count = z.number().int().nonnegative()
const usd = z.number().nonnegative()
const name = text(120).min(1)
/** What a person or a program wrote. May have tabs and line breaks. */
const words = z.string().max(500).regex(LINES)

export const RunStatus = z.enum(['running', 'waiting_for_approval', 'done', 'failed', 'stopped'])
export const ReasonCode = z.enum([
  'cost_limit_run', 'cost_limit_day', 'cost_limit_company', 'too_many_steps', 'model_unreachable', 'model_error',
  'tool_failed', 'tool_unsure', 'check_failed', 'cut_off', 'stopped_by_person', 'paused', 'refused', 'other',
]).catch('other')
export const ToolMode = z.enum(['on', 'ask', 'off'])
export const ConnectionMode = z.enum(['full', 'read', 'off'])
export const Health = z.enum(['healthy', 'unhealthy', 'unknown'])
export const Can = z.enum(['agents', 'limits', 'runs', 'metrics', 'changes', 'check', 'text', 'stop', 'decide', 'retry', 'pause', 'tools', 'set_limits', 'events', 'view'])

/** `decisions`: may Control approve or refuse a run? Missing means no. `text_until`: when `text` goes off by itself. */
export const Connection = z.object({
  mode: ConnectionMode, text: z.boolean(), decisions: z.boolean().optional(), text_until: at.nullish(), since: at.nullable(), by: name.nullable(),
})

/** Who did something: a person or program at the client, somebody in Control, or the node itself. */
export const Via = z.enum(['client', 'control', 'node'])
/** `reason` is what a person wrote about the pause, for others to read. */
export const Pause = z.object({ agent: name.nullable(), since: at, by: name, via: Via, reason: words.nullable() })

export const LimitName = z.enum(['model_calls_per_run', 'usd_per_run', 'usd_per_day', 'usd_per_day_per_company', 'runs_per_minute'])
/** `value` holds now. `file_value` is what the node was deployed with. Control can't go above `ceiling`. */
export const Limit = z.object({ name: LimitName, value: z.number(), file_value: z.number(), ceiling: z.number(), used: z.number().nullable() })

export const Status = z.object({
  protocol: z.number().int(), node: name, version: name, commit: text(64).nullable(),
  started_at: at, deployed_at: at.nullable(), now: at,
  services: z.array(z.object({ name, kind: name, health: Health, detail: words.nullable() })).min(1).max(20),
  connection: Connection,
  can: z.array(text(40)).max(60),
  pauses: z.array(Pause).max(100),
  counts: z.object({ running: count, waiting: count, runs_24h: count, failed_24h: count, oldest_waiting_at: at.nullable(), last_run_at: at.nullish() }),
  /** Requests of the client's app that the node refused. Missing: the node doesn't count them. */
  app_refused_24h: z.object({ wrong_key: count, too_many: count, invalid: count }).nullish(),
  today: z.object({ usd, usd_limit: usd }),
  model: name,
})

export const RunLine = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/), org_id: name, user_id: name, agent: name, agent_version: name, model: name,
  status: RunStatus, reason_code: ReasonCode.nullable(), outcome: name.nullable(), confirmed: z.boolean().nullable(),
  stopping: z.boolean(), // Somebody asked it to stop, and it hasn't yet
  waiting_for: name.nullable(), // The tool that a person has to decide about
  model_calls: count, tokens_in: count, tokens_out: count, cost_usd: usd, created_at: at, updated_at: at, ended_at: at.nullable(),
})
export const Runs = z.object({ runs: z.array(RunLine).max(100), next: z.string().max(300).nullable() })

/** Steps without text. `*_chars` tell how long the left-out text is. */
export const Step = z.object({
  n: count, at, kind: z.enum(['scope', 'model', 'tool', 'approval', 'finish', 'other']).catch('other'),
  tool: name.nullable(), rule: words.nullable(), refused: z.boolean().nullable(), approved: z.boolean().nullable(), by: name.nullable(), via: Via.nullable(),
  outcome: name.nullable(), tokens_in: count.nullable(), tokens_out: count.nullable(), cost_usd: usd.nullable(), ms: count.nullable(),
  arguments_chars: count.nullable(), result_chars: count.nullable(), text_chars: count.nullable(), error: z.boolean().nullable(),
})
export const Run = RunLine.extend({
  request_id: name, message_chars: count, answer_chars: count.nullable(), tools: z.record(name, z.enum(['ask', 'off'])),
  approval: z.object({ id: name, tool: name, title: name, arguments_chars: count, evidence: z.array(z.object({ ok: z.boolean() })) }).nullable(),
  steps: z.array(Step).max(500),
  /** May it be retried? If not, why. The node decides again when asked. */
  retry: z.object({ ok: z.boolean(), why: words.nullable() }),
})

export const RunText = z.object({
  id: z.string(), message: z.string(), answer: z.string().nullable(), reason: z.string().nullable(),
  approval: z.object({ arguments: z.unknown(), evidence: z.array(z.object({ check: z.string(), ok: z.boolean(), detail: z.string() })) }).nullable(),
  steps: z.array(z.object({ n: count, text: z.string().nullable(), arguments: z.unknown().nullable(), result: z.unknown().nullable() })).max(500),
})

export const Agents = z.object({
  agents: z.array(z.object({
    name, version: name, paused: z.boolean(),
    tools: z.array(z.object({ name, title: name, changes: z.boolean(), file_mode: ToolMode, mode: ToolMode })).max(200),
  })).max(100),
})
export const Limits = z.object({ limits: z.array(Limit).max(50) })

export const Metrics = z.object({
  bucket: z.enum(['hour', 'day']),
  points: z.array(z.object({
    at, done: count, /** Those of `done` with the outcome `refused` */ refused: count, failed: count, stopped: count, cost_usd: usd, tokens_in: count, tokens_out: count,
    seconds_p50: z.number().nullable(), seconds_p95: z.number().nullable(), tool_calls: count, tool_failures: count,
    /** Those of `done` that the app's check didn't confirm. Missing: no agent has a check */ unconfirmed: count.optional(),
    /** Those of `done` with an outcome that is neither a success of the agent nor `refused` */ handed_over: count.optional(),
    /** Runs of `done` where the agent said done and the app's check disagreed at least once. Missing: no agent has a check */ refused_claims: count.optional(),
  })).max(800),
  /** Only if the node left out its oldest runs: points before this time are too low. It may be after the last point */
  complete_from: at.optional(),
})

export const Change = z.object({
  id: name, at, kind: z.enum(['started', 'version', 'limit', 'tool', 'pause', 'resume', 'connection', 'run', 'text', 'other']).catch('other'),
  by: name, via: Via, what: words, before: words.nullable(), after: words.nullable(), reason: words.nullable(),
})
export const Changes = z.object({ changes: z.array(Change).max(200), next: z.string().max(300).nullable() })

export const Check = z.object({
  checks: z.array(z.object({ name, ok: z.boolean().nullable(), detail: words, ms: count.nullable() })).max(50),
})

/** What the client's own people see in their node's dashboard. Joe chooses. `file_shown` is what the deployment says. */
export const View = z.object({
  parts: z.array(z.object({ id: name, name, shown: z.boolean(), file_shown: z.boolean() })).max(60),
  changed_at: at.nullable(), by: name.nullable(), via: Via.nullable(),
})
export type View = z.infer<typeof View>

const actionId = z.string().regex(/^[0-9a-f]{32}$/)
export const Bodies = {
  stop: z.strictObject({ action_id: actionId }),
  decide: z.strictObject({ action_id: actionId, approval_id: name, approve: z.boolean() }),
  retry: z.strictObject({ action_id: actionId }),
  pause: z.strictObject({ action_id: actionId, agent: name.nullable() }),
  tool: z.strictObject({ action_id: actionId, mode: z.enum(['ask', 'off']).nullable(), expected: ToolMode }),
  /** `null`: what the file says. `expected` has the same ids, with what the person saw. */
  view: z.strictObject({ action_id: actionId, parts: z.record(name, z.boolean().nullable()), expected: z.record(name, z.boolean()) }),
  limit: z.strictObject({ action_id: actionId, value: z.number().positive().nullable(), expected: z.number() }),
}
export const Done = z.object({ ok: z.literal(true), action_id: actionId, result: z.record(z.string(), z.unknown()) })

export const ErrorCode = z.enum([
  'wrong_pass', 'switched_off', 'changes_off', 'text_off', 'decisions_off', 'not_found', 'unsupported', 'changed', 'maybe_done',
  'looser', 'above_ceiling', 'invalid', 'too_many', 'wrong_state', 'paused', 'paused_by_client', 'node_fault',
])
export const NodeError = z.object({ error: words, code: z.string().max(40), since: at.nullish() })

export const EventType = z.enum(['started', 'run_failed', 'run_waiting', 'limit_near', 'limit_reached', 'service_unhealthy', 'service_healthy', 'connection_changed', 'changed'])
export const NodeEvents = z.strictObject({
  events: z.array(z.strictObject({
    id: z.string().regex(/^[0-9a-f]{32}$/), at, type: EventType,
    data: z.record(text(40), z.union([words, z.number(), z.boolean(), z.null()])),
  })).min(1).max(100),
})

/**
 * What each type of event may hold, as in docs/node-protocol.md. A field that isn't named here is left out when it comes in,
 * so that no text of a user gets in by mistake. One that is here has to be a value we know.
 */
const some = name.nullish()
const limitEvent = z.object({ limit: LimitName, used: usd, value: usd }).partial()
const serviceEvent = z.object({ service: some, detail: words.nullish() })
export const EventData = {
  started: z.object({ version: some, commit: text(64).nullish() }),
  run_failed: z.object({ run: some, agent: some, reason_code: ReasonCode.nullish() }),
  run_waiting: z.object({ run: some, agent: some, tool: some }),
  limit_near: limitEvent, limit_reached: limitEvent,
  service_unhealthy: serviceEvent, service_healthy: serviceEvent,
  // Decides whether anything else is taken from this node, so it has to be said
  connection_changed: z.object({ mode: ConnectionMode }),
  changed: z.object({ id: some, kind: Change.shape.kind.nullish(), by: some, via: Via.nullish(), what: words.nullish(), before: words.nullish(), after: words.nullish(), reason: words.nullish() }),
} satisfies Record<z.infer<typeof EventType>, z.ZodType>

export type Status = z.infer<typeof Status>
export type RunLine = z.infer<typeof RunLine>
export type Runs = z.infer<typeof Runs>
export type Run = z.infer<typeof Run>
export type RunText = z.infer<typeof RunText>
export type Agents = z.infer<typeof Agents>
export type Limits = z.infer<typeof Limits>
export type LimitName = z.infer<typeof LimitName>
export type Metrics = z.infer<typeof Metrics>
export type Change = z.infer<typeof Change>
export type Changes = z.infer<typeof Changes>
export type Check = z.infer<typeof Check>
export type NodeEvents = z.infer<typeof NodeEvents>
export type ReasonCode = z.infer<typeof ReasonCode>
