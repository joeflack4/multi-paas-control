import type { NodeState } from '../shared/api.ts'
import type { Status } from '../shared/node-protocol.ts'
import { named } from '../shared/quote.ts'
import type { NodeProblem } from './node-client.ts'
import { ago, dollars, plural } from './words.ts'

const HOUR = 3600_000
export const OLD_APPROVAL_MS = HOUR
export const STALE_MS = 24 * HOUR

export interface Known { status: Status | null; seen_at: Date | null; tried_at: Date | null; problem: NodeProblem | null }

/** How Control sees a node, and one short line that says why. The worst thing wins. */
export function nodeState({ status, seen_at, tried_at, problem }: Known, now = new Date()): { state: NodeState; why: string | null } {
  if (problem === 'switched_off') return { state: 'switched_off', why: 'The client switched the connection off' }
  if (problem === 'node_fault') return { state: 'unhealthy', why: 'The node answers, but has a fault, such as no database' }
  if (problem === 'wrong_pass') return { state: 'unreachable', why: 'The node refused Control\'s key' }
  if (problem === 'bad_answer') return { state: 'unreachable', why: 'The node\'s last answer made no sense' }
  if (problem === 'not_found') return { state: 'unreachable', why: 'The node isn\'t set up for Control' }
  if (problem) return { state: 'unreachable', why: 'The node did not answer the last time' }
  if (!status || !seen_at) return { state: 'unknown', why: tried_at ? 'No answer is known' : 'Not asked yet' }

  const { services, counts, today, pauses } = status
  const unhealthy = (why: string) => ({ state: 'unhealthy' as const, why })
  const attention = (why: string) => ({ state: 'attention' as const, why })

  const down = services.filter((s) => s.health === 'unhealthy')
  if (down.length) return unhealthy(`${down.slice(0, 3).map((s) => named(s.name.slice(0, 60))).join(', ')}${down.length > 3 ? ` and ${down.length - 3} more` : ''} ${down.length === 1 ? 'is' : 'are'} not healthy`)
  // A limit of 0 is reached by definition: nothing may be spent
  if (today.usd >= today.usd_limit) return unhealthy(`Today's cost limit of ${dollars(today.usd_limit)} is reached`)
  const { failed_24h: failed, runs_24h: runs } = counts
  const failures = `${failed} of ${plural(runs, 'run')} failed in 24 hours`
  if (failed >= 3 && failed / runs >= 0.5) return unhealthy(failures)

  if (pauses.some((p) => p.agent === null)) return attention('All agents are paused')
  if (pauses.length) return attention(pauses.length === 1 ? `${named(pauses[0]!.agent!)} is paused` : `${pauses.length} agents are paused`)
  if (failed > 0 && failed / runs >= 0.1) return attention(failures)
  const waited = counts.oldest_waiting_at ? now.getTime() - Date.parse(counts.oldest_waiting_at) : 0
  if (counts.waiting > 0 && waited >= OLD_APPROVAL_MS) return attention(`${plural(counts.waiting, 'run')} waiting for approval, the oldest for ${ago(waited)}`)
  if (today.usd >= 0.8 * today.usd_limit) return attention(`${dollars(today.usd)} of today's ${dollars(today.usd_limit)} is used`)

  const age = now.getTime() - seen_at.getTime()
  if (age >= STALE_MS) return { state: 'unknown', why: `Was healthy ${ago(age)} ago. Not asked since` }
  if (services.some((s) => s.health === 'unknown')) return { state: 'unknown', why: 'The node doesn\'t know how all its services are' }
  return { state: 'healthy', why: null }
}
