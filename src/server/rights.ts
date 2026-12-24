/** Who may do what. The only place that decides. */
import { ROLE_ORDER, type AnyAction, type Person, type Role } from '../shared/api.ts'

/** What a route needs. Every route has one. */
export type Rule = 'anyone' | { role: Role; text?: boolean }

const atLeast = (person: Person, role: Role) => ROLE_ORDER.indexOf(person.role) >= ROLE_ORDER.indexOf(role)

export function mayUse(rule: Rule, person: Person | null): boolean {
  if (rule === 'anyone') return true
  return person !== null && atLeast(person, rule.role) && (!rule.text || person.may_read_text)
}

/** `loosens`: it would allow an agent more than it may now. */
export function mayDo(type: AnyAction['type'], loosens: boolean, person: Person): boolean {
  switch (type) {
    case 'run.stop': case 'agent.pause': return atLeast(person, 'helper')
    case 'tool.set': return atLeast(person, loosens ? 'owner' : 'helper')
    case 'run.decide': return atLeast(person, 'helper') && person.may_decide
    case 'run.retry': case 'agent.resume': case 'limit.set': case 'view.set': return atLeast(person, 'owner')
    case 'node.create': case 'event_key.add': case 'event_key.retire': case 'site_key.add': case 'site_key.retire': return atLeast(person, 'owner')
    default: return false
  }
}

/** What this person confirmed in the last 10 minutes: how many changes, and at how many nodes the same kind as this one. */
export interface Recent { changes: number; nodes: number }

/** Why this change needs a passkey use of its own, or null. `risky` is what the preview found. In the call view it tells no count: that's of all clients. */
export function passkeyWhy(action: AnyAction, risky: boolean, recent: Recent, inView = false): string | null {
  const wholeNode = action.type === 'limit.set' || action.type === 'view.set' || ((action.type === 'agent.pause' || action.type === 'agent.resume') && action.agent === null)
  if (wholeNode) return 'This touches the whole node, so it needs your passkey'
  if (risky || action.type === 'agent.resume') return 'This is a risky action, so it needs your passkey'
  if (inView && (recent.changes >= 5 || recent.nodes >= 3)) return 'You made many changes in the last 10 minutes, so each further one needs your passkey'
  if (recent.changes >= 5) return `You made ${recent.changes} changes in the last 10 minutes, so each further one needs your passkey`
  if (recent.nodes >= 3) return `You made this kind of change at ${recent.nodes} nodes in the last 10 minutes, so each further one needs your passkey`
  return null
}
