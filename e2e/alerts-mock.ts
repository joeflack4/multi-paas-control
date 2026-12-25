// The alerts part of the made-up server (mock-api.ts).
import type { Alert, Unchecked } from '../src/shared/api.ts'
import type { World } from './fixtures.ts'
import type { Reply } from './mock-api.ts'

export function alertsMock(world: World, on: boolean) {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const alert = (id: number, node: string, more: Pick<Alert, 'kind' | 'level' | 'title' | 'detail'> & Partial<Alert>): Alert => {
    const found = world.nodes.find((n) => n.id === node)!
    return {
      id, client_id: found.client_id, client_name: found.client_name, node_id: node, node_label: found.label, sure: 'Sure, as of the node’s last answer',
      since: at(90), known_at: at(12), cant_check: null, to: `/nodes/${node}`, came_back: 0, seen: null, closed: null, ...more,
    }
  }
  const open: Alert[] = on ? [
    alert(1, 'pine-dental-main', { kind: 'down', level: 'bad', title: 'Part of the node is down', detail: '1 service is not healthy' }),
    alert(2, 'pine-dental-main', { kind: 'failures', level: 'bad', title: 'Many runs fail', detail: '9 of 14 runs failed in 24 hours', to: '/nodes/pine-dental-main/runs?status=failed', came_back: 2 }),
    alert(3, 'old-mill-main', { kind: 'down', level: 'bad', title: 'The node doesn’t answer', detail: 'Control’s last try got no answer', sure: 'Likely: one try got no answer. It may be a network fault, or a node that is still waking up' }),
    alert(4, 'harbor-books-main', { kind: 'approval', level: 'warning', title: 'An approval waits long', detail: '2 runs wait for a person, the oldest for an hour or more', to: '/nodes/harbor-books-main/runs?status=waiting_for_approval' }),
    alert(5, 'northwind-repairs-main', { kind: 'limit', level: 'warning', title: 'Today’s cost limit is near', detail: '$4.62 of $5.00 used', to: '/nodes/northwind-repairs-main/limits', cant_check: 'The last try to ask the node failed, so this can’t be checked. It stays open until an answer says otherwise' }),
    { ...alert(6, 'tidy-homes-main', { kind: 'payment', level: 'warning', title: 'A payment failed', detail: 'Test or stand-in mode: no real money', sure: 'The public site said so', to: '/clients/tidy-homes' }), node_id: null, node_label: null },
  ] : []
  const closed: Alert[] = on ? [
    alert(7, 'harbor-books-main', { kind: 'failures', level: 'bad', title: 'Many runs fail', detail: '5 of 8 runs failed in 24 hours', closed: { at: at(200), why: 'Few runs fail now: under 3, or under one in ten' } }),
  ] : []
  const unchecked: Unchecked[] = []
  return {
    open, unchecked,
    handle(key: string, view: string | null, query: URLSearchParams): Reply | null {
      const mine = (a: Alert) => !view || a.client_id === view
      if (key === 'GET /alerts') {
        const client = query.get('client'), node = query.get('node')
        const asked = (a: Alert) => mine(a) && (!client || a.client_id === client) && (!node || a.node_id === null || a.node_id === node)
        return { status: 200, body: { open: open.filter(asked), closed: closed.filter(asked), open_total: open.filter(asked).length, unchecked: unchecked.filter((u) => (!view || u.client_id === view) && (!client || u.client_id === client) && (!node || u.node_id === null || u.node_id === node)) } }
      }
      const seen = /^POST \/clients\/[^/]+\/alerts\/(\d+)\/seen$/.exec(key)
      if (!seen) return null
      const found = open.find((a) => a.id === Number(seen[1]))
      if (!found || !mine(found)) return { status: 404, body: { error: 'There is no such open alert.', code: 'not_found' } }
      found.seen ??= { at: new Date().toISOString(), by: world.person!.name }
      return { status: 200, body: { ok: true } }
    },
  }
}
