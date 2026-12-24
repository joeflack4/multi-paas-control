/** What the pages and Control's own server say to each other. All under /api, JSON. Errors are `ApiError`. */
import { z } from 'zod'
import type { Agents, Change, Check, Limits, Metrics, Run, RunLine, RunText, Status, View } from './node-protocol.ts'
import type { SiteRequest, SiteRequestState } from './site-contract.ts'

export const Role = z.enum(['viewer', 'helper', 'owner'])
export type Role = z.infer<typeof Role>
export const ROLE_ORDER: Role[] = ['viewer', 'helper', 'owner']

/**
 * 401 signed_out. 403 not_allowed, passkey_needed. 404 not_found, unsupported. 409 changed (look again), expired (preview again), switched_off,
 * changes_off, text_off, decisions_off. 422 invalid. 429 too_many. 502 unreachable (nothing was sent, or it was only a question), bad_answer.
 * A confirm whose request was sent and got no clear answer is never an error: it's an ActionResult with `unsure`.
 */
export const Code = z.enum(['signed_out', 'not_allowed', 'passkey_needed', 'not_found', 'unsupported', 'changed', 'expired', 'switched_off',
  'changes_off', 'text_off', 'decisions_off', 'call_view', 'invalid', 'too_many', 'unreachable', 'bad_answer', 'failed'])
export interface ApiError { error: string; code: z.infer<typeof Code>; fields?: string[] }

/** GET /api/session. `setup`: nobody has an account yet, so a one-time setup link is needed. */
export interface Session { person: Person | null; setup: boolean; demo: boolean; call_view?: CallView | null }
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
  hint?: NodeHint | null
}
// GET  /api/nodes                -> {nodes: NodeLine[]}         Never wakes a node
// GET  /api/nodes/:node          -> NodeLine                    Never wakes a node
// POST /api/nodes/:node/refresh  {} -> NodeLine                 Asks the node now. A node that can't be reached is an answer, not an error
// These ask the node. 502 `unreachable`, 409 `switched_off`, 404 `not_found` or `unsupported`:
// GET /api/nodes/:node/runs?status&agent&org&reason_code&user&request_id&since&until&limit&cursor -> {runs: RunLine[], next: string | null}
// GET /api/nodes/:node/runs/:run -> Run
// GET /api/nodes/:node/agents -> Agents        GET /api/nodes/:node/limits -> Limits
// GET /api/nodes/:node/metrics?range=24h|7d|30d -> Metrics      GET /api/nodes/:node/view -> View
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
  // What the client sees in their own dashboard. Only the parts that are named change. `null`: what the file says
  z.strictObject({ type: z.literal('view.set'), node_id: z.string(), parts: z.record(z.string().min(1).max(120), z.boolean().nullable()) }),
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

export type { Agents, Change, Check, Limits, Metrics, Run, RunLine, RunText, Status, View }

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

// ---- Clients, calls and the call view ----

/** While on, the server gives this session nothing of any other client. */
export interface CallView { client_id: string; client_name: string }
export type ClientState = 'trial' | 'active' | 'paused' | 'ended'
export type ProblemState = 'open' | 'waiting' | 'solved' // waiting: for the client

export interface ClientInfo {
  id: string; name: string; plan: string; state: ClientState
  time_zone: string | null; app_url: string | null; dashboard_url: string | null
}
export interface ClientLine extends ClientInfo { open_problems: number; nodes: NodeLine[] }
export interface Contact { id: string; name: string; role: string; email: string; phone: string; reach: string }
export interface Note { id: string; body: string; person: string; created_at: string; changed_at: string | null }
export interface Problem {
  id: string; client_id: string; client_name: string; title: string; state: ProblemState
  since: string; solved_at: string | null; node_id: string | null; node_label: string | null
}
export interface Call {
  id: string; client_id: string; client_name: string; node_id: string | null; person: string
  started_at: string; ended_at: string | null; notes: string; outcome: string | null; left_to_do: string
  done: RecordLine[] // What the person did for this client during the call, oldest first. From the record
}
export interface ClientDetail { client: ClientInfo; contacts: Contact[]; notes: Note[]; problems: Problem[]; nodes: NodeLine[]; calls: Call[] }
export interface Home {
  problems: Problem[] // Not solved, oldest first
  nodes: NodeLine[] // Not healthy. Runs that wait for a person are in their last answers
  waiting: NodeLine[] // With runs that wait for a person, as last answered
  calls: Call[] // Started in the last 7 days, newest first
  deletions: SiteDeletion[] | null // By the site, about clients, that nobody has ticked off. Null in the call view
  requests: SiteRequestLine[] | null // From the public site, that nobody looked at yet. Null in the call view
}
// GET  /api/home -> Home                                   Never asks a node
// GET  /api/clients -> {clients: ClientLine[]}             GET /api/clients/:client -> ClientDetail
// Owner: POST /api/clients {name, ...} -> {id}             POST /api/clients/:client {name, plan, state, time_zone, app_url, dashboard_url}
// Owner: POST /api/clients/:client/contacts {name, role, email, phone, reach}, .../contacts/:contact (same), .../contacts/:contact/remove
// Helper: POST /api/clients/:client/notes {body}, .../notes/:note {body}, .../notes/:note/remove
// Helper: POST /api/clients/:client/problems {title, state, node_id}, .../problems/:problem (same)
// Helper: POST /api/clients/:client/calls {node_id?, call_view?}            One call at a time for each person, else 409 `changed`
// GET  /api/calls/current -> {call: Call | null}           Helper: POST /api/calls/current/notes {call_id, notes}
// Helper: POST /api/calls/current/end {call_id, notes, outcome, left_to_do, add_problem}
// POST /api/clients/:client/call-view {}                   POST /api/call-view/leave {}. In the view, anything not about its client is 404 or 403 `call_view`

// --- Alerts across clients (docs/alerts.md)

export type AlertKind = 'down' | 'failures' | 'limit' | 'approval' | 'payment'
export interface Alert {
  id: number
  kind: AlertKind
  level: 'bad' | 'warning'
  client_id: string; client_name: string
  node_id: string | null; node_label: string | null // Null for one about the client, such as a payment
  title: string // What is wrong, in a few words
  detail: string // The numbers, in plain words. Never anything that a node or a customer wrote
  sure: string // How sure Control is, and why
  since: string
  known_at: string // The newest word that says it's so. Not "now": Control may not have asked since
  cant_check: string | null // Why nothing newer can be known at the moment
  to: string // Where to look, in the app
  came_back: number // So often it was over for less than half an hour and came back
  seen: { at: string; by: string } | null // Somebody marked it. It stays where it is
  closed: { at: string; why: string } | null
}
/** A node, or with `node_id` null a client, whose alerts couldn't be worked out just now: what is shown of it may be old or missing. */
export interface Unchecked { client_id: string; client_name: string; node_id: string | null; node_label: string | null }
/** `open` and `closed` hold at most 100 each. `open_total` counts all the open ones that were asked for. */
export interface Alerts { open: Alert[]; closed: Alert[]; open_total: number; unchecked: Unchecked[] }
// GET  /api/alerts?client&node                      -> Alerts. Worst first; closed in the last 7 days, newest first. Never asks a node.
//                                                      With `node`, also what is about its client, such as a payment
// Helper: POST /api/clients/:client/alerts/:alert/seen {} -> {ok: true}                    Is in the record

// --- Requests from the public site, events from nodes, and setups

export type SiteState = SiteRequestState['state']

/** What the node said by itself after its last answer. Only a hint: the next answer wins. */
export interface NodeHint { at: string; type: string; what: string }
export interface NodeEventLine { n: number; id: string; at: string; received_at: string; type: string; what: string; data: Record<string, string | number | boolean | null> }
// GET /api/nodes/:node/events?type&since&limit&before -> {events: NodeEventLine[], next: number | null, hint: NodeHint | null}, newest first. Never wakes a node.
// `at` is the node's own time, but never later than when the event came

/** The contents of a request, its payments and everything else a customer typed: shown as plain text only. */
export interface SitePaymentLine { event_id: string | null; at: string; plan: string | null; payment: SiteRequest['payment'] } // No event_id: it came with a request
export interface SiteRequestLine {
  request_id: string; kind: SiteRequest['kind']; company: string | null; contact_name: string | null; contact_email: string; contact_email_verified: boolean
  plan: string | null; sensitive_data: NonNullable<SiteRequest['node']>['sensitive_data'] | null
  payment: SiteRequest['payment'] // How it stands now: the newest word about this customer
  state: SiteState; received_at: string; updated_at: string
  client: { id: string; name: string } | null
  delete_after: string | null // When Control deletes it if the site says nothing more. Null for a client
}
export interface SiteRequestFull extends SiteRequestLine {
  deleted_at: null; contents: SiteRequest; message: string; node_url: string | null; payments: SitePaymentLine[]; setup_id: string | null
}
/** What stays of a request when the site asked to delete it. */
export interface SiteRequestGone { request_id: string; state: SiteState; deleted_at: string; client: ClientName | null; setup_id: string | null }
/** The site deleted what it had sent about a customer who is a client by now. `request_id` null: everything. */
export interface SiteDeletion { delete_id: string; at: string; request_id: string | null; client: ClientName }
export interface ClientName { id: string; name: string }
export interface PublicKeyLine { kid: string; public_key: string; created_at: string; retired_at: string | null }
// GET  /api/requests/:request                        -> SiteRequestFull | SiteRequestGone
// POST /api/requests/:request/answer {state, message, node_url} -> SiteRequestFull      What the customer sees. Owners
// POST /api/requests/:request/client {client_id, name | null}   -> SiteRequestFull      With a name: a new client. Owners
// POST /api/site-deletions/:deletion/seen {}         -> {ok: true}                     Takes it off Home. Owners
// GET  /api/site-keys                                -> {keys: PublicKeyLine[]}

export const Agreed = z.strictObject({ connection: z.enum(['full', 'read', 'off']), database: z.enum(['neon', 'cloudsql']) })
export type Agreed = z.infer<typeof Agreed>
/** you: a person. control: Control does it. later: by hand for now, can be automated. */
export type StepWho = 'you' | 'control' | 'later'
export interface SetupStep {
  step: string; title: string; about: string; who: StepWho
  waits_for: string[] // Titles of steps that aren't done
  may_skip: boolean
  state: 'open' | 'done' | 'skipped'; note: string; done_at: string | null; done_by: string | null
}
export interface SetupLine extends Agreed {
  id: string; client: ClientName; request_id: string | null; node_id: string | null
  created_at: string; created_by: string; finished_at: string | null; done: number; steps_total: number; next: string | null
}
export interface Setup extends SetupLine {
  steps: SetupStep[]
  node: { label: string; base_url: string } | null
  settings: { name: string; value: string }[] | null // For the node's deployment. Nothing secret
  file: string // The client's file, as text to copy
  event_keys: PublicKeyLine[]
}
export interface SetupFinding { ok: boolean; words: string }
// GET  /api/setups                                   -> {setups: SetupLine[], clients: ClientName[]}
// POST /api/setups {client_id, request_id | null, connection, database} -> Setup
// GET  /api/setups/:setup                            -> Setup
// POST /api/setups/:setup/agreed Agreed              -> Setup
// POST /api/setups/:setup/steps/:step {state?, note?} -> Setup          Not for the steps that Control does
// POST /api/setups/:setup/check {step: 'contact' | 'last'} -> {findings: SetupFinding[], setup: Setup}      Asks the node

const newId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,59}$/)
const typed = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]*$/u)
const kid = z.string().regex(/^[\w.-]{1,64}$/)
const publicKey = z.string().regex(/^[\w-]{43}$/)
export const ClientId = newId
/** Two-step actions that Control does itself, without asking a node. Through the same routes as ActionRequest. Owners, with the passkey. */
export const LocalAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('node.create'), setup_id: z.string(), node_id: newId, label: typed, environment: z.enum(['production', 'test']), base_url: z.string().min(1).max(300), region: typed.nullable() }),
  z.strictObject({ type: z.literal('event_key.add'), node_id: z.string(), kid, public_key: publicKey }),
  z.strictObject({ type: z.literal('event_key.retire'), node_id: z.string(), kid }),
  z.strictObject({ type: z.literal('site_key.add'), kid, public_key: publicKey }),
  z.strictObject({ type: z.literal('site_key.retire'), kid }),
])
export type LocalAction = z.infer<typeof LocalAction>
export type AnyAction = ActionRequest | LocalAction

// --- Lists in pages, and lines that can't be shown (the break-in test)

/** `next`: what to send as `before` for the older ones. `skipped`: so many here can't be shown, because what is kept of them makes no sense. */
export interface SiteRequests { requests: SiteRequestLine[]; next: string | null; skipped: number }
/** `next`: what to send as `skip` for the older ones. */
export interface SitePayments { payments: SitePaymentLine[]; next: number | null }
export interface SiteRequestFull { payments_next: number | null }
export interface Home { requests_more: boolean; requests_skipped: number; deletions_more: boolean }
// GET  /api/requests?client&state&before             -> SiteRequests, newest first, without the deleted ones
// GET  /api/requests/:request/payments?skip          -> SitePayments, newest first       GET /api/clients/:client/payments?skip -> SitePayments

// --- Wrong answers: what is unusual against the week before

/** `refusals`, `unconfirmed`, `handovers`, `refused_claims`: for each 100 finished runs. `failures`: of 100 ended runs. `p50`, `p95`: seconds. `cost`: dollars for each run. */
export type AnswerMetric = 'refusals' | 'unconfirmed' | 'handovers' | 'refused_claims' | 'failures' | 'p50' | 'p95' | 'cost'
export type AnswerWord = 'much_higher' | 'higher' | 'same' | 'lower' | 'much_lower' | 'too_few' | 'not_counted' | 'left_out'
export interface AnswerRow { metric: AnswerMetric; now: number | null; before: number | null; word: AnswerWord }
/**
 * `runs`: all that ended. `done`: those that finished.
 * `left_out`: the node left out its oldest runs, so there is no comparison. `before`: only the older side reaches that far, and the rows
 * have their `now`. `both`: the newer side too, and there are no rows.
 */
export interface AnswerSpan { rows: AnswerRow[]; runs: { now: number; before: number }; done: { now: number; before: number }; left_out?: 'before' | 'both' }
/** The last change to the node's version, a tool or a limit. `too_old`: more than 7 days ago. `unknown`: the node gives no changes. */
export type SinceChange =
  | { state: 'compared'; at: string; kind: Change['kind']; what: string; span: AnswerSpan }
  | { state: 'too_old'; at: string; kind: Change['kind']; what: string }
  | { state: 'none' }
  | { state: 'unknown'; why: z.infer<typeof Code> }
export interface Answers { week: AnswerSpan; change: SinceChange }
export interface Overview { answers: Part<Answers> }
