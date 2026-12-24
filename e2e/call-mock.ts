// What the made-up Control says for the overview, "Find the fault", the summary and the charts. Made from the fixtures.
import type { Faults, Metrics, Overview, Summary } from '../src/shared/api.ts'
import type { World } from './fixtures.ts'

const HOUR = 3600_000

function overview(world: World, id: string): Overview {
  const node = world.nodes.find((n) => n.id === id)!
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const off = node.state === 'switched_off' ? 'switched_off' as const : node.state === 'unreachable' || !node.status ? 'unreachable' as const : null
  const lines = world.record.filter((l) => l.node_id === id).map((l) => ({
    at: l.at, from: 'control' as const, by: l.person, via: 'control' as const, what: l.what, before: null, after: null, reason: l.reason, outcome: l.outcome,
  }))
  if (off) {
    const no = { ok: false as const, why: off }
    return { failures: no, waiting: no, limits: no, unusual: no, timeline: { lines, node: no } }
  }
  const runs = world.runs[id] ?? []
  const failed = runs.filter((r) => r.status === 'failed')
  const codes = [...new Set(failed.map((r) => r.reason_code ?? 'other'))]
  const usd = node.status!.today // Asked, or `off` above
  return {
    failures: {
      ok: true,
      value: {
        total: failed.length, more: false,
        groups: codes.map((code) => {
          const of = failed.filter((r) => (r.reason_code ?? 'other') === code)
          return { reason_code: code, count: of.length, began_at: of.at(-1)!.created_at, latest_at: of[0]!.created_at, latest_run: of[0]!.id }
        }),
      },
    },
    waiting: { ok: true, value: runs.filter((r) => r.status === 'waiting_for_approval').map((r) => ({ id: r.id, agent: r.agent, tool: r.waiting_for, since: r.updated_at })) },
    limits: { ok: true, value: [{ name: 'usd_per_day', value: usd.usd_limit, used: usd.usd, file_value: usd.usd_limit, ceiling: 20 }, { name: 'usd_per_run', value: 0.02, used: null, file_value: 0.02, ceiling: 0.1 }] },
    unusual: { ok: true, value: id === 'northwind-repairs-main' ? [{ metric: 'refusals', before: 0.02, after: 0.31, since: { at: at(1560), kind: 'tool' } }] : [] },
    timeline: {
      node: { ok: true, value: null },
      lines: [
        ...(id === 'pine-dental-main' ? [{ at: at(125), from: 'node' as const, by: 'user_201', via: 'client' as const, what: 'Updated the node', before: '1.8.2', after: '1.9.0', reason: null, outcome: null }] : []),
        ...lines,
      ],
    },
  }
}

const faults = (id: string): Faults => ({
  checked_at: new Date().toISOString(),
  not_checked: [],
  findings: id === 'pine-dental-main' ? [
    { id: 'check.model_provider', severity: 'critical', title: 'The model provider does not answer', means: 'The node tested itself: No answer within 20 seconds.', next: 'Check the model provider’s status page', at: null, to: null },
    { id: 'after.model_unreachable', severity: 'critical', title: 'Failures began right after an update', means: '9 runs failed in 24 hours.', next: 'Ask what the change was for', at: new Date(Date.now() - 2 * HOUR).toISOString(), to: 'runs?status=failed&reason_code=model_unreachable&time=24h' },
  ] : [],
})

export function metrics(range: string): Metrics {
  const [count, size] = range === '24h' ? [24, HOUR] : [range === '7d' ? 7 : 30, 24 * HOUR]
  const start = Date.now() - count * size
  return {
    bucket: range === '24h' ? 'hour' : 'day',
    points: Array.from({ length: count }, (_, i) => {
      const bad = i > count - 4
      return {
        at: new Date(start + i * size).toISOString(), done: 6 + (i % 4), refused: bad ? 3 : i % 9 === 0 ? 1 : 0, failed: bad ? 4 : i % 7 === 0 ? 1 : 0, stopped: i % 11 === 0 ? 1 : 0,
        cost_usd: 0.01 + (i % 5) * 0.002, tokens_in: 9000, tokens_out: 900, seconds_p50: i === 3 ? null : bad ? 9 : 3, seconds_p95: i === 3 ? null : bad ? 24 : 7, tool_calls: 8, tool_failures: bad ? 2 : 0,
      }
    }),
  }
}

/** Null if the address isn't one of these. */
export function callAnswer(world: World, key: string, query: URLSearchParams): { status: number; body: unknown } | null {
  const match = /^(GET|POST) \/nodes\/([^/]+)\/(overview|faults|summary|metrics)$/.exec(key)
  const node = match && world.nodes.find((n) => n.id === match[2])
  if (!match || !node) return null
  const id = node.id
  if (match[3] === 'overview') return { status: 200, body: overview(world, id) }
  if (match[3] === 'faults') return { status: 200, body: faults(id) }
  if (match[3] === 'metrics') return { status: 200, body: metrics(query.get('range') ?? '24h') }
  if (world.person?.role === 'viewer') return { status: 403, body: { error: 'You may not do this.', code: 'not_allowed' } }
  return { status: 200, body: { made_at: new Date().toISOString(), text: `What happened\n9 requests failed out of 14 for ${node.client_name}.\n\nWhat was done\nNothing has been changed in the last 24 hours.` } satisfies Summary }
}
