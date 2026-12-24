/** What an event may hold, and one line for a person. Names of a node are shown as plain text. */
import type { z } from 'zod'
import type { EventType } from '../shared/node-protocol.ts'
import { dollars } from './words.ts'

export type EventName = z.infer<typeof EventType>
export type EventData = Record<string, string | number | boolean | null>

/** The fields of docs/node-protocol.md. Anything else a node sends is left out, so that no text of a user gets in by mistake. */
const FIELDS: Record<EventName, string[]> = {
  started: ['version', 'commit'], run_failed: ['run', 'agent', 'reason_code'], run_waiting: ['run', 'agent', 'tool'],
  limit_near: ['limit', 'used', 'value'], limit_reached: ['limit', 'used', 'value'],
  service_unhealthy: ['service', 'detail'], service_healthy: ['service', 'detail'], connection_changed: ['mode'],
  changed: ['id', 'kind', 'by', 'via', 'what', 'before', 'after', 'reason'],
}
export const knownData = (type: EventName, data: EventData): EventData =>
  Object.fromEntries(FIELDS[type].filter((name) => Object.hasOwn(data, name)).map((name) => [name, data[name]!]))

const LIMITS: Record<string, string> = {
  model_calls_per_run: 'model calls for one run', usd_per_run: 'cost of one run', usd_per_day: 'cost a day', usd_per_day_per_company: 'cost a day for one company', runs_per_minute: 'runs a minute',
}
const MODES: Record<string, string> = { full: 'The client switched the connection on', read: 'The client allows Control to look, but not to change', off: 'The client switched the connection off' }

export function eventWords(type: EventName, data: EventData): string {
  const say = (name: string, other: string) => { const v = data[name]; return v === undefined || v === null || v === '' ? other : String(v) }
  const limit = () => {
    const amount = (name: string) => { const v = data[name]; return typeof v !== 'number' ? '?' : say('limit', '').startsWith('usd') ? dollars(v) : String(v) }
    return `${LIMITS[say('limit', '')] ?? 'a limit'} (${amount('used')} of ${amount('value')})`
  }
  switch (type) {
    case 'started': return `The node started, version ${say('version', 'unknown')}`
    case 'run_failed': return `A run of ${say('agent', 'an agent')} failed: ${say('reason_code', 'other').replaceAll('_', ' ')}`
    case 'run_waiting': return `A run of ${say('agent', 'an agent')} waits for a person, to use ${say('tool', 'a tool')}`
    case 'limit_near': return `Near the limit: ${limit()}`
    case 'limit_reached': return `Limit reached: ${limit()}`
    case 'service_unhealthy': return `${say('service', 'A service')} is not healthy`
    case 'service_healthy': return `${say('service', 'A service')} is healthy again`
    case 'connection_changed': return MODES[say('mode', '')] ?? 'The connection was changed'
    case 'changed': return say('what', 'Something was changed')
  }
}
