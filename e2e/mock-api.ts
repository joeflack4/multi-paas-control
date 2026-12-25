// A small stand-in for Control's own server, as src/shared/api.ts describes it.
import type { ActionPreview, ActionRequest, ActionResult, RunLine } from '../src/shared/api.ts'
import { actMock } from './act-mock.ts'
import { alertsMock } from './alerts-mock.ts'
import { callAnswer } from './call-mock.ts'
import { intakeMock } from './intake-fixtures.ts'
import { makeWorld, owner, type World } from './fixtures.ts'
import { mockClients } from './mock-clients.ts'

export interface Reply { status: number; body: unknown }
export interface MockOptions {
  confirm?: 'done' | 'refused' | 'unsure' | 'changed_once' | 'expired' | 'passkey_needed_once'
  passkey?: boolean // The preview says it's risky
  junk?: number // So many more requests from the site
  skipped?: number // So many requests that can't be shown
  alerts?: boolean // Some open alerts, and a closed one
}

const ok = (body: unknown): Reply => ({ status: 200, body })
const fail = (status: number, code: string, error: string): Reply => ({ status, body: { error, code } })
const challenge = 'bWFkZS11cC1jaGFsbGVuZ2UtZm9yLXRlc3Rz'

export function createMock(options: MockOptions = {}, world: World = makeWorld()) {
  const calls: string[] = [] // "GET /nodes", for the tests
  const bodies: Record<string, unknown> = {}
  const actions = new Map<string, ActionRequest>()
  const intake = intakeMock()
  let previews = 0
  let changed = options.confirm === 'changed_once'
  let again = options.confirm === 'passkey_needed_once'
  const clients = mockClients(world, options)
  const acts = actMock(world)
  const alerts = alertsMock(world, !!options.alerts)

  const session = () => ok({ person: world.person, setup: world.setup, demo: world.demo, call_view: world.person ? clients.callView() : null })
  const short = (run: RunLine & { steps?: unknown }): RunLine => {
    const { id, org_id, user_id, agent, agent_version, model, status, stopping, reason_code, outcome, confirmed, waiting_for, model_calls, tokens_in, tokens_out, cost_usd, created_at, updated_at, ended_at } = run
    return { id, org_id, user_id, agent, agent_version, model, status, stopping, reason_code, outcome, confirmed, waiting_for, model_calls, tokens_in, tokens_out, cost_usd, created_at, updated_at, ended_at }
  }

  function handle(method: string, url: URL, body: any): Reply {
    const path = url.pathname.replace(/^\/api/, '')
    const q = url.searchParams
    const key = `${method} ${path}`
    calls.push(key)
    bodies[key] = body

    if (key === 'GET /session') return session()
    if (/^POST \/auth\/(login|again)\/options$/.test(key)) return ok({ challenge, rpId: url.hostname, userVerification: 'required', timeout: 60000 })
    if (key === 'POST /auth/register/options') {
      return ok({ challenge, rp: { name: 'MultiPaaS Control', id: url.hostname }, user: { id: 'cGVyc29uXzE', name: 'sam', displayName: 'Sam Rivers' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, timeout: 60000 })
    }
    if (key === 'POST /auth/login/verify' || key === 'POST /auth/register/verify') { world.person = { ...owner }; world.setup = false; return session() }
    if (key === 'POST /auth/again/verify') return ok({ ok: true })
    if (key === 'POST /auth/logout') { world.person = null; return ok({ ok: true }) }
    if (!world.person) return fail(401, 'not_signed_in', 'Sign in first.')

    const taken = intake(key, body, options, q)
    if (taken) return taken

    const theirs = alerts.handle(key, clients.view, q) ?? clients.handle(key, body) ?? acts.handle(key)
    if (theirs) return theirs
    if (key === 'GET /nodes') return ok({ nodes: clients.nodes() })
    const call = callAnswer({ ...world, nodes: clients.nodes() }, key, q)
    if (call) return call
    if (key === 'GET /record/check') return ok({ ok: true, lines: world.record.length, broken_at: null })
    if (key === 'GET /record') {
      const before = Number(q.get('before') || Infinity)
      const limit = Number(q.get('limit') || 50)
      const lines = world.record.filter((l) => l.n < before && (!clients.view || l.client_id === clients.view)
        && (!q.get('node') || l.node_id === q.get('node')) && (!q.get('client') || l.client_id === q.get('client'))
        && (!q.get('person') || l.person.toLowerCase().includes(q.get('person')!.toLowerCase())) && (!q.get('kind') || l.kind === q.get('kind')))
      return ok({ lines: lines.slice(0, limit), next: lines.length > limit ? lines[limit - 1]!.n : null })
    }

    if (key === 'POST /actions/preview') {
      const action = body.action as ActionRequest
      if (action.type !== 'run.stop') {
        const id = `action_${++previews}`
        actions.set(id, action)
        return acts.preview(action, id, !!options.passkey)
      }
      const run = world.runs[action.node_id]?.find((r) => r.id === action.run_id)
      if (!run) return fail(404, 'not_found', 'There is no such run.')
      const id = `action_${++previews}`
      actions.set(id, action)
      const preview: ActionPreview = {
        id, title: 'Stop this run',
        effects: ['The run ends within a few seconds.', 'What it already did stays done.', 'The user sees that the run was stopped.'],
        before: run.status === 'running' ? 'Running' : 'Waiting for approval', after: 'Stopped',
        warnings: previews > 1 ? ['The run is now waiting on another tool.'] : [],
        passkey: !!options.passkey, passkey_why: options.passkey ? 'You made 5 changes in the last 10 minutes, so each further one needs your passkey' : null, expires_at: new Date(Date.now() + 300_000).toISOString(),
      }
      return ok(preview)
    }
    const confirm = /^POST \/actions\/([^/]+)\/confirm$/.exec(key)
    if (confirm) {
      const action = actions.get(confirm[1]!)
      if (!action) return fail(404, 'not_found', 'There is no such action.')
      if (changed) { changed = false; return fail(409, 'changed', 'The node changed since the preview.') }
      if (again) { again = false; return fail(403, 'passkey_needed', 'You made 5 changes in the last 10 minutes, so each further one needs your passkey.') }
      if (options.confirm === 'expired') return fail(409, 'expired', 'This preview expired.')
      actions.delete(confirm[1]!)
      const state: ActionResult['state'] = options.confirm === 'unsure' ? 'unsure' : options.confirm === 'refused' ? 'refused' : 'done'
      const node = world.nodes.find((n) => n.id === action.node_id)!
      if (action.type !== 'run.stop') {
        if (state === 'done') acts.apply(action, world.person.name)
        return ok({ id: confirm[1]!, state, message: 'The node confirmed it.', result: null } satisfies ActionResult)
      }
      if (state === 'done') {
        const run = world.runs[action.node_id]!.find((r) => r.id === action.run_id)!
        Object.assign(run, { status: 'stopped', reason_code: 'stopped_by_person', waiting_for: null, approval: null, ended_at: new Date().toISOString() })
      }
      world.record.unshift({
        n: world.record[0]!.n + 1, at: new Date().toISOString(), person: world.person.name, kind: 'action.confirmed', node_id: node.id,
        node_label: `${node.client_name}, ${node.label}`, client_id: node.client_id, what: 'Stop a run', reason: body.reason, outcome: state === 'done' ? 'ok' : state,
      })
      const message = { done: 'The run was stopped.', refused: 'The run had already ended.', unsure: 'The node did not answer in time.' }[state]
      return ok({ id: confirm[1]!, state, message, result: null } satisfies ActionResult)
    }

    const match = /^\/nodes\/([^/]+)(?:\/(refresh|runs)(?:\/([^/]+))?)?$/.exec(path)
    const node = clients.nodes().find((n) => n.id === decodeURIComponent(match?.[1] ?? ''))
    if (!match || !node) return fail(404, 'not_found', 'There is no such thing.')
    const [, , part, runId] = match
    if (!part) return ok(node)
    if (part === 'refresh') {
      const now = new Date().toISOString()
      node.tried_at = now
      if (node.state !== 'unreachable' && node.state !== 'switched_off') node.seen_at = now
      return ok(node)
    }
    if (node.state === 'switched_off') return fail(409, 'switched_off', 'The client switched this node off.')
    if (node.state === 'unreachable') return fail(502, 'unreachable', 'The node did not answer.')
    const all = world.runs[node.id] ?? []
    if (runId) {
      const run = all.find((r) => r.id === runId)
      return run ? ok(run) : fail(404, 'not_found', 'There is no such run.')
    }
    const from = Number(q.get('cursor') || 0)
    const limit = Number(q.get('limit') || 25)
    const found = all.filter((r) => (['status', 'agent', 'reason_code', 'request_id'] as const).every((f) => !q.get(f) || r[f] === q.get(f))
      && (!q.get('org') || r.org_id === q.get('org')) && (!q.get('user') || r.user_id === q.get('user')) && (!q.get('until') || r.created_at < q.get('until')!) && (!q.get('since') || r.created_at >= q.get('since')!))
    return ok({ runs: found.slice(from, from + limit).map(short), next: found.length > from + limit ? String(from + limit) : null })
  }

  return { handle, acts, world, calls, bodies, clients, alerts }
}
