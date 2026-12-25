/** Routes about nodes. The list and one node come from the database. The rest asks the node. */
import { z } from 'zod'
import { checkNodeAlerts } from './alerts.ts'
import type { NodeHint, NodeLine } from '../shared/api.ts'
import { Agents, Changes, Check, Limits, Metrics, Run, RunStatus, Runs, RunText, Status, View } from '../shared/node-protocol.ts'
import type { Client, Db } from './db.ts'
import { noteOnCall } from './calls.ts'
import { hints } from './events.ts'
import { Refused, route } from './http.ts'
import type { NodeAnswer, NodeClient, NodeProblem } from './node-client.ts'
import { nodeState } from './node-state.ts'
import { addLine } from './record.ts'
import { takePasskeyUse } from './sessions.ts'
import { reason } from './words.ts'

export interface NodeRow {
  id: string; client_id: string; client_name: string; time_zone: string | null; label: string; environment: 'production' | 'test'; base_url: string; region: string | null; database: string
  status: unknown; seen_at: Date | null; tried_at: Date | null; problem: NodeProblem | null; switched_off_since: Date | null
}
const SELECT = `SELECT n.id, n.client_id, c.name AS client_name, c.time_zone, n.label, n.environment, n.base_url, n.region, n.database,
  s.status, s.seen_at, s.tried_at, s.problem, s.switched_off_since
  FROM nodes n JOIN clients c ON c.id = n.client_id LEFT JOIN node_snapshots s ON s.node_id = n.id`

export async function getNode(db: Client, id: string): Promise<NodeRow> {
  const { rows: [row] } = await db.query<NodeRow>(`${SELECT} WHERE n.id = $1`, [id])
  if (!row) throw new Refused(404, 'not_found', 'There is no such node')
  return row
}

function toLine(row: NodeRow, hint?: NodeHint): NodeLine {
  // Checked again: an older Control may have kept another shape
  const status = row.problem === 'switched_off' ? null : Status.safeParse(row.status).data ?? null
  const iso = (date: Date | null) => date?.toISOString() ?? null
  return {
    id: row.id, client_id: row.client_id, client_name: row.client_name, time_zone: row.time_zone, label: row.label, environment: row.environment,
    host: new URL(row.base_url).host, region: row.region, database: row.database,
    ...nodeState({ ...row, status }), status, seen_at: iso(row.seen_at), tried_at: iso(row.tried_at), switched_off_since: iso(row.switched_off_since),
    hint: hint ?? null,
  }
}
/** If something here can't be shown, the node is still in the list, and says so. */
function safeLine(row: NodeRow, hint?: NodeHint): NodeLine {
  try { return toLine(row, hint) } catch {
    return {
      id: row.id, client_id: row.client_id, client_name: row.client_name, time_zone: row.time_zone, label: row.label, environment: row.environment, host: '?', region: row.region, database: row.database,
      state: 'unknown', why: 'What Control keeps about this node can\'t be shown', status: null, seen_at: null, tried_at: null, switched_off_since: null, hint: null,
    }
  }
}
const withHint = async (db: Client, id: string) => safeLine(await getNode(db, id), (await hints(db, id)).get(id))

/** The list, from the database. Never wakes a node. */
export async function listNodes(db: Client, client: string | null): Promise<NodeLine[]> {
  const { rows } = await db.query<NodeRow>(`${SELECT} WHERE $1::text IS NULL OR n.client_id = $1 ORDER BY c.name, n.label, n.id`, [client])
  const said = await hints(db)
  return rows.map((row) => safeLine(row, said.get(row.id)))
}

/**
 * Keeps what an answer says about the node itself. `status` is there only when the status was asked.
 * Returns the answer. If the database can't hold what the node said, that is `bad_answer`, and kept as such.
 */
export async function keepAnswer<T>(db: Db, nodeId: string, answer: NodeAnswer<T>, status?: Status): Promise<NodeAnswer<T>> {
  try {
    await writeAnswer(db, nodeId, answer, status)
  } catch (error) {
    // 22, 23 and 54: the value was refused. Anything else is a fault of the database, not of the node
    if (!/^(22|23|54)/.test((error as { code?: string }).code ?? '')) throw error
    const bad = { ok: false, code: 'bad_answer', sure: false, since: null } as const
    await writeAnswer(db, nodeId, bad)
    return bad
  }
  await checkNodeAlerts(db, nodeId)
  return answer
}
async function writeAnswer(db: Db, nodeId: string, answer: NodeAnswer<unknown>, status?: Status) {
  if (status) {
    await db.query(
      `INSERT INTO node_snapshots (node_id, status, seen_at, tried_at) VALUES ($1, $2, now(), now())
       ON CONFLICT (node_id) DO UPDATE SET status = $2, seen_at = now(), tried_at = now(), problem = NULL, switched_off_since = NULL`, [nodeId, JSON.stringify(status)])
  } else if (!answer.ok) {
    await db.query(
      `INSERT INTO node_snapshots (node_id, tried_at, problem, switched_off_since) VALUES ($1, now(), $2, $3)
       ON CONFLICT (node_id) DO UPDATE SET tried_at = now(), problem = $2, switched_off_since = $3`, [nodeId, answer.code, answer.code === 'switched_off' ? answer.since : null])
  }
}
/** These say something about the node, whatever was asked. A wrong answer to one question doesn't. */
export const aboutNode = (answer: NodeAnswer<unknown>) => !answer.ok && !answer.cutShort && ['switched_off', 'unreachable', 'wrong_pass', 'node_fault'].includes(answer.code)

type Problem = [status: number, message: string, code?: Refused['code']]
/** What the pages get for each: the status, the words, and the code if it isn't the same one. */
const PROBLEMS: Record<NodeProblem, Problem> = {
  unreachable: [502, 'The node did not answer'],
  bad_answer: [502, 'The node\'s answer made no sense'],
  wrong_pass: [502, 'The node refused Control\'s key', 'bad_answer'],
  switched_off: [409, 'The client switched the connection off'],
  changes_off: [409, 'The client allows Control to look, but not to change anything'],
  text_off: [409, 'The client doesn\'t allow Control to see text'],
  decisions_off: [409, 'The client doesn\'t allow Control to approve or refuse for them'],
  not_found: [404, 'The node doesn\'t have this'],
  unsupported: [404, 'This node\'s version can\'t do this'],
  wrong_state: [409, 'The run is no longer in a state where this is possible', 'changed'],
  paused: [409, 'The agent is paused. Resume it first', 'changed'],
  paused_by_client: [403, 'The client paused this, so only the client can resume it', 'not_allowed'],
  node_fault: [502, 'The node has a fault, such as no database', 'bad_answer'],
  changed: [409, 'Something changed at the node in between. Look again'],
  maybe_done: [409, 'This run may have changed something already, so it can\'t be tried again', 'changed'],
  looser: [422, 'That is looser than the agent\'s file allows', 'invalid'],
  above_ceiling: [422, 'That is above the highest value the node allows', 'invalid'],
  invalid: [422, 'The node didn\'t accept this'],
  too_many: [429, 'The node gets too many requests. Wait a minute'],
}
/** In our words. A node's own words aren't passed on: they could hold anything. */
export const problemWords = (code: NodeProblem) => PROBLEMS[code][1]
export function problem(problem: NodeProblem) {
  const [status, message, code] = PROBLEMS[problem]
  return new Refused(status, code ?? (problem as Refused['code']), message)
}

interface Person { id: string; name: string }
/** Reads from a node, or refuses with a clear code. `fits`: is this an answer to what was asked? */
export async function read<S extends z.ZodType>(db: Db, ask: NodeClient, node: NodeRow, person: Person, path: string, schema: S, fits?: (value: z.output<S>) => boolean): Promise<z.output<S>> {
  let answer = await ask({ node, person, use: 'read', method: 'GET', path: `/control/v1${path}`, schema })
  if (answer.ok && fits && !fits(answer.value)) answer = NOT_THIS
  if (aboutNode(answer)) answer = await keepAnswer(db, node.id, answer)
  if (!answer.ok) throw problem(answer.code)
  return answer.value
}
/** An answer about another thing than the one that was asked for is no answer. */
const NOT_THIS = { ok: false, code: 'bad_answer', sure: false, since: null } as const
export const readRun = (db: Db, ask: NodeClient, node: NodeRow, person: Person, id: string) => read(db, ask, node, person, `/runs/${id}`, Run, (run) => run.id === id)
export async function readStatus(db: Db, ask: NodeClient, node: NodeRow, person: Person): Promise<NodeAnswer<Status>> {
  let answer = await ask({ node, person, use: 'read', method: 'GET', path: '/control/v1/status', schema: Status })
  if (answer.ok && answer.value.node !== node.id) answer = { ...NOT_THIS, other: true }
  if (!answer.ok && answer.cutShort) return answer
  return keepAnswer(db, node.id, answer, answer.ok ? answer.value : undefined)
}

const id = z.string().min(1).max(80)
export const runId = z.string().regex(/^[0-9a-f]{32}$/)
const short = z.string().min(1).max(120)
const at = z.iso.datetime({ offset: true })
const viewer = { role: 'viewer' } as const

const RANGES = { '24h': [24, 'hour'], '7d': [7 * 24, 'day'], '30d': [30 * 24, 'day'] } as const

export function nodeRoutes(ask: NodeClient) {
  const one = z.strictObject({ node: id })
  return [
    route('get', '/api/nodes', viewer, z.strictObject({}), async ({ db, only }) => ({ nodes: await listNodes(db, only) })),
    route('get', '/api/nodes/:node', viewer, one, async ({ db }, input) => withHint(db, input.node)),
    route('post', '/api/nodes/:node/refresh', viewer, one, async ({ db, person }, input) => {
      const node = await getNode(db, input.node)
      await noteOnCall(db, person, node, 'Asked the node how it is')
      await readStatus(db, ask, node, person)
      return withHint(db, input.node)
    }),

    route('get', '/api/nodes/:node/runs', viewer, z.strictObject({
      node: id, status: RunStatus.optional(), agent: short.optional(), org: short.optional(), reason_code: z.string().regex(/^[a-z_]{1,40}$/).optional(),
      user: short.optional(), request_id: short.optional(),
      since: at.optional(), until: at.optional(), limit: z.coerce.number().int().min(1).max(100).optional(), cursor: z.string().max(300).optional(),
    }), async ({ db, person }, { node, ...filters }) => {
      const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString()
      return read(db, ask, await getNode(db, node), person, `/runs${query && `?${query}`}`, Runs)
    }),
    route('get', '/api/nodes/:node/runs/:run', viewer, z.strictObject({ node: id, run: runId }), async ({ db, person }, input) =>
      readRun(db, ask, await getNode(db, input.node), person, input.run)),
    route('get', '/api/nodes/:node/agents', viewer, one, async ({ db, person }, input) => read(db, ask, await getNode(db, input.node), person, '/agents', Agents)),
    route('get', '/api/nodes/:node/limits', viewer, one, async ({ db, person }, input) => read(db, ask, await getNode(db, input.node), person, '/limits', Limits)),
    route('get', '/api/nodes/:node/changes', viewer, z.strictObject({ node: id, cursor: z.string().min(1).max(300).optional() }), async ({ db, person }, { node, cursor }) =>
      read(db, ask, await getNode(db, node), person, `/changes${cursor ? `?${new URLSearchParams({ cursor })}` : ''}`, Changes)),
    route('get', '/api/nodes/:node/view', viewer, one, async ({ db, person }, input) => read(db, ask, await getNode(db, input.node), person, '/view', View)),
    route('get', '/api/nodes/:node/check', viewer, one, async ({ db, person }, input) => {
      const node = await getNode(db, input.node)
      await noteOnCall(db, person, node, 'Asked the node to test itself')
      return read(db, ask, node, person, '/check', Check)
    }),
    route('get', '/api/nodes/:node/metrics', viewer, z.strictObject({ node: id, range: z.enum(['24h', '7d', '30d']).default('24h') }), async ({ db, person }, input) => {
      const [hours, bucket] = RANGES[input.range]
      const to = new Date()
      const query = new URLSearchParams({ from: new Date(to.getTime() - hours * 3600_000).toISOString(), to: to.toISOString(), bucket })
      return read(db, ask, await getNode(db, input.node), person, `/metrics?${query}`, Metrics, (m) => m.bucket === bucket)
    }),

    // The text goes to the page and is gone. It's never kept or logged
    route('post', '/api/nodes/:node/runs/:run/text', { role: 'viewer', text: true }, z.strictObject({ node: id, run: runId, reason }), async ({ db, person, session }, input) => {
      const node = await getNode(db, input.node)
      if (!(await takePasskeyUse(db, session.hash, { text: { node_id: node.id, run_id: input.run } }))) throw new Refused(403, 'passkey_needed', 'Each look at text needs your passkey')
      const line = { person, kind: 'text.read', what: `Text of run ${input.run}`, node, reason: input.reason }
      await addLine(db, { ...line, outcome: 'started' })
      let answer = await ask({ node, person, use: 'text', method: 'POST', path: `/control/v1/runs/${input.run}/text`, body: {}, reason: input.reason, schema: RunText })
      if (answer.ok && answer.value.id !== input.run) answer = NOT_THIS
      if (aboutNode(answer)) await keepAnswer(db, node.id, answer)
      await addLine(db, { ...line, outcome: answer.ok ? 'ok' : !answer.sure ? 'unsure' : answer.code === 'unreachable' ? 'failed' : 'refused' })
      if (!answer.ok) throw problem(answer.code)
      return answer.value
    }),
  ]
}
