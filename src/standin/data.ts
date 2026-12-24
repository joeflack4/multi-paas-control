/** The made-up nodes and what has happened on them. The same each time, with times relative to now. */
import { createHash } from 'node:crypto'
import type { Change, LimitName, ReasonCode, Run, RunLine } from '../shared/node-protocol.ts'

export type Mode = 'on' | 'ask' | 'off'
type Via = Change['via']
export interface Tool { name: string; title: string; changes: boolean; file_mode: Mode; mode: Mode }
export interface Agent { name: string; version: string; tools: Tool[] }

export interface Step {
  at: number; kind: Run['steps'][number]['kind']
  tool: string | null; rule: string | null; refused: boolean | null; approved: boolean | null; by: string | null; via: Via | null; outcome: string | null
  tokens_in: number | null; tokens_out: number | null; cost_usd: number | null; ms: number | null; error: boolean | null
  text: string | null; arguments: unknown; result: unknown
}
export interface SimRun {
  id: string; request_id: string; org_id: string; user_id: string; agent: string; agent_version: string; model: string
  status: RunLine['status']; reason_code: ReasonCode | null; outcome: string | null; confirmed: boolean | null
  created: number; updated: number; ended: number | null
  message: string; answer: string | null; reason: string | null
  tools: Record<string, 'ask' | 'off'>
  approval: { id: string; tool: string; title: string; arguments: unknown; evidence: { check: string; ok: boolean; detail: string }[]; since: number } | null
  steps: Step[]
  /** A running run that ends at this time. */
  next: { at: number; to: 'done' | 'stopped' | 'paused' | 'refused' | 'approved' } | null
  /** The app's check once disagreed with "done". */
  claim_refused?: boolean
}
/** `person` is the id from the pass, for what Control did. It is kept, and not sent. */
export interface Pause { agent: string | null; since: number; by: string; via: Via; reason: string | null; person?: string }
export interface LimitValue { value: number; file_value: number; ceiling: number }
export type ChangeLine = Omit<Change, 'at'> & { at: number; person?: string }

export interface ViewPart { id: string; name: string; shown: boolean; file_shown: boolean }
export interface NodeData {
  id: string
  version: string; commit: string; model: string
  started: number; deployed: number
  can: string[]
  /** Does it count hand-overs, and do its agents have a check? */
  counts: boolean
  /** What the client's own people see in their dashboard. */
  view: { parts: ViewPart[]; changed_at: number | null; by: string | null; via: Via | null }
  connection: { mode: 'full' | 'read' | 'off'; text: boolean; decisions: boolean; since: number | null; by: string | null }
  /** Requests of the client's app that were refused in 24 hours. Null: this version doesn't count them. */
  refused: { wrong_key: number; too_many: number; invalid: number } | null
  /** The model provider doesn't answer. */
  broken: boolean
  agents: Agent[]
  pauses: Pause[]
  limits: Record<LimitName, LimitValue>
  runs: SimRun[]
  changes: ChangeLine[]
  say: (words: string) => string
  random: Random
}

export const HOUR = 3_600_000
export const DAY = 24 * HOUR

export type Random = ReturnType<typeof seeded>
export function seeded(seed: string) {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0)
  const next = () => { // mulberry32
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1))
  return {
    next, int,
    pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)]!,
    hex: (length = 32) => Array.from({ length }, () => int(0, 15).toString(16)).join(''),
  }
}

const tool = (name: string, title: string, file_mode: Mode = 'on', changes = file_mode !== 'on'): Tool => ({ name, title, changes, file_mode, mode: file_mode })
const agent = (name: string, version: string, ...tools: Tool[]): Agent => ({ name, version, tools })

interface Profile { agents: () => Agent[]; messages: string[]; runs: number; waiting: number; running: number }
const PROFILES: Record<string, Profile> = {
  'harbor-books-main': {
    runs: 290, waiting: 4, running: 3,
    messages: ['Where is my book order?', 'Can I return a damaged copy?', 'Please change my delivery address', 'Do you have the second volume?'],
    agents: () => [
      agent('support', '12', tool('find_order', 'Find an order'), tool('find_book', 'Find a book'), tool('change_address', 'Change the delivery address', 'on', true), tool('refund_order', 'Refund an order', 'ask'), tool('send_email', 'Send an email', 'ask')),
      agent('stock', '4', tool('find_book', 'Find a book'), tool('order_stock', 'Order more copies', 'ask')),
    ],
  },
  'pine-dental-main': {
    runs: 200, waiting: 0, running: 0,
    messages: ['Can I move my check-up?', 'What time do you open on Friday?', 'I need to cancel tomorrow', 'Is there an earlier slot?'],
    agents: () => [agent('front-desk', '8', tool('find_booking', 'Find a booking'), tool('list_slots', 'List free times'), tool('move_booking', 'Move a booking', 'ask'), tool('cancel_booking', 'Cancel a booking', 'ask'))],
  },
  'lakeside-legal-main': {
    runs: 180, waiting: 1, running: 0,
    messages: ['Which papers do I still need to send?', 'When is our next meeting?', 'Please send me the last invoice'],
    agents: () => [agent('intake', '5', tool('find_matter', 'Find a matter'), tool('list_documents', 'List documents'), tool('send_email', 'Send an email', 'ask'))],
  },
  'northwind-repairs-main': {
    runs: 160, waiting: 1, running: 1,
    messages: ['When does the technician arrive?', 'The heater still leaks', 'Can I get a quote for a new tap?'],
    agents: () => [agent('dispatch', '9', tool('find_job', 'Find a job'), tool('book_visit', 'Book a visit', 'ask'), tool('send_message', 'Send a message', 'on', true))],
  },
  'tidy-homes-main': {
    runs: 150, waiting: 0, running: 0,
    messages: ['Can the cleaner come on Monday instead?', 'How much is a deep clean?', 'I was charged twice'],
    agents: () => [agent('bookings', '3', tool('find_booking', 'Find a booking'), tool('move_booking', 'Move a booking', 'ask'), tool('refund_payment', 'Refund a payment', 'ask'))],
  },
  'old-mill-main': {
    runs: 160, waiting: 1, running: 0,
    messages: ['Is the flour delivery on its way?', 'Please add two sacks to my order'],
    agents: () => [agent('orders', '2', tool('find_order', 'Find an order'), tool('change_order', 'Change an order', 'ask'))],
  },
  'demo-shop-test': {
    runs: 140, waiting: 1, running: 1,
    messages: ['Where is my test parcel?', 'Refund my sample order', 'Do you ship to the moon?'],
    agents: () => [agent('support', '1', tool('find_order', 'Find an order'), tool('refund_order', 'Refund an order', 'ask'), tool('update_stock', 'Update stock', 'on', true))],
  },
}
/** Cost, tokens and the limit are hidden unless somebody says otherwise. Names of models are shown. */
const VIEW_PARTS: [string, string, boolean][] = [
  ['cost_total', 'Cost in total and by day', false], ['cost_run', 'Cost of each run and confirmed result', false], ['cost_parts', 'Cost by agent, build and model', false],
  ['tokens', 'Tokens', false], ['limit', 'The cost limit, and how much is used', false], ['cost_evals', 'Cost of evaluations', false], ['models', 'Names of models', true],
]
export const NODE_IDS = Object.keys(PROFILES)

export function step(at: number, kind: Step['kind'], more: Partial<Step> = {}): Step {
  return { at, kind, tool: null, rule: null, refused: null, approved: null, by: null, via: null, outcome: null, tokens_in: null, tokens_out: null, cost_usd: null, ms: null, error: null, text: null, arguments: null, result: null, ...more }
}

export function modelStep(data: NodeData, at: number): Step {
  const r = data.random
  // A run makes 1 to 3 of these, so it costs $0.0003 to $0.004
  return step(at, 'model', { tokens_in: r.int(600, 2400), tokens_out: r.int(60, 400), cost_usd: r.int(300, 1300) / 1_000_000, ms: r.int(500, 2800), error: false, outcome: 'ok', text: data.say(r.pick(['I will look that up.', 'Checking the details first.', 'Here is what I found.'])) })
}

export function toolStep(data: NodeData, at: number, t: Tool, more: Partial<Step> = {}): Step {
  return step(at, 'tool', {
    tool: t.name, rule: t.changes ? 'changes need a check' : 'own data only', refused: false, error: false, outcome: 'ok', ms: data.random.int(40, 900),
    arguments: { ref: data.say(`R-${data.random.int(1000, 9999)}`) }, result: { note: data.say('Record found') }, ...more,
  })
}

/** What a run may have changed: a change that failed or is unsure may still have happened. */
export function changed(data: NodeData, run: SimRun): 'no' | 'yes' | 'maybe' {
  let state: 'no' | 'yes' | 'maybe' = 'no'
  for (const s of run.steps) {
    if (s.kind !== 'tool' || s.refused || !data.agents.find((a) => a.name === run.agent)?.tools.find((t) => t.name === s.tool)?.changes) continue
    if (s.error || s.outcome !== 'ok') return 'maybe'
    state = 'yes'
  }
  return state
}

export type Fate = 'done' | 'declined' | 'waiting' | 'running' | ReasonCode

/** A new run that started at `created` and came to `fate`. */
export function makeRun(data: NodeData, created: number, fate: Fate, agentName?: string): SimRun {
  const r = data.random
  const who = data.agents.find((a) => a.name === agentName) ?? (r.next() < 0.85 ? data.agents[0]! : r.pick(data.agents))
  const read = who.tools.find((t) => !t.changes)!
  const writes = who.tools.filter((t) => t.changes)
  const asks = writes.filter((t) => t.file_mode === 'ask')
  const run: SimRun = {
    id: r.hex(), request_id: `req_${r.hex(16)}`, org_id: `org_${r.int(10, 29)}`, user_id: `user_${r.int(100, 399)}`,
    agent: who.name, agent_version: who.version, model: data.model, status: 'failed', reason_code: null, outcome: null, confirmed: null,
    created, updated: created, ended: null, message: data.say(r.pick(PROFILES[data.id]!.messages)), answer: null, reason: null,
    tools: Object.fromEntries(who.tools.flatMap((t) => (t.mode === 'on' ? [] : [[t.name, t.mode]]))), approval: null, steps: [], next: null,
  }
  if (fate === 'refused') fate = 'declined' // A refused run is a done one
  let at = created
  const later = () => (at += r.int(300, 2500))
  const add = (s: Step) => run.steps.push(s)
  const finish = (status: SimRun['status'], code: ReasonCode | null, why: string | null) => {
    add(step(later(), 'finish', { outcome: code ?? status }))
    Object.assign(run, { status, reason_code: code, reason: why === null ? null : data.say(why), ended: at, updated: at })
  }

  add(step(later(), 'scope', { rule: 'own data only', outcome: 'ok', ms: r.int(2, 30) }))
  if (fate === 'paused') { // A run of a paused agent ends at once
    finish('stopped', fate, 'The agent is paused')
    return run
  }
  if (fate === 'model_unreachable' || fate === 'model_error') {
    add(step(later(), 'model', { error: true, outcome: fate, tokens_in: 0, tokens_out: 0, cost_usd: 0, ms: fate === 'model_unreachable' ? 20000 : r.int(400, 3000) }))
    finish('failed', fate, fate === 'model_unreachable' ? 'The model provider did not answer' : 'The model provider returned an error')
    return run
  }
  add(modelStep(data, later()))
  add(toolStep(data, later(), read, fate === 'tool_failed' ? { error: true, outcome: 'failed' } : {}))
  if (fate === 'running') {
    run.status = 'running'
  } else if (fate === 'waiting' && asks.length) {
    const t = r.pick(asks)
    add(modelStep(data, later()))
    add(step(later(), 'approval', { tool: t.name, rule: 'ask a person', outcome: 'waiting' }))
    run.status = 'waiting_for_approval'
    run.approval = {
      id: `apr_${r.hex(12)}`, tool: t.name, title: t.title, since: at, arguments: { ref: data.say(`R-${r.int(1000, 9999)}`), amount: r.int(5, 80) },
      evidence: [{ check: data.say('belongs_to_user'), ok: true, detail: data.say('The record is this user’s') }, { check: data.say('within_policy'), ok: r.next() < 0.85, detail: data.say('Compared with the policy') }],
    }
  } else if (fate === 'done' || fate === 'declined') {
    if (fate === 'done' && writes.length && r.next() < 0.25) {
      const t = r.pick(writes)
      if (t.file_mode === 'ask') add(step(later(), 'approval', { tool: t.name, rule: 'ask a person', approved: true, by: `user_${r.int(100, 399)}`, via: 'client', outcome: 'approved' }))
      add(toolStep(data, later(), t))
      run.confirmed = true
    }
    add(modelStep(data, later()))
    run.outcome = fate === 'done' ? 'answered' : 'refused'
    run.answer = data.say(fate === 'done' ? 'Done. Let me know if you need anything else.' : 'I can’t do that for you.')
    finish('done', null, null)
    return run
  } else if (fate === 'tool_unsure') {
    add(toolStep(data, later(), r.pick(writes), { error: true, outcome: 'unsure', result: null, ms: 15000 }))
    finish('failed', fate, 'The tool did not say whether the change was made')
  } else if (fate === 'stopped_by_person') {
    finish('stopped', fate, 'A person stopped it')
  } else if (fate !== 'waiting') {
    if (fate === 'too_many_steps') for (let i = 0; i < 2; i++) add(toolStep(data, later(), read))
    if (fate === 'check_failed') add(step(later(), 'other', { rule: 'answer check', refused: true, outcome: 'failed' }))
    finish('failed', fate, `Ended: ${fate.replaceAll('_', ' ')}`)
  }
  run.updated = at
  return run
}

const USUAL: ReasonCode[] = ['tool_failed', 'model_error', 'too_many_steps', 'check_failed', 'cut_off', 'cost_limit_run']
function usualFate(r: Random, codes: ReasonCode[]): Fate {
  const x = r.next()
  if (x < 0.04) return r.pick(codes)
  if (x < 0.06) return 'stopped_by_person'
  return x < 0.09 ? 'declined' : 'done'
}

export function makeNode(id: string, now: number, mark = ''): NodeData {
  const profile = PROFILES[id]
  if (!profile) throw new Error(`No made-up node called ${id}`)
  const random = seeded(id)
  const old = id === 'old-mill-main'
  const all = ['agents', 'limits', 'runs', 'metrics', 'changes', 'check', 'text', 'stop', 'decide', 'retry', 'pause', 'tools', 'set_limits', 'events', 'view']
  const limit = (value: number, ceiling: number): LimitValue => ({ value, file_value: value, ceiling })
  const data: NodeData = {
    id, random,
    say: (words) => (mark ? `${words} ${mark}` : words),
    version: old ? '0.6.2' : '1.4.0', commit: random.hex(12), model: old ? 'small-1' : 'small-2',
    started: now - 9 * DAY, deployed: now - 9 * DAY,
    counts: id !== 'tidy-homes-main',
    can: old ? all.filter((c) => !['metrics', 'limits', 'set_limits', 'retry', 'text', 'check', 'events', 'view'].includes(c)) : all,
    connection: { mode: 'full', text: false, decisions: id === 'harbor-books-main' || id === 'demo-shop-test', since: null, by: null },
    view: { parts: VIEW_PARTS.map(([id, name, shown]) => ({ id, name, shown, file_shown: shown })), changed_at: null, by: null, via: null },
    refused: old ? null : { wrong_key: 0, too_many: 0, invalid: 0 },
    broken: false,
    agents: profile.agents(),
    pauses: [],
    limits: {
      model_calls_per_run: limit(8, 20), usd_per_run: limit(0.02, 0.1), usd_per_day: limit(2, 10),
      usd_per_day_per_company: limit(0.5, 2), runs_per_minute: limit(30, 120),
    },
    runs: [], changes: [],
  }
  const record = (ago: number, kind: ChangeLine['kind'], by: string, what: string, more: Partial<ChangeLine> = {}) =>
    data.changes.push({ id: `chg_${random.hex(12)}`, at: now - ago, kind, by, via: by === 'node' ? 'node' : 'client', what, before: null, after: null, reason: null, ...more })

  record(9 * DAY, 'started', 'node', `Started version ${data.version}`)
  record(20 * DAY, 'tool', 'user_201', `Made a tool of ${data.agents[0]!.name} ask a person`, { before: 'on', after: 'ask' })
  record(14 * DAY, 'limit', 'user_201', 'Set the limit usd_per_run', { before: '0.05', after: '0.02' })

  const pausedAt = 5 * HOUR
  const codes = id === 'demo-shop-test' ? USUAL.filter((c) => c !== 'tool_failed') : USUAL
  // Since when Control has had the stock agent of the bookshop paused: it has no newer runs
  const stockPaused = id === 'harbor-books-main' ? 6 * HOUR : 0
  // At the repair firm, a tool was made stricter three days ago. Since then it says no far more often
  const stricterAt = id === 'northwind-repairs-main' ? 3 * DAY : 0
  const add = (ago: number, fate: Fate) => {
    const turned = ago < stricterAt && fate === 'done' && random.next() < 0.35 ? 'declined' : fate
    data.runs.push(makeRun(data, now - ago, turned, ago < stockPaused ? 'support' : undefined))
  }
  if (id === 'pine-dental-main') {
    data.broken = true
    data.version = '1.4.1'
    data.started = data.deployed = now - 2 * HOUR
    record(2 * HOUR, 'version', 'user_201', 'Updated the node', { before: '1.4.0', after: '1.4.1' })
  }
  const shift = id === 'tidy-homes-main' ? pausedAt : data.broken ? 2 * HOUR : 0
  // Squaring makes recent times more likely
  for (let i = 0; i < profile.runs; i++) add(shift + 180_000 + random.next() ** 2 * (30 * DAY - shift - 180_000), usualFate(random, codes))
  if (data.broken) for (let i = 0; i < 26; i++) add(60_000 + i * 270_000, i % 9 === 4 ? 'done' : 'model_unreachable')
  if (id === 'demo-shop-test') for (let i = 0; i < 9; i++) add(HOUR / 2 + i * 2 * HOUR, 'tool_unsure')
  for (let i = 0; i < profile.waiting; i++) add(4 * 60_000 + i * 37 * 60_000, 'waiting')
  for (let i = 0; i < profile.running; i++) {
    add(20_000 + i * 15_000, 'running')
    data.runs.at(-1)!.next = { at: now + (10 + i * 5) * 60_000, to: 'done' }
  }

  if (stockPaused) {
    const pause = { by: 'Control Owner', via: 'control', reason: 'Waiting for the new stock list' } as const
    data.pauses = [{ agent: 'stock', since: now - stockPaused, ...pause }]
    for (let i = 0; i < 3; i++) data.runs.push(makeRun(data, now - HOUR / 2 - i * HOUR, 'paused', 'stock'))
    record(stockPaused, 'pause', pause.by, 'Paused stock', { via: pause.via, reason: pause.reason })
  }
  if (id === 'lakeside-legal-main') {
    data.connection = { mode: 'off', text: false, decisions: false, since: now - 3 * DAY, by: 'user_310' }
    record(3 * DAY, 'connection', 'user_310', 'Switched the connection off', { before: 'full', after: 'off' })
  }
  if (id === 'northwind-repairs-main') {
    data.connection = { mode: 'read', text: false, decisions: false, since: now - 6 * DAY, by: 'user_220' }
    record(6 * DAY, 'connection', 'user_220', 'Allowed reading only', { before: 'full', after: 'read' })
    record(stricterAt, 'tool', 'user_220', 'Made send_message of dispatch ask a person', { before: 'on', after: 'ask' })
    data.agents[0]!.tools.find((t) => t.name === 'send_message')!.mode = 'ask'
    const midnight = now - (now % DAY)
    // Work every day, so that each week, and each side of the change, has enough to compare
    for (let i = 0; i < 84; i++) add((i + 0.5) * 4 * HOUR, usualFate(random, codes))
    for (let i = 0; i < 45; i++) add((now - midnight) * (i + 0.5) / 45, 'done')
    const spent = data.runs.filter((run) => run.created >= midnight).reduce((sum, run) => sum + run.steps.reduce((s, x) => s + (x.cost_usd ?? 0), 0), 0)
    data.limits.usd_per_day = limit(Math.ceil((spent / 0.92) * 1000) / 1000, 1)
  }
  if (id === 'tidy-homes-main') {
    data.pauses = [{ agent: null, since: now - pausedAt, by: 'user_144', via: 'client', reason: 'Checking the price list first' }]
    for (let i = 0; i < 6; i++) add(HOUR / 6 + i * 0.75 * HOUR, 'paused')
    record(pausedAt, 'pause', 'user_144', 'Paused all agents', { reason: 'Checking the price list first' })
  }
  if (id === 'demo-shop-test') data.connection.text = true
  if (id === 'harbor-books-main') data.refused = { wrong_key: 0, too_many: 3, invalid: 0 }
  if (id === 'demo-shop-test') data.refused = { wrong_key: 0, too_many: 0, invalid: 2 }

  // Some finished runs went to a person, and in some the app's check disagreed at first. At the repair firm
  // the check disagrees far more often since the tool change. Taken from the run's id, so that all else stays as it was
  for (const run of data.runs) {
    if (!data.counts || run.status !== 'done' || run.outcome !== 'answered') continue
    if (parseInt(run.id.slice(0, 4), 16) % 100 < 5) run.outcome = 'handed_over'
    const often = run.created > now - stricterAt ? 40 : 3
    run.claim_refused = parseInt(run.id.slice(4, 8), 16) % 100 < often
  }

  data.runs.sort(newestFirst)
  data.changes.sort((a, b) => b.at - a.at)
  return data
}

export const newestFirst = (a: SimRun, b: SimRun) => b.created - a.created || (a.id < b.id ? 1 : -1)
