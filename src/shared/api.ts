/** What the pages and Control's own server say to each other. All under /api, JSON. Errors are `ApiError`. */
import { z } from 'zod'
import type { Agents, Change, Check, Limits, Metrics, Run, RunLine, RunText, Status } from './node-protocol.ts'

export const Role = z.enum(['viewer', 'helper', 'owner'])
export type Role = z.infer<typeof Role>
export const ROLE_ORDER: Role[] = ['viewer', 'helper', 'owner']

/**
 * 401 signed_out. 403 not_allowed, passkey_needed. 404 not_found, unsupported. 409 changed (look again), expired (preview again), switched_off,
 * changes_off, text_off, decisions_off. 422 invalid. 429 too_many. 502 unreachable (nothing was sent, or it was only a question), bad_answer.
 * A confirm whose request was sent and got no clear answer is never an error: it's an ActionResult with `unsure`.
 */
export const Code = z.enum(['signed_out', 'not_allowed', 'passkey_needed', 'not_found', 'unsupported', 'changed', 'expired', 'switched_off',
  'changes_off', 'text_off', 'decisions_off', 'invalid', 'too_many', 'unreachable', 'bad_answer', 'failed'])
export interface ApiError { error: string; code: z.infer<typeof Code>; fields?: string[] }

/** GET /api/session. `setup`: nobody has an account yet, so a one-time setup link is needed. */
export interface Session { person: Person | null; setup: boolean; demo: boolean }
export interface Person { id: string; name: string; role: Role; may_read_text: boolean; may_decide: boolean }
// Every request that isn't a GET sends the header `X-Control: 1`.
// POST /api/auth/register/options  {token, name?}  -> WebAuthn options    POST /api/auth/register/verify  {token, response} -> Session
// POST /api/auth/login/options     {}              -> WebAuthn options    POST /api/auth/login/verify     {response} -> Session
// POST /api/auth/again/options     {for: PasskeyFor} -> WebAuthn options  POST /api/auth/again/verify     {response} -> {ok: true}
// POST /api/auth/logout            {}              -> {ok: true}
// A GET that the page sends by itself, with nobody touching it, has the header `X-Control-Auto: 1`. It doesn't keep the session open.
/** What the passkey is asked for again. One use opens this one action, or one look at this run's text, once and within 5 minutes. Signing in doesn't count. */
export const PasskeyFor = z.union([
  z.strictObject({ action: z.string().regex(/^[0-9a-f]{32}$/) }),
  z.strictObject({ text: z.strictObject({ node_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/), run_id: z.string().regex(/^[0-9a-f]{32}$/) }) }),
])
export type PasskeyFor = z.infer<typeof PasskeyFor>

/**
 * How Control sees a node. Worked out by the server from its last answer.
 * unknown: never asked. unreachable: the last try failed. switched_off: by the client.
 */
export type NodeState = 'healthy' | 'attention' | 'unhealthy' | 'unreachable' | 'switched_off' | 'unknown'
export interface NodeLine {
  id: string; client_id: string; client_name: string; label: string
  environment: 'production' | 'test'; host: string; region: string | null; database: string
  state: NodeState; why: string | null // One short line, such as "3 of 8 runs failed since 10:05"
  status: Status | null // The last answer, also while it can't be reached. Null if never asked, or switched off by the client
  seen_at: string | null; tried_at: string | null // When it last answered, and when Control last tried
  switched_off_since: string | null
  time_zone: string | null // The client's, such as "Europe/Berlin". Null if not known
}
// GET  /api/nodes                -> {nodes: NodeLine[]}         Never wakes a node
// GET  /api/nodes/:node          -> NodeLine                    Never wakes a node
// POST /api/nodes/:node/refresh  {} -> NodeLine                 Asks the node now. A node that can't be reached is an answer, not an error
// These ask the node. 502 `unreachable`, 409 `switched_off`, 404 `not_found` or `unsupported`:
// GET /api/nodes/:node/runs?status&agent&org&reason_code&user&request_id&since&until&limit&cursor -> {runs: RunLine[], next: string | null}
// GET /api/nodes/:node/runs/:run -> Run
// GET /api/nodes/:node/agents -> Agents        GET /api/nodes/:node/limits -> Limits
// GET /api/nodes/:node/metrics?range=24h|7d|30d -> Metrics
// GET /api/nodes/:node/changes?cursor -> {changes: Change[], next: string | null}      GET /api/nodes/:node/check -> Check
// POST /api/nodes/:node/runs/:run/text  {reason} -> RunText     Needs may_read_text, and a passkey use for this look (403 `passkey_needed`). Is in the record

/** Two steps for everything that reaches a node, a key, a person's rights or hosting. */
export const ActionRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('run.stop'), node_id: z.string(), run_id: z.string() }),
  z.strictObject({ type: z.literal('run.decide'), node_id: z.string(), run_id: z.string(), approval_id: z.string(), approve: z.boolean() }),
  z.strictObject({ type: z.literal('run.retry'), node_id: z.string(), run_id: z.string() }),
  z.strictObject({ type: z.literal('agent.pause'), node_id: z.string(), agent: z.string().nullable() }),
  z.strictObject({ type: z.literal('agent.resume'), node_id: z.string(), agent: z.string().nullable() }),
  z.strictObject({ type: z.literal('tool.set'), node_id: z.string(), agent: z.string(), tool: z.string(), mode: z.enum(['ask', 'off']).nullable() }),
  z.strictObject({ type: z.literal('limit.set'), node_id: z.string(), limit: z.string(), value: z.number().positive().nullable() }),
])
export type ActionRequest = z.infer<typeof ActionRequest>
/** POST /api/actions/preview {action: ActionRequest} -> ActionPreview. Changes nothing. */
export interface ActionPreview {
  id: string
  title: string // Also the label of the confirm button, so an action: "Stop this run"
  effects: string[] // What will happen, in plain words
  before: string | null; after: string | null
  warnings: string[]
  passkey: boolean // The passkey is asked first, for this action (/api/auth/again)
  passkey_why: string | null // Why, such as "You made 5 changes in the last 10 minutes, so each further one needs your passkey"
  expires_at: string
}
/** POST /api/actions/:id/confirm {reason} -> ActionResult. Once, by the same person. 409 `changed`: look again. 403 `passkey_needed`, also when the preview didn't say so: many changes were made in between. */
export interface ActionResult { id: string; state: 'done' | 'refused' | 'unsure'; message: string; result: Record<string, unknown> | null }

/** `person` is an id or a name, `kind` a kind or its start, such as `action`. GET /api/record?node&client&person&kind&before&limit -> {lines: RecordLine[], next: number | null}, newest first */
export interface RecordLine {
  n: number; at: string; person: string; kind: string // Such as "action.confirmed", "text.read", "auth.login"
  node_id: string | null; node_label: string | null; client_id: string | null
  what: string; reason: string | null; outcome: 'ok' | 'started' | 'refused' | 'failed' | 'unsure'
}
/** GET /api/record/check -> are all lines unchanged? */
export interface RecordCheck { ok: boolean; lines: number; broken_at: number | null }

export type { Agents, Change, Check, Limits, Metrics, Run, RunLine, RunText, Status }

// --- The call: overview, find the fault, summary for the client

/**
 * One thing that is unusual. Shares are 0 to 1, times seconds, cost dollars for each run. `since` null: this week against the week before.
 * `unconfirmed` is there only if the node counts it.
 */
export interface Unusual { metric: 'refusals' | 'failures' | 'unconfirmed' | 'p50' | 'p95' | 'cost'; before: number; after: number; since: { at: string; kind: Change['kind'] } | null }
/** A part of an answer that a node may not give, with the reason why not. */
export type Part<T> = { ok: true; value: T } | { ok: false; why: z.infer<typeof Code> }
export interface FailureGroup { reason_code: string; count: number; began_at: string; latest_at: string; latest_run: string }
export interface TimelineLine {
  at: string; from: 'node' | 'control'; by: string; via: Change['via']; what: string
  before: string | null; after: string | null; reason: string | null; outcome: RecordLine['outcome'] | null
}
export interface WaitingRun { id: string; agent: string; tool: string | null; since: string }
/** GET /api/nodes/:node/overview -> Overview. Asks the node. A part it can't give says why. */
export interface Overview {
  failures: Part<{ groups: FailureGroup[]; total: number; more: boolean }>
  timeline: { lines: TimelineLine[]; node: Part<null> } // Control's own lines are there also when the node gives none
  waiting: Part<WaitingRun[]>
  limits: Part<Limits['limits']>
  unusual: Part<Unusual[]>
}
export interface Finding {
  id: string; severity: 'critical' | 'warning' | 'info'
  title: string; means: string; next: string
  at: string | null // Since when
  to: string | null // Where to look, under the node's page, such as "runs?status=failed"
}
/** POST /api/nodes/:node/faults {} -> Faults. All checks at once, worst first. */
export interface Faults { findings: Finding[]; checked_at: string; not_checked: string[] }
/** POST /api/nodes/:node/summary {} -> Summary. Made from counts and codes only. Helpers and owners. Is in the record. */
export interface Summary { text: string; made_at: string }
