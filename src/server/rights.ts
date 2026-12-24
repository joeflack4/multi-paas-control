/** Who may do what. The only place that decides. */
import { ROLE_ORDER, type ActionRequest, type Person, type Role } from '../shared/api.ts'

/** What a route needs. Every route has one. */
export type Rule = 'anyone' | { role: Role; text?: boolean }

const atLeast = (person: Person, role: Role) => ROLE_ORDER.indexOf(person.role) >= ROLE_ORDER.indexOf(role)

export function mayUse(rule: Rule, person: Person | null): boolean {
  if (rule === 'anyone') return true
  return person !== null && atLeast(person, rule.role) && (!rule.text || person.may_read_text)
}

/** `loosens`: it would allow an agent more than it may now. */
export function mayDo(type: ActionRequest['type'], loosens: boolean, person: Person): boolean {
  switch (type) {
    case 'run.stop': case 'agent.pause': return atLeast(person, 'helper')
    case 'tool.set': return atLeast(person, loosens ? 'owner' : 'helper')
    case 'run.decide': return atLeast(person, 'helper') && person.may_decide
    case 'run.retry': case 'agent.resume': case 'limit.set': return atLeast(person, 'owner')
    default: return false
  }
}
