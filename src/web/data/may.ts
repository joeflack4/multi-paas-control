/** Why a change at a node can't be made now, in words, or null. It only explains: the server decides again in any case. */
import { ROLE_ORDER, type NodeLine, type Person, type Role } from '../../shared/api.ts'
import { can } from './nodes.ts'

export function blocked(node: NodeLine, person: Person | null | undefined, need: string, role: Role): string | null {
  if (node.state === 'switched_off') return 'The client switched this node off.'
  if (!can(node, need)) return 'This node’s version can’t do this.'
  if (node.status?.connection.mode === 'read') return 'The client turned changes off at the node.'
  if (node.state === 'unreachable') return 'The node is unreachable.'
  if (!person) return 'Sign in first.'
  if (ROLE_ORDER.indexOf(person.role) < ROLE_ORDER.indexOf(role)) return role === 'owner' ? 'Only the owner can do this.' : 'Your role can only look.'
  return null
}
