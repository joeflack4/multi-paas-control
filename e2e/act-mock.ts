// What the made-up Control says about agents, limits, text, and the actions on them. Made from the fixtures.
import type { ActionPreview, ActionRequest, Agents, Limits, NodeLine, RunText, View } from '../src/shared/api.ts'
import type { World } from './fixtures.ts'

/** Text that only the client's users and a look at text may see. Tests search the page for it. */
export const SECRET = 'MADE-UP-SECRET-4711'

const tool = (name: string, title: string, changes: boolean, file_mode: 'on' | 'ask' | 'off', mode = file_mode) => ({ name, title, changes, file_mode, mode })

export function actMock(world: World) {
  const agents = new Map<string, Agents['agents']>()
  const limits = new Map<string, Limits['limits']>()
  const views = new Map<string, View>()
  function viewOf(id: string): View {
    if (!views.has(id)) {
      const part = (partId: string, name: string, shown: boolean) => ({ id: partId, name, shown, file_shown: shown })
      views.set(id, {
        changed_at: null, by: null, via: null,
        parts: [part('cost_total', 'Cost in total and by day', false), part('cost_run', 'Cost of each run and confirmed result', false), part('tokens', 'Tokens', false), part('limit', 'The cost limit, and how much is used', false), part('models', 'Names of models', true)],
      })
    }
    return views.get(id)!
  }
  const node = (id: string) => world.nodes.find((n) => n.id === id)!
  const covering = (n: NodeLine, agent: string) => n.status!.pauses.filter((p) => p.agent === null || p.agent === agent)

  function agentsOf(id: string): Agents['agents'] {
    if (!agents.has(id)) {
      agents.set(id, [
        { name: 'support', version: '7', paused: false, tools: [tool('find_order', 'Find an order', false, 'on'), tool('change_address', 'Change the delivery address', true, 'on'), tool('refund_order', 'Refund an order', true, 'ask')] },
        { name: 'bookings', version: '2', paused: false, tools: [] },
      ])
    }
    return agents.get(id)!.map((a) => ({ ...a, paused: covering(node(id), a.name).length > 0 }))
  }
  function limitsOf(id: string): Limits['limits'] {
    if (!limits.has(id)) {
      const today = node(id).status!.today
      limits.set(id, [
        { name: 'usd_per_day', value: today.usd_limit, file_value: today.usd_limit, ceiling: 20, used: today.usd },
        { name: 'usd_per_run', value: 0.02, file_value: 0.05, ceiling: 0.1, used: null },
        { name: 'runs_per_minute', value: 30, file_value: 30, ceiling: 120, used: 2 },
      ])
    }
    return limits.get(id)!
  }

  const text = (id: string): RunText => ({
    id, message: `Where is my order? ${SECRET} message`, answer: `${SECRET} answer`, reason: null,
    approval: { arguments: { ref: `${SECRET} approval` }, evidence: [{ check: 'belongs_to_user', ok: true, detail: `${SECRET} detail` }] },
    steps: [{ n: 2, text: `${SECRET} model`, arguments: null, result: null }, { n: 3, text: null, arguments: { ref: `${SECRET} arguments` }, result: { note: `<b>${SECRET} result</b>` } }],
  })

  const refusal = (status: number, code: string, error: string) => ({ status, body: { error, code } })
  const needs: Record<ActionRequest['type'], string> = { 'run.stop': 'stop', 'run.decide': 'decide', 'run.retry': 'retry', 'agent.pause': 'pause', 'agent.resume': 'pause', 'tool.set': 'tools', 'limit.set': 'set_limits', 'view.set': 'view' }

  /** The title and the words of a preview, or why the server would say no. */
  function preview(action: ActionRequest, id: string, passkey: boolean): { status: number; body: unknown } {
    const n = node(action.node_id)
    if (!n.status!.can.includes(needs[action.type])) return refusal(404, 'unsupported', 'This node’s version can’t do this')
    if (action.type === 'run.decide' && n.status!.connection.decisions !== true) return refusal(409, 'decisions_off', 'The client doesn’t allow Control to approve or refuse for them')
    if (action.type === 'agent.resume' && !n.status!.pauses.some((p) => p.via === 'control')) return refusal(403, 'not_allowed', 'The client paused this, so only the client can resume it')
    const title = {
      'run.stop': 'Stop this run', 'run.decide': 'approve' in action && action.approve ? 'Approve this step' : 'Refuse this step', 'run.retry': 'Try this run again',
      'agent.pause': `Pause ${'agent' in action ? action.agent ?? 'all agents' : ''}`, 'agent.resume': `Resume ${'agent' in action ? action.agent ?? 'all agents' : ''}`,
      'tool.set': 'Change the tool', 'limit.set': 'Change the limit', 'view.set': 'Change what the client sees',
    }[action.type]!
    const body: ActionPreview = {
      id, title, effects: [`What happens: ${title}`], before: 'Now', after: 'Later', warnings: [],
      passkey, passkey_why: passkey ? 'This is a risky action, so it needs your passkey' : null, expires_at: new Date(Date.now() + 300_000).toISOString(),
    }
    return { status: 200, body }
  }

  /** What a confirmed action changes. */
  function apply(action: ActionRequest, by: string) {
    const n = node(action.node_id)
    if (action.type === 'agent.pause') n.status!.pauses.push({ agent: action.agent, since: new Date().toISOString(), by, via: 'control', reason: 'Made up' })
    if (action.type === 'agent.resume') n.status!.pauses = n.status!.pauses.filter((p) => !(p.via === 'control' && (action.agent === null || p.agent === action.agent)))
    if (action.type === 'tool.set') {
      agentsOf(action.node_id)
      const found = agents.get(action.node_id)!.find((a) => a.name === action.agent)!.tools.find((t) => t.name === action.tool)!
      found.mode = action.mode ?? found.file_mode
    }
    if (action.type === 'limit.set') {
      const found = limitsOf(action.node_id).find((l) => l.name === action.limit)!
      found.value = action.value ?? found.file_value
    }
    if (action.type === 'view.set') {
      const view = viewOf(action.node_id)
      for (const p of view.parts) if (p.id in action.parts) p.shown = action.parts[p.id] ?? p.file_shown
      Object.assign(view, { changed_at: new Date().toISOString(), by, via: 'control' })
    }
    if (action.type === 'run.decide' || action.type === 'run.retry' || action.type === 'run.stop') {
      const run = world.runs[action.node_id]!.find((r) => r.id === action.run_id)!
      if (action.type === 'run.decide') Object.assign(run, { status: 'running', approval: null, waiting_for: null })
      if (action.type === 'run.retry') run.retry = { ok: false, why: 'It was tried again already.' }
    }
  }

  function handle(key: string): { status: number; body: unknown } | null {
    const sees = /^GET \/nodes\/([^/]+)\/view$/.exec(key)
    if (sees) return { status: 200, body: viewOf(sees[1]!) }
    const read = /^GET \/nodes\/([^/]+)\/(agents|limits)$/.exec(key)
    if (read) return { status: 200, body: read[2] === 'agents' ? { agents: agentsOf(read[1]!) } : { limits: limitsOf(read[1]!) } }
    const look = /^POST \/nodes\/([^/]+)\/runs\/([^/]+)\/text$/.exec(key)
    if (!look) return null
    return node(look[1]!).status!.connection.text ? { status: 200, body: text(look[2]!) } : refusal(409, 'text_off', 'The client doesn’t allow Control to see text')
  }

  return { handle, preview, apply, viewOf }
}
