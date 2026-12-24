// All of it is made up. Used by the tests, and by the dev server with MOCK=1.
import { createHash } from 'node:crypto'
import type { NodeLine, Person, RecordLine, Run, RunLine, Status } from '../src/shared/api.ts'

export const owner: Person = { id: 'person_1', name: 'Sam Rivers', role: 'owner', may_read_text: true, may_decide: true }

export interface World {
  person: Person | null
  setup: boolean
  demo: boolean
  nodes: NodeLine[]
  runs: Record<string, Run[]>
  record: RecordLine[]
}

const hex = (seed: string) => createHash('sha256').update(seed).digest('hex').slice(0, 32)

export const ALL = ['agents', 'limits', 'runs', 'metrics', 'changes', 'check', 'text', 'stop', 'decide', 'retry', 'pause', 'tools', 'set_limits', 'events', 'view']

export function makeWorld(now = Date.now()): World {
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

  const status = (node: string, extra: Partial<Omit<Status, 'counts'>> & { counts?: Partial<Status['counts']> } = {}): Status => ({
    protocol: 1, node, version: '1.8.2', commit: 'a1b2c3d', started_at: at(2900), deployed_at: at(2900), now: at(0),
    services: [{ name: 'assistant', kind: 'agents', health: 'healthy', detail: null }, { name: 'database', kind: 'postgres', health: 'healthy', detail: null }],
    connection: { mode: 'full', text: false, since: null, by: null },
    can: ALL, pauses: [], today: { usd: 0.84, usd_limit: 5 }, model: 'open-model-70b',
    ...extra,
    counts: { running: 0, waiting: 0, runs_24h: 40, failed_24h: 0, oldest_waiting_at: null, ...extra.counts },
  })

  const node = (id: string, client: string, extra: Partial<NodeLine>): NodeLine => ({
    id, client_id: id.replace(/-[a-z]+$/, ''), client_name: client, label: id.endsWith('-test') ? 'Test' : 'Main',
    environment: id.endsWith('-test') ? 'test' : 'production', host: 'Cloud Run', region: 'us-central1', database: 'Postgres', time_zone: null,
    state: 'healthy', why: null, status: status(id), seen_at: at(3), tried_at: at(3), switched_off_since: null, ...extra,
  })

  const nodes: NodeLine[] = [
    node('harbor-books-main', 'Harbor Books', {
      status: status('harbor-books-main', { counts: { running: 1, waiting: 2, runs_24h: 112, failed_24h: 1, oldest_waiting_at: at(34) } }),
    }),
    node('pine-dental-main', 'Pine Dental', {
      state: 'unhealthy', why: '9 of 14 runs failed: model unreachable', seen_at: at(12), tried_at: at(12),
      status: status('pine-dental-main', {
        version: '1.9.0', deployed_at: at(125),
        services: [{ name: 'assistant', kind: 'agents', health: 'unhealthy', detail: 'The model provider does not answer' }, { name: 'database', kind: 'postgres', health: 'healthy', detail: null }],
        counts: { running: 1, waiting: 1, runs_24h: 14, failed_24h: 9, oldest_waiting_at: at(180) },
      }),
    }),
    node('lakeside-legal-main', 'Lakeside Legal', { state: 'switched_off', why: 'The client switched it off', switched_off_since: at(2980), status: null, seen_at: at(2990), tried_at: at(20) }),
    node('northwind-repairs-main', 'Northwind Repairs', {
      state: 'attention', why: 'Cost today is near its limit',
      status: status('northwind-repairs-main', { connection: { mode: 'read', text: false, since: at(9000), by: 'a person at the client' }, today: { usd: 4.62, usd_limit: 5 }, counts: { running: 1, runs_24h: 71, failed_24h: 2 } }),
    }),
    node('tidy-homes-main', 'Tidy Homes', {
      state: 'attention', why: 'All agents are paused', seen_at: at(300), tried_at: at(300),
      status: status('tidy-homes-main', { pauses: [{ agent: null, since: at(410), by: 'Jo Park', via: 'client', reason: 'Closed for the holidays' }], counts: { runs_24h: 6 } }),
    }),
    node('old-mill-main', 'Old Mill', {
      state: 'unreachable', why: 'No answer to the last try', host: 'A server of their own', region: null, seen_at: at(1500), tried_at: at(0.5),
      status: status('old-mill-main', { version: '1.4.0', can: ['agents', 'runs', 'changes', 'stop', 'decide', 'pause', 'tools', 'events'], counts: { runs_24h: 9, failed_24h: 1 } }),
    }),
    node('demo-shop-test', 'Demo Shop', { why: null, status: status('demo-shop-test', { today: { usd: 0.02, usd_limit: 1 }, counts: { runs_24h: 5, failed_24h: 0 } }) }),
  ]

  const run = (key: string, minutes: number, extra: Partial<Run> = {}): Run => {
    const ended = extra.status === 'running' || extra.status === 'waiting_for_approval' ? null : at(minutes - 0.2)
    return {
      id: hex(key), org_id: 'org_12', user_id: 'user_204', agent: 'support', agent_version: '7', model: 'open-model-70b',
      status: 'done', stopping: false, reason_code: null, outcome: 'answered', confirmed: true, waiting_for: null,
      model_calls: 2, tokens_in: 3120, tokens_out: 410, cost_usd: 0.0019, created_at: at(minutes), updated_at: ended ?? at(minutes), ended_at: ended,
      request_id: `req_${hex(key).slice(0, 10)}`, message_chars: 212, answer_chars: 384, tools: {}, approval: null,
      retry: { ok: false, why: 'Only a failed or stopped run can be retried.' },
      steps: [
        { n: 1, at: at(minutes), kind: 'scope', tool: null, rule: 'Only orders of this company', refused: false, approved: null, by: null, via: null, outcome: 'allowed', tokens_in: null, tokens_out: null, cost_usd: null, ms: 4, arguments_chars: null, result_chars: null, text_chars: null, error: null },
        { n: 2, at: at(minutes), kind: 'model', tool: null, rule: null, refused: null, approved: null, by: null, via: null, outcome: 'asked_for_tool', tokens_in: 1480, tokens_out: 96, cost_usd: 0.0008, ms: 1420, arguments_chars: null, result_chars: null, text_chars: null, error: null },
        { n: 3, at: at(minutes), kind: 'tool', tool: 'find_order', rule: 'Allowed: reads only', refused: false, approved: null, by: null, via: null, outcome: 'found', tokens_in: null, tokens_out: null, cost_usd: null, ms: 88, arguments_chars: 41, result_chars: 612, text_chars: null, error: false },
      ],
      ...extra,
    }
  }

  const waiting = run('harbor-wait', 34, {
    status: 'waiting_for_approval', outcome: null, confirmed: null, waiting_for: 'refund_order', answer_chars: null,
    tools: { refund_order: 'ask' },
    approval: { id: 'appr_1', tool: 'refund_order', title: 'Refund an order', arguments_chars: 96, evidence: [{ ok: true }, { ok: true }] },
  })
  waiting.steps = [...waiting.steps, {
    n: 4, at: at(34), kind: 'approval', tool: 'refund_order', rule: 'Changes need a person', refused: false, approved: null, by: null, via: null, outcome: 'waiting',
    tokens_in: null, tokens_out: null, cost_usd: null, ms: null, arguments_chars: 96, result_chars: null, text_chars: null, error: null,
  }]

  const refused = run('harbor-refused', 95, { org_id: 'org_7', status: 'failed', reason_code: 'tool_failed', outcome: null, confirmed: false, answer_chars: null })
  refused.steps = [...refused.steps,
    { ...refused.steps[2]!, n: 4, kind: 'approval', tool: 'refund_order', rule: 'Changes need a person', approved: true, by: 'Alex Moreno', via: 'client', outcome: 'approved', result_chars: null },
    { ...refused.steps[2]!, n: 5, tool: 'refund_order', rule: 'Refunds only up to the order total', refused: true, by: 'rule', via: 'node', outcome: 'refused', result_chars: null, error: true },
  ]

  const failed = (node: string, i: number) => run(`${node}-failed-${i}`, 8 + i * 9, {
    status: 'failed', reason_code: 'model_unreachable', outcome: null, confirmed: false, answer_chars: null, cost_usd: 0, tokens_in: 0, tokens_out: 0,
    agent: i % 3 ? 'support' : 'bookings', org_id: `org_${3 + (i % 4)}`,
  })

  const done = (node: string, count: number) => Array.from({ length: count }, (_, i) => run(`${node}-done-${i}`, 130 + i * 47, { org_id: `org_${3 + (i % 9)}` }))

  const runs: Record<string, Run[]> = {
    'harbor-books-main': [
      run('harbor-running', 1, { status: 'running', outcome: null, confirmed: null, answer_chars: null }),
      waiting,
      run('harbor-wait-2', 52, { status: 'waiting_for_approval', outcome: null, confirmed: null, waiting_for: 'change_address', answer_chars: null }),
      refused,
      ...done('harbor', 40),
    ],
    'pine-dental-main': [
      run('pine-wait', 180, { status: 'waiting_for_approval', outcome: null, confirmed: null, waiting_for: 'move_appointment', answer_chars: null, agent: 'bookings' }),
      run('pine-running', 2, { status: 'running', outcome: null, confirmed: null, answer_chars: null, agent: 'bookings' }),
      ...Array.from({ length: 9 }, (_, i) => failed('pine', i)),
      ...done('pine', 8),
    ],
    'northwind-repairs-main': [run('northwind-running', 3, { status: 'running', outcome: null, confirmed: null, answer_chars: null }), ...done('northwind', 6)],
    'tidy-homes-main': done('tidy', 4),
    'old-mill-main': done('mill', 4),
    'demo-shop-test': done('demo', 3),
  }
  for (const list of Object.values(runs)) list.sort((a, b) => b.created_at.localeCompare(a.created_at))

  const line = (n: number, minutes: number, kind: string, what: string, extra: Partial<RecordLine> = {}): RecordLine => ({
    n, at: at(minutes), person: 'Sam Rivers', kind, node_id: null, node_label: null, client_id: null, what, reason: null, outcome: 'ok', ...extra,
  })
  const on = (id: string) => {
    const found = nodes.find((n) => n.id === id)!
    return { node_id: id, node_label: `${found.client_name}, ${found.label}`, client_id: found.client_id }
  }
  const record: RecordLine[] = [
    line(6, 40, 'action.confirmed', 'Stop a run', { ...on('pine-dental-main'), reason: 'It was stuck while the model was down', outcome: 'unsure' }),
    line(5, 41, 'action.confirmed', 'Stop a run', { ...on('pine-dental-main'), reason: 'It was stuck while the model was down', outcome: 'started' }),
    line(4, 200, 'action.confirmed', 'Pause all agents', { ...on('northwind-repairs-main'), reason: 'Asked for on a call', outcome: 'refused' }),
    line(3, 300, 'text.read', 'Looked at the text of a run', { ...on('demo-shop-test'), reason: 'Testing the answer to a question' }),
    line(2, 301, 'auth.login', 'Signed in'),
    line(1, 1440, 'auth.register', 'Made the first passkey'),
  ]

  return { person: { ...owner }, setup: false, demo: true, nodes, runs, record }
}
