/**
 * The summary for the client. Built from counts and codes only: nothing that a node, a user or a person in Control wrote goes in,
 * so no text of a run, no user id, no name and no reason.
 */
import type { ActionRequest, FailureGroup, Unusual } from '../shared/api.ts'
import type { Change, ReasonCode, Status } from '../shared/node-protocol.ts'
import { unusualWords } from '../shared/unusual.ts'
import { reasonWords } from './faults.ts'
import { plural } from './words.ts'

export interface SummaryFacts {
  status: Status | null // Null: the node gives no answer
  failures: { groups: FailureGroup[]; total: number } | null
  unusual: Unusual[]
  changes: Change[] // Of the last 24 hours
  done: { type: ActionRequest['type']; at: string }[] // What Control did there in the last 24 hours, and that worked
}

const DONE: Record<ActionRequest['type'], string> = {
  'run.stop': 'We stopped a run', 'run.decide': 'We decided a waiting run', 'run.retry': 'We started a run again', 'agent.pause': 'We paused an assistant',
  'agent.resume': 'We resumed an assistant', 'tool.set': 'We changed what one of its tools may do', 'limit.set': 'We changed a limit', 'view.set': 'We changed what you see in your dashboard',
}
const CHANGED: Record<string, string> = {
  version: 'The software was updated', tool: 'What a tool may do was changed', limit: 'A limit was changed', pause: 'An assistant was paused', resume: 'An assistant was resumed',
  connection: 'Our connection was changed',
}
const NEXT: Partial<Record<ReasonCode, string>> = {
  model_unreachable: 'We are checking the service that runs the language model.', model_error: 'We are checking the service that runs the language model.',
  tool_failed: 'Please check that your system, which the assistant calls, is up.', tool_unsure: 'Please check in your system whether these changes were made, before anything is tried again.',
  cost_limit_day: 'We would like to agree on the daily cost limit with you.', cost_limit_company: 'We would like to agree on the cost limit for one company with you.',
}

export function clock(iso: string, timeZone: string | null) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: timeZone ?? 'UTC', timeZoneName: 'short' }).format(new Date(iso))
}

export function summaryText(facts: SummaryFacts, timeZone: string | null): string {
  const when = (iso: string) => clock(iso, timeZone)
  const { status, failures } = facts

  const happened: string[] = []
  if (!status) happened.push('We can’t reach the assistant’s server at the moment.')
  else {
    if (status.services.some((s) => s.health === 'unhealthy')) happened.push('Part of the service is not working properly.')
    if (status.pauses.length) {
      const all = status.pauses.some((p) => p.agent === null)
      happened.push(`${all ? 'All assistants are' : plural(status.pauses.length, 'assistant is', 'assistants are')} paused since ${when(status.pauses.map((p) => p.since).sort()[0]!)}.`)
    }
    if (status.today.usd >= status.today.usd_limit) happened.push('The cost limit for today is reached.')
  }
  if (failures?.total) {
    const began = failures.groups.map((g) => g.began_at).sort()[0]!
    const reasons = failures.groups.slice(0, 3).map((g) => `${g.count} because of ${reasonWords(g.reason_code)[0]}`)
    happened.push(`In the last 24 hours, ${plural(failures.total, 'request')} failed${status ? ` out of ${Math.max(status.counts.runs_24h, failures.total)}` : ''}: ${reasons.join(', ')}. The first was on ${when(began)}.`)
  }
  // The client hears about their answers, not about our costs. Failures are counted above
  for (const u of facts.unusual) if (u.metric !== 'cost' && u.metric !== 'failures') happened.push(`${unusualWords(u, when)}.`)
  if (!happened.length) happened.push('We found no failures in the last 24 hours and nothing unusual.')

  const done = [
    ...facts.changes.filter((c) => c.via !== 'control' && CHANGED[c.kind]).map((c) => ({ at: c.at, words: CHANGED[c.kind]! })),
    ...facts.done.map((a) => ({ at: a.at, words: DONE[a.type] })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((c) => `- ${when(c.at)}: ${c.words}.`)

  const top = failures?.groups[0]?.reason_code as ReasonCode | undefined
  const next = !status ? 'We are looking into why the server does not answer.'
    : status.pauses.some((p) => p.via === 'client') ? 'The pause was set on your side. Please tell us when it can be lifted, or lift it in your dashboard.'
      : (top && NEXT[top]) ?? (failures?.total || facts.unusual.length ? 'We are looking into the cause.' : 'Please tell us the time and what you saw, so that we can find the request.')

  return [
    'What happened', ...happened, '',
    'What was done', ...(done.length ? done : ['Nothing has been changed in the last 24 hours.']), '',
    'What is next', next, 'We will write again when we know more.',
  ].join('\n')
}
