/** An `Unusual` in words, for the pages, the faults and the summary. `when` writes a time. */
import type { Unusual } from './api.ts'
import { own } from './checks.ts'

const percent = (share: number) => `${Math.round(share * 100)}%`
const seconds = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} s`
const dollars = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`

const CHANGES: Record<string, string> = { version: 'the update', tool: 'the tool change', limit: 'the change of a limit', connection: 'the connection change' }

const WORDS = {
  refusals: ['Refusals went', percent], failures: ['Failures went', percent], unconfirmed: ['Work that the app didn’t confirm went', percent],
  p50: ['The usual time for an answer went', seconds], p95: ['The time for the slowest answers went', seconds], cost: ['The cost of one run went', dollars],
} as const

/** Without the time it is compared with. */
export function unusualChange(u: Unusual): string {
  const [what, format] = WORDS[u.metric]
  return `${what} from ${format(u.before)} to ${format(u.after)}`
}

export function unusualWords(u: Unusual, when: (iso: string) => string): string {
  const since = u.since ? `since ${own(CHANGES, u.since.kind) ?? 'the change'} at ${when(u.since.at)}` : 'this week, against the week before'
  return `${unusualChange(u)} ${since}`
}
