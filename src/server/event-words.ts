/** What an event may hold, and one line for a person. What a node wrote itself is quoted. */
import type { z } from 'zod'
import { own } from '../shared/checks.ts'
import { EventData as Known, type EventType } from '../shared/node-protocol.ts'
import { named, quote } from '../shared/quote.ts'
import { dollars } from './words.ts'

export type EventName = z.infer<typeof EventType>
export type EventData = Record<string, string | number | boolean | null>

/** Only the fields we know, with values we know. Null if one has another value. */
export const knownData = (type: EventName, data: unknown): EventData | null => (Known[type].safeParse(data).data as EventData | undefined) ?? null

const LIMITS: Record<string, string> = {
  model_calls_per_run: 'model calls for one run', usd_per_run: 'cost of one run', usd_per_day: 'cost a day', usd_per_day_per_company: 'cost a day for one company', runs_per_minute: 'runs a minute',
}
const MODES: Record<string, string> = { full: 'The client switched the connection on', read: 'The client allows Control to look, but not to change', off: 'The client switched the connection off' }

/** Also for lines that an older Control kept, whatever they hold. */
export function eventWords(type: EventName, data: EventData): string {
  const has = (name: string) => { const v = own(data, name); return v === undefined || v === null || v === '' ? null : String(v) }
  const say = (name: string, other: string) => { const v = has(name); return v === null ? other : named(v) }
  const limit = () => {
    const amount = (name: string) => { const v = own(data, name); return typeof v !== 'number' ? '?' : has('limit')?.startsWith('usd') ? dollars(v) : String(v) }
    return `${own(LIMITS, has('limit')) ?? 'a limit'} (${amount('used')} of ${amount('value')})`
  }
  switch (type) {
    case 'started': return `The node started, version ${say('version', 'unknown')}`
    case 'run_failed': return `A run of ${say('agent', 'an agent')} failed: ${say('reason_code', 'other').replaceAll('_', ' ')}`
    case 'run_waiting': return `A run of ${say('agent', 'an agent')} waits for a person, to use ${say('tool', 'a tool')}`
    case 'limit_near': return `Near the limit: ${limit()}`
    case 'limit_reached': return `Limit reached: ${limit()}`
    case 'service_unhealthy': return `${say('service', 'A service')} is not healthy`
    case 'service_healthy': return `${say('service', 'A service')} is healthy again`
    case 'connection_changed': return own(MODES, has('mode')) ?? 'The connection was changed'
    case 'changed': { const what = has('what'); return what === null ? 'Something was changed' : `The node says: ${quote(what)}` }
    default: return 'Something happened at the node'
  }
}
