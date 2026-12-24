/** "Find the fault": what the answers of a node add up to. No asking here, so that it can be tested on its own. */
import type { FailureGroup, Finding, Unusual, WaitingRun } from '../shared/api.ts'
import type { Agents, Change, Check, Limits, ReasonCode, Status } from '../shared/node-protocol.ts'
import { own } from '../shared/checks.ts'
import { named, quote } from '../shared/quote.ts'
import { unusualChange } from '../shared/unusual.ts'
import type { NodeProblem } from './node-client.ts'
import { OLD_APPROVAL_MS } from './node-state.ts'
import { ago, dollars, plural } from './words.ts'

const HOUR = 3600_000
/** A pass is refused if the node's clock is this far from ours. */
const CLOCK_MS = 25_000
const RIGHT_AFTER_MS = 30 * 60_000
const MANY = 3
const MANY_REFUSED = 5

/** Null: not asked, or the node gave no answer to it. */
export interface Gathered {
  status: { ok: true; value: Status } | { ok: false; code: NodeProblem; since: string | null; skewMs?: number }
  check: Check | null
  agents: Agents | null
  limits: Limits['limits'] | null
  failures: { groups: FailureGroup[]; total: number } | null
  waiting: WaitingRun[] | null
  changes: Change[] | null
  unusual: Unusual[] | null
  /** Runs in an average day of the last week. */
  usualRuns: number | null
}

export const REASON_WORDS: Record<ReasonCode, [what: string, next: string]> = {
  cost_limit_run: ['the cost limit for one run', 'See what these runs were doing. Raise the limit only if that is right'],
  cost_limit_day: ['the cost limit for the day', 'Look at today’s cost. Raise the limit, or wait until tomorrow (UTC)'],
  cost_limit_company: ['the cost limit for one company', 'Look at which company it is, and agree with the client what a day may cost'],
  too_many_steps: ['too many steps', 'Open one run and see where it goes in circles'],
  model_unreachable: ['the model provider not answering', 'Check the model provider’s status page and the node’s setting for it'],
  model_error: ['errors from the model provider', 'Check the model provider’s status page, and its key at the node'],
  tool_failed: ['a failing tool', 'Open one run, see which tool, and ask the client whether their system is up'],
  tool_unsure: ['a change that may or may not have been made', 'Ask the client to check these in their system before anyone tries again'],
  check_failed: ['a failed check', 'Open one run and see which check said no'],
  cut_off: ['being cut off', 'Look for a restart or an update of the node at that time'],
  stopped_by_person: ['a person stopping them', 'Ask who stopped them, and why'],
  paused: ['a paused agent', 'Resume the agent when the reason for the pause is gone'],
  refused: ['being refused', 'Open one run and see which rule said no'],
  other: ['something else', 'Open one run and read its steps'],
}
export const reasonWords = (code: string) => own<[what: string, next: string]>(REASON_WORDS, code) ?? REASON_WORDS.other

const CHECKS: Record<string, [string, string]> = {
  database: ['The node can’t use its database', 'Look at the database in the node’s cloud project'],
  model_provider: ['The model provider does not answer', 'Check the model provider’s status page and the node’s setting for it'],
  tools_address: ['The app’s tools address does not answer', 'Ask the client whether their app is up, and whether its address changed'],
  clock: ['The node’s clock is wrong', 'Look at the time settings of the node’s host'],
}

const SEVERITY = { critical: 0, warning: 1, info: 2 }
const CHANGE_WORDS: Record<string, string> = { version: 'an update', tool: 'a tool change', limit: 'a change of a limit', connection: 'a change of the connection' }

type Add = (id: string, severity: Finding['severity'], title: string, means: string, next: string, more?: { at?: string | null; to?: string }) => void

/** The node gave no status. Nothing else can be said. */
function noAnswer(add: Add, { code, since, skewMs }: Extract<Gathered['status'], { ok: false }>) {
  if (code === 'wrong_pass' && skewMs !== undefined && Math.abs(skewMs) > CLOCK_MS) {
    const off = `${Math.round(Math.abs(skewMs) / 1000)} seconds ${skewMs > 0 ? 'ahead of' : 'behind'} ours`
    add('clock', 'critical', 'The node refuses every pass because a clock is wrong', `The node’s clock is ${off}. A pass lasts one minute, so it arrives too old or not yet valid.`,
      'Set the clock of the node’s host right, or this computer’s. Then check again')
  } else if (code === 'wrong_pass') {
    add('pass', 'critical', 'The node refuses Control’s key', 'A clock is not the cause, so the node likely has another public key, or another node id.', 'Compare the node’s settings with its key in Control')
  } else if (code === 'switched_off') {
    add('off', 'critical', 'The client switched the connection off', 'Control can’t see or change anything. The assistant itself may well be working.', 'Ask the client to switch it on at their node. Only they can', { at: since })
  } else if (code === 'unreachable') {
    add('unreachable', 'critical', 'The node does not answer', 'It is down, or asleep and slow to wake. If it is down, the client’s app can’t reach it either.',
      'Check again in a minute. If still nothing, look at the service and its log at the host')
  } else if (code === 'node_fault') {
    add('fault', 'critical', 'The node answers, but has a fault', 'Such as no database. Runs are likely to fail.', 'Look at the node’s log and its database at the host')
  } else if (code === 'not_found') {
    add('setup', 'critical', 'The node isn’t set up for Control', 'It has no key of Control’s.', 'Set the node’s public keys for Control, and deploy it')
  } else {
    add('answer', 'critical', 'The node’s answer makes no sense', 'Control could not read it. The address may lead somewhere else.', 'Check the node’s address and version')
  }
}

function limitsReached(add: Add, s: Status, known: Gathered['limits']) {
  // A node that can't list its limits still says what today costs
  const limits = known ?? [{ name: 'usd_per_day' as const, value: s.today.usd_limit, used: s.today.usd }]
  for (const limit of limits) {
    if (limit.used === null) continue
    const share = limit.value > 0 ? limit.used / limit.value : limit.used > 0 ? 1 : 0
    if (share < 0.8) continue
    const money = `${dollars(limit.used)} of ${dollars(limit.value)}`
    const [what, shown] = limit.name === 'usd_per_day' ? ['Today’s cost limit', money]
      : limit.name === 'usd_per_day_per_company' ? ['The cost limit of a company', money] : ['The limit of runs a minute', `${limit.used} of ${limit.value}`]
    add(`limit.${limit.name}`, share >= 1 ? 'critical' : 'warning', `${what} is ${share >= 1 ? 'reached' : 'near'}`, `${shown}.${share >= 1 ? ' New work is refused until it resets or is raised.' : ''}`,
      'See what is using it, and agree with the client before raising it')
  }
}

export function findFaults(g: Gathered, now: number): Finding[] {
  const found: Finding[] = []
  const add: Add = (id, severity, title, means, next, more = {}) => void found.push({ id, severity, title, means, next, at: more.at ?? null, to: more.to ?? null })

  if (!g.status.ok) {
    noAnswer(add, g.status)
    return found
  }
  const s = g.status.value
  const failedChecks = (g.check?.checks ?? []).filter((c) => c.ok === false)

  for (const c of failedChecks) {
    const [title, next] = own(CHECKS, c.name) ?? [`The node’s check ${quote(c.name)} failed`, 'Look at the node’s log']
    add(`check.${c.name}`, 'critical', title, `The node tested itself, and says: ${quote(c.detail)}.`, next)
  }
  // Its own check says it better, if it found something
  if (!failedChecks.length) {
    for (const service of s.services.filter((x) => x.health === 'unhealthy')) {
      add(`service.${service.name}`, 'critical', `${named(service.name)} is not healthy`, service.detail ? `The node says: ${quote(service.detail)}.` : 'The node gives no detail.', 'Look at the node’s log')
    }
  }

  limitsReached(add, s, g.limits)

  for (const pause of s.pauses) {
    const client = pause.via === 'client'
    add(`pause.${pause.agent ?? 'all'}`, pause.agent ? 'warning' : 'critical', pause.agent ? `Agent ${quote(pause.agent)} is paused` : 'All agents are paused',
      `Paused by ${named(pause.by)}${client ? ' at the client' : ''}.${pause.reason ? ` The node says why: ${quote(pause.reason)}.` : ''} Its new runs end at once.`,
      client ? 'Ask the client. Only they can resume it' : 'Resume it when the reason is gone', { at: pause.since })
  }

  const stricter = (g.agents?.agents ?? []).flatMap((a) => a.tools.filter((t) => t.mode !== t.file_mode || t.mode === 'off').map((t) => ({ a: a.name, t })))
  if (stricter.length) {
    add('tools', stricter.some(({ t }) => t.mode === 'off') ? 'warning' : 'info', `${plural(stricter.length, 'tool is', 'tools are')} off or stricter than the file says`,
      `${stricter.slice(0, 6).map(({ a, t }) => `${named(a)}: ${named(t.name)} ${t.mode === 'off' ? 'is off' : 'asks a person first'}`).join('. ')}. The assistant may say no, or wait, where it used to act.`,
      'Ask whether that is meant. Only the owner can make a tool looser again')
  }

  for (const group of g.failures?.groups ?? []) {
    if (group.count < MANY) continue
    const [what, next] = reasonWords(group.reason_code)
    const began = Date.parse(group.began_at)
    const change = (g.changes ?? []).find((c) => Object.hasOwn(CHANGE_WORDS, c.kind) && began >= Date.parse(c.at) && began - Date.parse(c.at) <= RIGHT_AFTER_MS)
    const to = `runs?status=failed&reason_code=${encodeURIComponent(group.reason_code)}&time=24h`
    const failed = `${plural(group.count, 'run')} failed in 24 hours because of ${what}.`
    if (change) {
      add(`after.${group.reason_code}`, 'critical', `Failures began right after ${own(CHANGE_WORDS, change.kind)}`, `${failed} The first one came ${ago(began - Date.parse(change.at))} after it.`,
        `Ask what the change was for, and whether to go back. ${next}`, { at: change.at, to })
    } else {
      add(`failures.${group.reason_code}`, group.count >= 0.5 * s.counts.runs_24h ? 'critical' : 'warning', 'Many runs fail for one reason', failed, next, { at: group.began_at, to })
    }
  }

  const old = (g.waiting ?? []).filter((r) => now - Date.parse(r.since) >= OLD_APPROVAL_MS).sort((a, b) => a.since.localeCompare(b.since))
  if (old.length) {
    add('waiting', 'warning', `${plural(old.length, 'run has', 'runs have')} waited long for a person`, `The oldest for ${ago(now - Date.parse(old[0]!.since))}. The user gets no answer meanwhile.`,
      'Ask the client who decides these, and tell them', { at: old[0]!.since, to: 'runs?status=waiting_for_approval' })
  }

  if (s.connection.mode === 'read') add('read_only', 'info', 'The connection is read only', 'The client turned changes off. Control can look, but not stop or pause anything.', 'If something has to be changed, ask the client', { at: s.connection.since })

  const lacks = ([['check', 'test itself'], ['metrics', 'give numbers over time'], ['limits', 'list its limits'], ['retry', 'retry a run'], ['text', 'show text']] as const).filter(([key]) => !s.can.includes(key))
  if (lacks.length) add('old', 'info', `Version ${named(s.version)} lacks some things`, `It can’t ${lacks.map(([, words]) => words).join(', ')}.`, 'Agree an update with the client')

  const lastRun = s.counts.last_run_at
  if (lastRun && !s.pauses.length) {
    const gap = now - Date.parse(lastRun)
    const limit = g.usualRuns ? Math.max(6 * HOUR, (8 * 24 * HOUR) / g.usualRuns) : 24 * HOUR
    if (gap > limit) add('silent', 'warning', 'No runs for unusually long', `The last one started ${ago(gap)} ago. The client’s app may not be reaching the node.`, 'Ask the client to send one message now, and watch whether a run appears', { at: lastRun })
  }

  const refused = s.app_refused_24h
  if (refused && refused.wrong_key + refused.too_many + refused.invalid >= MANY_REFUSED) {
    const parts = [refused.wrong_key && `${refused.wrong_key} with a wrong key`, refused.too_many && `${refused.too_many} as too many`, refused.invalid && `${refused.invalid} as not valid`].filter(Boolean)
    add('refused', refused.wrong_key ? 'critical' : 'warning', 'The node refuses requests of the client’s app', `In 24 hours: ${parts.join(', ')}. These never become runs.`,
      refused.wrong_key ? 'Check the app’s key with the client' : refused.too_many >= refused.invalid ? 'Ask what the app sends so often' : 'Ask the client what changed in their app')
  }

  for (const u of g.unusual ?? []) {
    // Said already, with the reason
    if (u.metric === 'failures' && found.some((f) => f.id.startsWith('after.') || f.id.startsWith('failures.'))) continue
    add(`unusual.${u.metric}`, u.metric === 'p50' || u.metric === 'p95' || u.metric === 'cost' ? 'info' : 'warning', unusualChange(u),
      u.since ? 'Compared with the time before the last change at the node.' : 'This week compared with the week before.',
      u.metric === 'refusals' ? 'Open some refused runs, and see which rule or tool says no' : 'Open some runs from before and after, and compare', { at: u.since?.at, to: 'runs' })
  }

  // Stable: within one severity the order above stays
  return found.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity])
}
