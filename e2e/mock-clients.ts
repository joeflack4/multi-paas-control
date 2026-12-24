// The clients, calls and call view part of the made-up server (mock-api.ts).
import { deletions, REQUEST, request } from './intake-fixtures.ts'
import type { Call, ClientDetail, ClientInfo, Contact, Note, Problem, RecordLine } from '../src/shared/api.ts'
import type { World } from './fixtures.ts'
import type { MockOptions, Reply } from './mock-api.ts'

const ok = (body: unknown): Reply => ({ status: 200, body })
const fail = (status: number, code: string, error: string): Reply => ({ status, body: { error, code } })

export function mockClients(world: World, options: MockOptions = {}) {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const clients: ClientInfo[] = world.nodes.map((n) => ({
    id: n.client_id, name: n.client_name, plan: 'Standard', state: n.client_id === 'tidy-homes' ? 'paused' : n.client_id === 'demo-shop' ? 'trial' : 'active',
    time_zone: n.client_id === 'northwind-repairs' ? 'Europe/Dublin' : 'America/New_York', app_url: `https://app.${n.client_id}.example.com`, dashboard_url: null,
  }))
  const contacts: Record<string, Contact[]> = {
    'harbor-books': [{ id: 'c1', name: 'Maya Ortiz', role: 'Owner', email: 'maya.ortiz@harbor-books.example.com', phone: '555-0101', reach: 'Email first, calls after 10' }],
    'pine-dental': [{ id: 'c2', name: 'Lena Park', role: 'Practice owner', email: 'lena.park@pine-dental.example.com', phone: '555-0111', reach: 'Phone, at lunch' }],
  }
  const notes: Record<string, Note[]> = { 'harbor-books': [{ id: 'n1', body: 'Refunds above $50 go to Maya.\nBusy on Saturdays.', person: 'Sam Rivers', created_at: at(4000), changed_at: null }] }
  const problem = (id: string, client_id: string, title: string, state: Problem['state'], minutes: number): Problem => ({
    id, client_id, client_name: clients.find((c) => c.id === client_id)!.name, title, state, since: at(minutes), solved_at: null, node_id: `${client_id}-main`, node_label: 'Main',
  })
  const problems = [problem('p1', 'pine-dental', 'Bookings by the assistant fail now and then', 'open', 2900), problem('p2', 'harbor-books', 'Refunds wait too long for a person', 'waiting', 1500)]
  const calls: Call[] = []
  let view: string | null = null
  let next = 0

  const line = (what: string, kind: string, client_id: string): RecordLine => ({
    n: (world.record[0]?.n ?? 0) + 1, at: at(0), person: world.person!.name, kind, node_id: null, node_label: null, client_id, what, reason: null, outcome: 'ok',
  })
  const running = () => calls.find((c) => !c.ended_at && (!view || c.client_id === view)) ?? null
  const nodes = () => world.nodes.filter((n) => !view || n.client_id === view)
  const open = () => problems.filter((p) => p.state !== 'solved' && (!view || p.client_id === view))

  return {
    problems, calls,
    get view() { return view },
    set view(client: string | null) { view = client },
    callView: () => { const c = clients.find((c) => c.id === view); return c ? { client_id: c.id, client_name: c.name } : null },
    nodes, running,
    /** Null: not one of these. */
    handle(key: string, body: any): Reply | null {
      if (key === 'GET /home') return ok({ deletions: view ? null : deletions, requests: view ? null : [request(REQUEST)], requests_more: !!options.junk, requests_skipped: options.skipped ?? 0, deletions_more: false, problems: open(), nodes: nodes().filter((n) => n.state !== 'healthy'), waiting: nodes().filter((n) => n.status?.counts.waiting), calls: calls.filter((c) => !view || c.client_id === view) })
      if (key === 'GET /clients') {
        return ok({ clients: clients.filter((c) => !view || c.id === view).map((c) => ({ ...c, nodes: world.nodes.filter((n) => n.client_id === c.id), open_problems: open().filter((p) => p.client_id === c.id).length })) })
      }
      if (key === 'GET /calls/current') return ok({ call: running() })
      if (key === 'POST /call-view/leave') { view = null; return ok({ ok: true }) }
      if (key === 'POST /calls/current/notes') { const call = running()!; call.notes = body.notes; return ok({ ok: true }) }
      if (key === 'POST /calls/current/end') {
        const call = running()
        if (!call || call.id !== body.call_id) return fail(409, 'changed', 'That call has ended.')
        Object.assign(call, { ended_at: at(0), notes: body.notes, outcome: body.outcome, left_to_do: body.left_to_do })
        if (body.add_problem && body.left_to_do) problems.push(problem(`p${++next + 10}`, call.client_id, body.left_to_do, 'open', 0))
        return ok({ ok: true })
      }
      const [method, path] = key.split(' ') as [string, string]
      const match = /^\/clients(?:\/([^/]+)(?:\/(.+))?)?$/.exec(path)
      if (!match || method === 'GET' && match[2]) return null
      if (!match[1]) {
        const id = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
        clients.push({ id, name: body.name, plan: '', state: 'trial', time_zone: null, app_url: null, dashboard_url: null })
        return ok({ id })
      }
      const client = clients.find((c) => c.id === decodeURIComponent(match[1]!))
      if (!client || (view && client.id !== view)) return fail(404, 'not_found', 'There is no such client.')
      const part = match[2]
      if (method === 'GET') {
        const detail: ClientDetail = {
          client, contacts: contacts[client.id] ?? [], notes: notes[client.id] ?? [], problems: problems.filter((p) => p.client_id === client.id),
          nodes: world.nodes.filter((n) => n.client_id === client.id), calls: calls.filter((c) => c.client_id === client.id),
        }
        return ok(detail)
      }
      if (!part) { Object.assign(client, body); return ok({ ok: true }) }
      if (part === 'call-view') { view = client.id; return ok({ ok: true }) }
      if (part === 'calls') {
        if (calls.some((c) => !c.ended_at)) return fail(409, 'changed', 'You are on a call already. End it first.')
        if (body.call_view) view = client.id
        calls.unshift({
          id: `call_${++next}`, client_id: client.id, client_name: client.name, node_id: body.node_id, person: world.person!.name, started_at: at(0), ended_at: null,
          notes: '', outcome: null, left_to_do: '', done: [line('Stop this run: a made-up run', 'action.confirmed', client.id)],
        })
        return ok({ id: calls[0]!.id })
      }
      if (part === 'notes') { (notes[client.id] ??= []).unshift({ id: `n${++next + 10}`, body: body.body, person: world.person!.name, created_at: at(0), changed_at: null }); return ok({}) }
      if (part === 'contacts') { (contacts[client.id] ??= []).push({ id: `c${++next + 10}`, ...body }); return ok({}) }
      const removed = /^(notes|contacts)\/([^/]+)\/remove$/.exec(part)
      if (removed) {
        const list: { id: string }[] = (removed[1] === 'notes' ? notes : contacts)[client.id] ?? []
        list.splice(list.findIndex((x) => x.id === removed[2]), 1)
        return ok({ ok: true })
      }
      if (part === 'problems') { problems.push({ ...problem(`p${++next + 10}`, client.id, body.title, body.state, 0), node_id: body.node_id }); return ok({}) }
      return fail(404, 'not_found', 'There is no such thing.')
    },
  }
}
