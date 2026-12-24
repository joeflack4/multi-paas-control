/** Two steps for every change at a node. Preview reads and shows. Confirm runs once, for the same person, within 5 minutes. */
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { ActionRequest, LocalAction, type ActionPreview, type ActionResult, type AnyAction, type Person } from '../shared/api.ts'
import { Agents, Bodies, Done, LimitName, Limits, Run, Runs, View, type Status } from '../shared/node-protocol.ts'
import { named, quote } from '../shared/quote.ts'
import { NODE } from './caps.ts'
import { tx, type Client, type Db } from './db.ts'
import { Refused, route } from './http.ts'
import { doLocal, isLocal, planLocal, type LocalShown } from './local-actions.ts'
import { within, type NodeClient } from './node-client.ts'
import { aboutNode, getNode, keepAnswer, problem, problemWords, read, readRun, readStatus, runId, type NodeRow } from './nodes.ts'
import { addLine } from './record.ts'
import { mayDo, passkeyWhy, type Recent } from './rights.ts'
import { takePasskeyUse } from './sessions.ts'
import { reason } from './words.ts'

/** What the person is shown, and what confirming needs to know. */
interface Plan {
  title: string; effects: string[]; before?: string; after?: string; warnings?: string[]
  risky: boolean
  loosens?: boolean // Allows an agent more than it may now
  expected?: string | number | Record<string, boolean> // What it was based on. The node refuses if it's no longer so
  what?: string // For the record, instead of the title
}
type Of<T extends ActionRequest['type']> = Extract<ActionRequest, { type: T }>

const NEEDS: Record<ActionRequest['type'], string> = {
  'run.stop': 'stop', 'run.decide': 'decide', 'run.retry': 'retry', 'agent.pause': 'pause', 'agent.resume': 'pause', 'tool.set': 'tools', 'limit.set': 'set_limits', 'view.set': 'view',
}
const STATUS_WORDS = { running: 'Working', waiting_for_approval: 'Waiting for approval', done: 'Done', failed: 'Failed', stopped: 'Stopped' }
const MODE_WORDS = { on: 'On', ask: 'Asks a person first', off: 'Off' }
const LOOSE = { off: 0, ask: 1, on: 2 }
const LIMIT_WORDS: Record<z.infer<typeof LimitName>, string> = {
  model_calls_per_run: 'model calls for one run', usd_per_run: 'cost of one run', usd_per_day: 'cost a day', usd_per_day_per_company: 'cost a day for one company', runs_per_minute: 'runs a minute',
}

const no = (code: Refused['code'], message: string, status = 409) => new Refused(status, code, message)
const notNow = (message: string) => no('changed', message)
const same = () => no('changed', 'It is like this already')

interface Look { get: <S extends z.ZodType>(path: string, schema: S) => Promise<z.output<S>>; run: (id: string) => Promise<z.output<typeof Run>>; status: Status }
/** Something that is only good to know: without it the change is still possible, and the preview says that it wasn't checked. Null then. */
async function ifKnown<T>(work: Promise<T>): Promise<T | null> {
  try { return await work } catch (error) {
    // The client's word counts, also in the middle
    if (error instanceof Refused && error.code !== 'switched_off') return null
    throw error
  }
}

async function planRun(look: Look, action: Of<'run.stop' | 'run.decide' | 'run.retry'>): Promise<Plan> {
  if (!runId.safeParse(action.run_id).success) throw no('not_found', 'There is no such run', 404)
  const run = await look.run(action.run_id)
  const agent = named(run.agent)
  const before = STATUS_WORDS[run.status]
  const paused = look.status.pauses.some((p) => covers(p, run.agent))
  if (action.type === 'run.stop') {
    if (run.status !== 'running' && run.status !== 'waiting_for_approval') throw notNow('This run has ended already')
    if (run.stopping) throw notNow('This run was asked to stop already')
    return {
      title: 'Stop this run', before, after: STATUS_WORDS.stopped, risky: false,
      effects: [`${agent} stops working on it, and the user gets no answer`, 'What it changed already stays changed'],
    }
  }
  if (action.type === 'run.decide') {
    if (run.status !== 'waiting_for_approval' || !run.approval) throw notNow('This run isn\'t waiting for a decision')
    if (run.approval.id !== action.approval_id) throw problem('changed')
    if (paused) throw problem('paused')
    const { tool, evidence } = run.approval
    const against = evidence.filter((e) => !e.ok).length
    const facts = evidence.length ? `Facts that support it: ${evidence.length - against}. Facts that don't: ${against}` : 'The node gave no facts about it'
    const what = `The node says about this step: ${quote(run.approval.title)}. Its tool: ${named(tool)}`
    return action.approve
      ? {
          title: 'Approve this step', before, after: STATUS_WORDS.running, risky: true,
          effects: [`${agent} does this step now, and then goes on`, what, facts, 'The client\'s record says that you approved it'],
          warnings: ['This can change something at the client, and can\'t be taken back from here', ...(against ? [`${against} of ${evidence.length} facts don't support this step`] : [])],
        }
      : { title: 'Refuse this step', before, after: STATUS_WORDS.running, risky: false, effects: [`${agent} may not do this step now, and goes on without it`, what, facts] }
  }
  if (paused && (run.status === 'failed' || run.status === 'stopped')) throw problem('paused')
  if (!run.retry.ok) throw notNow('The node says that this run can\'t be tried again')
  return {
    title: 'Try this run again', before, after: 'A new run starts', risky: true, effects: [`${agent} starts a new run from the same message`, 'The old run stays as it is', 'It costs money again'],
  }
}

const covers = (pause: { agent: string | null }, agent: string) => pause.agent === null || pause.agent === agent

async function planPause(look: Look, { type, agent }: Of<'agent.pause' | 'agent.resume'>): Promise<Plan> {
  const unknown: string[] = []
  if (agent !== null) {
    const found = await ifKnown(look.get('/agents', Agents))
    if (!found) unknown.push('Control couldn\'t check that the node has this agent')
    else if (!found.agents.some((a) => a.name === agent)) throw no('not_found', 'There is no such agent', 404)
  }
  const { pauses, counts } = look.status
  const holding = pauses.filter((p) => agent === null ? p.agent === null : covers(p, agent))
  const it = agent === null ? 'them' : 'it'

  if (type === 'agent.pause') {
    if (holding.some((p) => p.agent === agent && p.via === 'control')) throw same()
    let working: string | number | null = counts.running
    if (agent !== null) {
      const found = await ifKnown(look.get(`/runs?${new URLSearchParams({ status: 'running', agent, limit: '100' })}`, Runs))
      working = !found ? null : found.next ? `${found.runs.length}+` : found.runs.length
    }
    return {
      title: agent === null ? 'Pause all agents' : `Pause ${named(agent)}`, before: holding.length ? 'Paused already' : 'Working', after: 'Paused', risky: false,
      effects: [
        working === null ? 'Working runs stop before their next step, and their users get no answer. Control couldn\'t check how many there are'
          : working === 0 ? 'No run is working right now' : working === 1 ? '1 working run stops before its next step. Its user gets no answer' : `${working} working runs stop before their next step. Their users get no answer`,
        `New runs end at once, without an answer, until somebody resumes ${it}`,
        'Runs that wait for approval keep waiting, and nobody can decide about them until then', ...unknown,
      ],
      warnings: [
        ...(agent === null ? ['Nobody at this client can use an agent until then'] : []),
        ...(holding.length ? ['It\'s paused already. This adds a pause from Control, which stays when the other one ends'] : []),
      ],
    }
  }

  // Control can take back only its own pauses. For all agents, that's every one of them
  const ours = pauses.filter((p) => p.via === 'control' && (agent === null || p.agent === agent))
  if (!ours.length) {
    if ((agent === null ? pauses : holding).some((p) => p.via !== 'control')) throw problem('paused_by_client')
    if (holding.length) throw notNow('All agents are paused. Resume all of them')
    throw same()
  }
  const left = pauses.filter((p) => !ours.includes(p) && (agent === null || covers(p, agent)))
  const stays = left.some((p) => p.agent === null || p.agent === agent)
  return {
    title: agent === null ? 'Resume all agents' : `Resume ${named(agent)}`, before: 'Paused', after: stays ? 'Still paused' : 'Working', risky: true, loosens: true,
    effects: stays ? ['Control\'s own pause ends', ...unknown] : [`${agent === null ? 'All agents that Control paused' : named(agent)} can start new runs again`, 'Runs that the pause stopped don\'t go on by themselves', ...unknown],
    warnings: left.map((p) => `${p.via === 'control' ? 'Control' : 'The client'} paused ${p.agent === null ? 'all agents' : named(p.agent)} too, and that stays`),
  }
}

async function planTool(look: Look, { agent, tool, mode }: Of<'tool.set'>): Promise<Plan> {
  const { agents } = await look.get('/agents', Agents)
  const found = agents.find((a) => a.name === agent)?.tools.find((t) => t.name === tool)
  if (!found) throw no('not_found', 'There is no such agent or tool', 404)
  const next = mode ?? found.file_mode
  if (LOOSE[next] > LOOSE[found.file_mode]) throw problem('looser')
  if (next === found.mode) throw same()
  const loosens = LOOSE[next] > LOOSE[found.mode]
  const name = named(found.name)
  const effects = {
    on: [`${named(agent)} may use ${name} without asking`],
    ask: [`${named(agent)} asks a person before each use of ${name}`, 'Until somebody at the client approves it in their node\'s dashboard, the run waits and the user gets no answer'],
    off: [`${named(agent)} can't use ${name} at all`, 'A request that needs it can\'t be done by the agent'],
  }
  return {
    title: loosens ? `Loosen ${name}` : `Make ${name} stricter`, before: MODE_WORDS[found.mode], after: MODE_WORDS[next], risky: loosens, loosens, expected: found.mode,
    effects: [...effects[next], ...(mode === null ? ['The agent\'s file decides again'] : [])],
    warnings: loosens && found.changes ? ['This tool can change something at the client'] : [],
  }
}

/**
 * What each company spent today (UTC, as at the node), from the node's runs. `more`: there are more runs than were read,
 * so there may be more companies than this, and each may have spent more. Null: the node gave none.
 */
async function companiesToday(look: Look) {
  const spent = new Map<string, number>()
  const since = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
  let cursor: string | null = null
  for (let page = 0; page < 10; page++) {
    const query: URLSearchParams = new URLSearchParams({ since, limit: '100', ...(cursor ? { cursor } : {}) })
    const found: z.output<typeof Runs> | null = await ifKnown(look.get(`/runs?${query}`, Runs))
    if (!found && !page) return null
    if (!found) break // `cursor` still says that there is more
    for (const run of found.runs) spent.set(run.org_id, (spent.get(run.org_id) ?? 0) + run.cost_usd)
    cursor = found.next
    if (!cursor) break
  }
  return { spent: [...spent.values()].map((n) => Math.round(n * 1e6) / 1e6), more: cursor !== null }
}

/** What the new value means now, from what is used already. */
async function limitNow(look: Look, found: z.output<typeof Limits>['limits'][number], next: number, show: (n: number) => string): Promise<{ effects: string[]; warnings: string[] }> {
  const { name, value, used } = found
  const raise = next > value
  if (name === 'usd_per_run' || name === 'model_calls_per_run') {
    return { effects: [raise ? 'A run may go further before this limit ends it' : 'A run that needs more than this ends as failed'], warnings: [] }
  }
  if (name === 'usd_per_day_per_company') {
    const today = look.status.can.includes('runs') ? await companiesToday(look) : null
    // What the node itself says about its dearest company
    const dearest = used === null ? null : `The node says that one company used ${show(used)} today`
    if (!today) {
      return {
        effects: [`Control couldn't check which companies are over this today${dearest ? `. ${dearest}` : ''}`],
        warnings: !raise && (used === null || used >= next) ? ['Some of the client\'s users may be stopped right away'] : [],
      }
    }
    const { spent, more } = today
    // Runs that don't add up to what the node says it spent can't show that nobody is over this
    const all = look.status.today.usd < next || (!more && spent.reduce((sum, n) => sum + n, 0) >= look.status.today.usd * 0.99)
    const many = (n: number) => `${more ? 'At least ' : ''}${n} ${n === 1 ? 'company' : 'companies'}`
    const over = spent.filter((n) => n >= next).length
    const freed = spent.filter((n) => n >= value && n < next).length
    return {
      effects: [
        ...(freed ? [`${many(freed)} stopped by this limit can start runs again at once`] : []),
        over ? `${many(over)} ${over === 1 ? 'is' : 'are'} over this already today, so their new runs are refused until tomorrow (UTC)`
          : used !== null && used >= next ? `${dearest}, so its new runs are refused until tomorrow (UTC)`
            : more ? 'Too many runs today to say whether any company is over this' : all ? 'No company is over this today' : 'Control can\'t say for sure whether any company is over this: the node\'s runs don\'t add up to what it spent today',
      ],
      warnings: !raise && (over || (used !== null && used >= next)) ? ['Some of the client\'s users are stopped right away'] : [],
    }
  }
  if (used === null) return { effects: [], warnings: [] }
  const until = name === 'runs_per_minute' ? 'until fewer have started in the last minute' : 'until tomorrow (UTC)'
  const sofar = name === 'runs_per_minute' ? `${used} runs started in the last minute` : `${show(used)} is used already`
  if (used >= next) {
    return raise ? { effects: [`Still reached: ${sofar}, so new runs stay refused ${until}`], warnings: [] }
      : { effects: [], warnings: [`${sofar}, so runs will be refused right away, ${until}`] }
  }
  return { effects: [used >= value ? 'The limit is reached now. New runs start again at once' : `${sofar}, so nothing is stopped by this now`], warnings: [] }
}

async function planLimit(look: Look, { limit, value }: Of<'limit.set'>): Promise<Plan> {
  const name = LimitName.safeParse(limit).data
  const found = name && (await look.get('/limits', Limits)).limits.find((l) => l.name === name)
  if (!found) throw no('not_found', 'There is no such limit', 404)
  const next = value ?? found.file_value
  if ((found.name === 'model_calls_per_run' || found.name === 'runs_per_minute') && !Number.isInteger(next)) throw no('invalid', 'This limit needs a whole number', 422)
  if (next > found.ceiling) throw problem('above_ceiling')
  if (next === found.value) throw same()
  const loosens = next > found.value
  const words = LIMIT_WORDS[found.name]
  const show = (n: number) => (found.name.startsWith('usd') ? `$${n}` : String(n))
  const now = await limitNow(look, found, next, show)
  return {
    title: `${loosens ? 'Raise' : 'Lower'} the limit: ${words}`, before: show(found.value), after: show(next), risky: loosens, loosens, expected: found.value,
    effects: [`The limit for ${words} is ${show(next)} from now on`, ...now.effects, ...(value === null ? ['It\'s again the value that the node was deployed with'] : [])],
    warnings: [...(loosens && found.name.startsWith('usd') ? ['The client can spend more'] : []), ...now.warnings],
  }
}

const SHOWN_WORDS = { true: 'shown', false: 'hidden' }

async function planView(look: Look, { parts }: Of<'view.set'>): Promise<Plan> {
  const view = await look.get('/view', View)
  const asked = Object.entries(parts)
  if (asked.some(([id]) => !view.parts.some((p) => p.id === id))) throw no('invalid', 'The node has no such part', 422)
  const changes = view.parts.flatMap((part) => {
    const value = Object.hasOwn(parts, part.id) ? parts[part.id] : undefined
    if (value === undefined) return []
    const shown = value ?? part.file_shown
    return shown === part.shown ? [] : [{ ...part, next: shown, file: value === null }]
  })
  if (!changes.length) throw same()
  const listed = (shown: boolean) => changes.filter((c) => c.next === shown).map((c) => named(c.name)).join(', ')
  return {
    title: 'Change what the client sees', risky: true,
    expected: Object.fromEntries(changes.map((c) => [c.id, c.shown])),
    effects: changes.map((c) => `${named(c.name)}: ${SHOWN_WORDS[`${c.shown}`]} → ${SHOWN_WORDS[`${c.next}`]} to the client${c.file ? ', as the file says' : ''}`),
    warnings: changes.some((c) => c.next) ? ['The client’s people see what is shown as soon as the node has it'] : [],
    what: ['Change what the client sees', ...[true, false].flatMap((shown) => listed(shown) ? [`${shown ? 'Shown' : 'Hidden'}: ${listed(shown)}`] : [])].join('. ').slice(0, 500),
  }
}

async function plan(db: Db, anyTime: NodeClient, node: NodeRow, person: Person, action: ActionRequest): Promise<Plan> {
  const ask = within(anyTime, NODE.allMs)
  const answer = await readStatus(db, ask, node, person)
  if (!answer.ok) throw problem(answer.code)
  const status = answer.value
  if (status.connection.mode === 'read') throw problem('changes_off')
  if (!status.can.includes(NEEDS[action.type])) throw problem('unsupported')
  // The client has to allow it. Not said means no
  if (action.type === 'run.decide' && status.connection.decisions !== true) throw problem('decisions_off')
  const look: Look = { status, get: (path, schema) => read(db, ask, node, person, path, schema), run: (id) => readRun(db, ask, node, person, id) }
  switch (action.type) {
    case 'run.stop': case 'run.decide': case 'run.retry': return planRun(look, action)
    case 'agent.pause': case 'agent.resume': return planPause(look, action)
    case 'tool.set': return planTool(look, action)
    case 'limit.set': return planLimit(look, action)
    case 'view.set': return planView(look, action)
  }
}

/** The request to the node. The schemas of the protocol check it once more. */
function toNode(action: ActionRequest, action_id: string, expected: unknown): { method: 'POST' | 'PUT'; path: string; body: unknown } {
  const run = (what: string) => `/control/v1/runs/${(action as Of<'run.stop'>).run_id}/${what}`
  const part = (name: string) => {
    if (name === '.' || name === '..') throw problem('invalid')
    return encodeURIComponent(name)
  }
  switch (action.type) {
    case 'run.stop': return { method: 'POST', path: run('stop'), body: Bodies.stop.parse({ action_id }) }
    case 'run.decide': return { method: 'POST', path: run('decision'), body: Bodies.decide.parse({ action_id, approval_id: action.approval_id, approve: action.approve }) }
    case 'run.retry': return { method: 'POST', path: run('retry'), body: Bodies.retry.parse({ action_id }) }
    case 'agent.pause': return { method: 'POST', path: '/control/v1/pause', body: Bodies.pause.parse({ action_id, agent: action.agent }) }
    case 'agent.resume': return { method: 'POST', path: '/control/v1/resume', body: Bodies.pause.parse({ action_id, agent: action.agent }) }
    case 'tool.set': return { method: 'PUT', path: `/control/v1/agents/${part(action.agent)}/tools/${part(action.tool)}`, body: Bodies.tool.parse({ action_id, mode: action.mode, expected }) }
    case 'limit.set': return { method: 'PUT', path: `/control/v1/limits/${part(action.limit)}`, body: Bodies.limit.parse({ action_id, value: action.value, expected }) }
    // Only the parts that really change, which are the ones in `expected`
    case 'view.set': {
      const parts = Object.fromEntries(Object.keys(expected as object).map((id) => [id, Object.hasOwn(action.parts, id) ? action.parts[id] : undefined]))
      return { method: 'PUT', path: '/control/v1/view', body: Bodies.view.parse({ action_id, parts, expected }) }
    }
  }
}

/** For the record: which thing it was about. */
function about(action: AnyAction, shown: Plan | LocalShown) {
  if (isLocal(action)) return (shown as LocalShown).what
  const change = shown.before && shown.after ? ` (${shown.before} → ${shown.after})` : ''
  switch (action.type) {
    case 'run.stop': case 'run.decide': case 'run.retry': return `${shown.title}: ${action.run_id}${change}`
    case 'tool.set': return `${shown.title} for ${named(action.agent)}${change}`
    case 'view.set': return (shown as Plan).what!
    default: return `${shown.title}${change}`
  }
}

/** Only ids, numbers and yes or no come through. Words from a node could be a user's text. */
function plain(result: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(result).filter(([, v]) => v === null || typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && /^[\w.:-]{1,120}$/.test(v))))
}

interface ActionRow {
  id: string; person_id: string; node_id: string | null; request: AnyAction; shown: Plan | LocalShown; expected: Plan['expected'] | null
  risky: boolean; loosens: boolean; state: string; expired: boolean
}
/** For a second confirm: how the first one ended. Not an error, as something may have been done. */
function earlier({ id, state }: ActionRow): ActionResult {
  if (state === 'done') return { id, state, message: 'This was confirmed before, and it was done then.', result: null }
  if (state === 'refused' || state === 'failed') return { id, state: 'refused', message: 'This was confirmed before, and nothing was done then.', result: null }
  return { id, state: 'unsure', message: state === 'running' ? 'This was confirmed already, and is still being done.' : 'This was confirmed before, and the node gave no clear answer then.', result: null }
}

type Outcome = 'done' | 'refused' | 'failed' | 'unsure'

async function finish(db: Db, id: string, state: Outcome, line: Omit<Parameters<typeof addLine>[1], 'kind' | 'outcome'>) {
  return tx(db, async (client) => {
    const { rowCount } = await client.query(`UPDATE actions SET state = $2, finished_at = now() WHERE id = $1 AND state = 'running'`, [id, state])
    if (rowCount) await addLine(client, { ...line, kind: 'action.finished', outcome: state === 'done' ? 'ok' : state })
  })
}

/** If Control stopped in the middle of an action, nobody knows how it ended. Says so in the record. */
export async function settleActions(db: Db) {
  const { rows } = await db.query<ActionRow & { reason: string; person_name: string }>(
    `SELECT a.*, p.name AS person_name FROM actions a JOIN people p ON p.id = a.person_id WHERE a.state = 'running' AND a.confirmed_at < now() - interval '2 minutes'`)
  for (const row of rows) {
    const node = row.node_id ? await getNode(db, row.node_id) : undefined
    await finish(db, row.id, 'unsure', { person: { id: row.person_id, name: row.person_name }, what: about(row.request, row.shown), node, reason: row.reason, action_id: row.id })
  }
}

async function recent(db: Client, person: Person, type: AnyAction['type']): Promise<Recent> {
  const { rows: [row] } = await db.query<Recent>(
    `SELECT count(*)::int AS changes, (count(DISTINCT node_id) FILTER (WHERE request->>'type' = $2))::int AS nodes
     FROM actions WHERE person_id = $1 AND confirmed_at > now() - interval '10 minutes'`, [person.id, type])
  return row!
}

interface New { action: AnyAction; person: Person; node_id: string | null; shown: Omit<Plan, 'risky'>; expected?: unknown; risky: boolean; loosens: boolean; inView: boolean }
/** Keeps what the person sees, for the confirmation. */
async function keep(db: Db, { action, person, node_id, shown, expected, risky, loosens, inView }: New): Promise<ActionPreview> {
  const id = randomBytes(16).toString('hex')
  const { rows: [row] } = await db.query<{ expires_at: Date }>(
    `INSERT INTO actions (id, person_id, node_id, request, shown, expected, risky, loosens, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '5 minutes') RETURNING expires_at`,
    [id, person.id, node_id, action, shown, expected === undefined ? null : JSON.stringify(expected), risky, loosens])
  const why = passkeyWhy(action, risky, await recent(db, person, action.type), inView)
  return {
    id, title: shown.title, effects: shown.effects, before: shown.before ?? null, after: shown.after ?? null, warnings: shown.warnings ?? [],
    passkey: why !== null, passkey_why: why, expires_at: row!.expires_at.toISOString(),
  }
}

export function actionRoutes(ask: NodeClient) {
  return [
    route('post', '/api/actions/preview', { role: 'helper' }, z.strictObject({ action: z.union([ActionRequest, LocalAction]) }), async ({ db, config, person, note, only }, { action }): Promise<ActionPreview> => {
      if (isLocal(action)) {
        if (!mayDo(action.type, false, person)) {
          await note({ person, kind: 'action.refused', what: `Not allowed for this person: ${action.type}` })
          throw new Refused(403, 'not_allowed', 'You may not do this')
        }
        const { node, shown } = await planLocal(db, config, action)
        return keep(db, { action, person, node_id: node?.id ?? null, shown, risky: true, loosens: false, inView: !!only })
      }
      const node = await getNode(db, action.node_id)
      const refuse = async () => {
        await note({ person, kind: 'action.refused', what: `Not allowed for this person: ${action.type}`, node })
        return new Refused(403, 'not_allowed', 'You may not do this')
      }
      // Known without asking the node. A tool's direction isn't: that's checked below
      if (!mayDo(action.type, false, person)) throw await refuse()
      const { risky, loosens = false, expected, ...shown } = await plan(db, ask, node, person, action)
      if (!mayDo(action.type, loosens, person)) throw await refuse()
      toNode(action, '0'.repeat(32), expected) // Fails now rather than after the confirmation
      return keep(db, { action, person, node_id: node.id, shown, expected, risky, loosens, inView: !!only })
    }),

    // Open to every role, because the rights for this action are checked inside: a refusal is on record
    route('post', '/api/actions/:id/confirm', { role: 'viewer' }, z.strictObject({ id: z.string().regex(/^[0-9a-f]{32}$/), reason }), async ({ db, config, person, session, note, only }, input): Promise<ActionResult> => {
      const begun = await tx(db, async (client) => {
        // One confirm at a time for each person, so that many at once are counted too
        await client.query('SELECT person_turn($1)', [person.id])
        const { rows: [row] } = await client.query<ActionRow>('SELECT *, expires_at <= now() AS expired FROM actions WHERE id = $1 FOR UPDATE', [input.id])
        if (!row) return no('not_found', 'There is no such action', 404)
        const node = row.node_id ? await getNode(client, row.node_id) : undefined
        const line = { person, what: about(row.request, row.shown), node, reason: input.reason, action_id: row.id }
        if (row.person_id !== person.id) {
          await note({ ...line, kind: 'action.refused', what: `Tried to confirm somebody else's action. ${line.what}` }, client)
          return no('not_found', 'There is no such action', 404)
        }
        if (row.state !== 'shown') return earlier(row)
        if (row.expired) return no('expired', 'That took longer than 5 minutes. Look again')
        if (!mayDo(row.request.type, row.loosens, person)) {
          await client.query(`UPDATE actions SET state = 'refused', reason = $2, finished_at = now() WHERE id = $1`, [row.id, input.reason])
          await addLine(client, { ...line, kind: 'action.refused', outcome: 'refused' })
          return no('not_allowed', 'You may not do this', 403)
        }
        const why = passkeyWhy(row.request, row.risky, await recent(client, person, row.request.type), !!only)
        if (why && !(await takePasskeyUse(client, session.hash, { action: row.id }))) return no('passkey_needed', why, 403)
        if (isLocal(row.request)) {
          // All in this transaction: done and on record, or neither
          const done = await doLocal(client, config, row.request, row.shown as LocalShown, person)
          await client.query(`UPDATE actions SET state = 'done', reason = $2, confirmed_at = now(), finished_at = now() WHERE id = $1`, [row.id, input.reason])
          await addLine(client, { ...line, node: done.node ?? node, kind: 'action.confirmed', outcome: 'ok' })
          return { id: row.id, state: 'done' as const, message: done.message, result: null }
        }
        if (!node) return no('not_found', 'There is no such node', 404)
        await client.query(`UPDATE actions SET state = 'running', reason = $2, confirmed_at = now() WHERE id = $1`, [row.id, input.reason])
        await addLine(client, { ...line, kind: 'action.confirmed', outcome: 'started' })
        return { row, request: row.request, node, line }
      })
      if (begun instanceof Refused) throw begun
      if (!('node' in begun)) return begun

      const { row, request, node, line } = begun
      let answer
      try {
        answer = await ask({ node, person, use: 'change', reason: input.reason, schema: Done, ...toNode(request, row.id, row.expected ?? undefined) })
      } catch (error) {
        // Fails before anything is sent, such as when the node's key can't be read
        await finish(db, row.id, 'failed', line)
        throw error
      }
      // An answer about another action isn't an answer about this one
      if (answer.ok && answer.value.action_id !== row.id) answer = { ok: false as const, code: 'bad_answer' as const, sure: false, since: null }
      const state: Outcome = answer.ok ? 'done' : !answer.sure ? 'unsure' : answer.code === 'unreachable' ? 'failed' : 'refused'
      try {
        await finish(db, row.id, state, line)
        if (aboutNode(answer)) await keepAnswer(db, node.id, answer)
      } catch (error) {
        // The node was asked, so this is no error. If the action is still open, settleActions ends it within minutes
        console.error('an action could not be finished', (error as { code?: string }).code ?? (error as Error).name)
        return { id: row.id, state: 'unsure', message: 'The node was asked, but Control couldn\'t write down how it ended.', result: null }
      }

      if (answer.ok) return { id: row.id, state: 'done', message: 'The node confirmed it.', result: plain(answer.value.result) }
      if (state === 'unsure') return { id: row.id, state, message: 'The node gave no clear answer.', result: null }
      if (answer.code === 'changed' || state === 'failed') throw problem(answer.code)
      // A node also says this for a tool that the client's people set themselves
      const words = row.request.type === 'tool.set' && answer.code === 'paused_by_client' ? 'The client set this tool, so only the client can loosen it' : problemWords(answer.code)
      return { id: row.id, state: 'refused', message: `${words}.`, result: null }
    }),
  ]
}
