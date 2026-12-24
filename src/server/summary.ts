/**
 * The summary for the client. Built from counts and codes only: nothing that a node, a user or a person in Control wrote goes in,
 * so no text of a run, no user id, no name and no reason.
 */
import type { FailureGroup, Unusual } from '../shared/api.ts'
import { own } from '../shared/checks.ts'
import type { Change, ReasonCode, Status } from '../shared/node-protocol.ts'
import { unusualWords } from '../shared/unusual.ts'
import { reasonWords } from './faults.ts'
import type { NodeProblem } from './node-client.ts'
import { plural } from './words.ts'

/** Null everywhere: it couldn't be checked. That is said, and never taken for "nothing". */
export interface SummaryFacts {
  status: Status | null
  problem: NodeProblem | null // Why there is no status
  failures: { groups: FailureGroup[]; total: number } | null
  unusual: Unusual[] | null
  changes: { day: Change[]; more: boolean } | null // Of the last 24 hours. `more`: there were too many to read them all
  done: { type: string; at: string; sure: boolean }[] // What Control did there in the last 24 hours. Not `sure`: nobody knows whether it worked
}

/** What we did, and what we tried. */
const DONE: Record<string, [did: string, tried: string]> = {
  'run.stop': ['We stopped a run', 'stop a run'], 'run.decide': ['We decided a waiting run', 'decide a waiting run'], 'run.retry': ['We started a run again', 'start a run again'],
  'agent.pause': ['We paused an assistant', 'pause an assistant'], 'agent.resume': ['We resumed an assistant', 'resume an assistant'],
  'tool.set': ['We changed what one of its tools may do', 'change what one of its tools may do'], 'limit.set': ['We changed a limit', 'change a limit'],
  'view.set': ['We changed what you see in your dashboard', 'change what you see in your dashboard'],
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
  const { status, failures, unusual, changes } = facts

  const happened: string[] = []
  const unknown: string[] = []
  if (!status) {
    happened.push(facts.problem === 'switched_off' ? 'Our connection to the assistant’s server is switched off, so we couldn’t check how it is.'
      : facts.problem === 'unreachable' ? 'We can’t reach the assistant’s server at the moment, so we couldn’t check how it is.' : 'The assistant’s server gave us no answer that we can use, so we couldn’t check how it is.')
  } else {
    if (status.services.some((s) => s.health === 'unhealthy')) happened.push('Part of the service is not working properly.')
    else if (status.services.some((s) => s.health === 'unknown')) unknown.push('We couldn’t check whether every part of the service is working.')
    if (status.pauses.length) {
      const all = status.pauses.some((p) => p.agent === null)
      happened.push(`${all ? 'All assistants are' : plural(status.pauses.length, 'assistant is', 'assistants are')} paused since ${when(status.pauses.map((p) => p.since).sort()[0]!)}.`)
    }
    if (status.today.usd >= status.today.usd_limit) happened.push('The cost limit for today is reached.')
    if (!unusual) unknown.push('We couldn’t check whether anything is unusual against the week before.')
  }
  // The node counts them all. The list of runs may be shorter, or missing
  const failed = Math.max(status?.counts.failed_24h ?? 0, failures?.total ?? 0)
  if (failed) {
    const began = failures?.groups.map((g) => g.began_at).sort()[0]
    const reasons = failures?.groups.slice(0, 3).map((g) => `${g.count} because of ${reasonWords(g.reason_code)[0]}`) ?? []
    happened.push(`In the last 24 hours, ${plural(failed, 'request')} failed${status ? ` out of ${Math.max(status.counts.runs_24h, failed)}` : ''}${reasons.length ? `: ${reasons.join(', ')}` : ''}.${
      began && failures!.total >= failed ? ` The first was on ${when(began)}.` : ` We couldn’t check the reason of ${reasons.length ? 'the others' : 'any of them'}.`}`)
  }
  // The client hears about their answers, not about our costs. Failures are counted above
  for (const u of unusual ?? []) if (u.metric !== 'cost' && u.metric !== 'failures') happened.push(`${unusualWords(u, when)}.`)
  if (!happened.length) happened.push(unknown.length ? 'We found no failures in the last 24 hours.' : 'We found no failures in the last 24 hours and nothing unusual.')

  const done = [
    ...(changes?.day ?? []).flatMap((c) => { const words = c.via === 'control' ? undefined : own(CHANGED, c.kind); return words ? [{ at: c.at, words }] : [] }),
    ...facts.done.flatMap((a) => { const words = own(DONE, a.type); return words ? [{ at: a.at, words: a.sure ? words[0] : `We tried to ${words[1]}, and don’t know yet whether it worked` }] : [] }),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((c) => `- ${when(c.at)}: ${c.words}.`)
  if (!changes) done.push(`We couldn’t check whether anything ${done.length ? 'else ' : ''}was changed in the last 24 hours.`)
  else if (changes.more) done.push('There were more changes in the last 24 hours than we list here.')

  const top = failures?.groups[0]?.reason_code
  const next = !status ? (facts.problem === 'switched_off' ? 'If you want us to look, please switch our connection on in your dashboard.' : 'We are looking into why we get no answer.')
    : status.pauses.some((p) => p.via === 'client') ? 'The pause was set on your side. Please tell us when it can be lifted, or lift it in your dashboard.'
      : own(NEXT, top) ?? (failed || unusual?.length ? 'We are looking into the cause.' : 'Please tell us the time and what you saw, so that we can find the request.')

  return [
    'What happened', ...happened, ...unknown, '',
    'What was done', ...(done.length ? done : ['Nothing has been changed in the last 24 hours.']), '',
    'What is next', next, 'We will write again when we know more.',
  ].join('\n')
}
