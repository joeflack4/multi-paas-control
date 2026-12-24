/** The server against the made-up nodes, with the made-up data for development. */
import { afterAll, beforeAll, expect, test } from 'vitest'
import { seed } from '../../src/server/seed.ts'
import { startStandin } from '../../src/standin/server.ts'
import { passkeyUsed, record, server } from './helpers.ts'

const MARK = 'text-mark-7'
let s: Awaited<ReturnType<typeof server>>
let standin: Awaited<ReturnType<typeof startStandin>>
let owner: Awaited<ReturnType<typeof s.signedIn>>
let keys = {}
beforeAll(async () => {
  s = await server()
  standin = await startStandin({ port: 0, keys: () => keys, wakeMs: 300, textMark: MARK })
  keys = await seed(s.owner, s.config.encryptionKey, standin.url)
  owner = await s.signedIn('owner', { may_read_text: true, may_decide: true })
})
afterAll(() => standin.close())

const act = async (action: object) => {
  const shown = await owner.post('/api/actions/preview', { action })
  if (shown.status !== 200) return shown.body.code
  if (shown.body.passkey) await passkeyUsed(s.owner, owner.hash, { action: shown.body.id })
  const { body } = await owner.post(`/api/actions/${shown.body.id}/confirm`, { reason: 'The client asked' })
  return body.state ?? body.code
}

test('seed again: the same nodes and keys', async () => {
  expect(await seed(s.owner, s.config.encryptionKey, standin.url)).toEqual(keys)
  expect((await owner.get('/api/nodes')).body.nodes).toHaveLength(7)
})

test('every node is as it was made up', async () => {
  const states: Record<string, string> = {}
  for (const id of Object.keys(keys)) states[id] = (await owner.post(`/api/nodes/${id}/refresh`)).body.state
  expect(states).toMatchObject({ 'pine-dental-main': 'unhealthy', 'lakeside-legal-main': 'switched_off' })
  expect(Object.values(states)).not.toContain('unreachable')
  expect(Object.values(states)).not.toContain('unknown')
})

test('every read works or is refused clearly, and holds no text', async () => {
  for (const id of Object.keys(keys)) {
    const runs = await owner.get(`/api/nodes/${id}/runs`)
    const paths = ['agents', 'limits', 'metrics?range=24h', 'metrics?range=7d', 'metrics?range=30d', 'changes', 'check', ...(runs.body.runs ?? []).slice(0, 20).map((r: any) => `runs/${r.id}`)]
    for (const path of paths) {
      const { status, body } = await owner.get(`/api/nodes/${id}/${path}`)
      expect(id === 'lakeside-legal-main' ? ['switched_off'] : [undefined, 'unsupported'], `${id} ${path} ${status}`).toContain(body.code)
      expect(JSON.stringify(body)).not.toContain(MARK)
    }
  }
})

test('changes, from the preview to the record', async () => {
  const node_id = 'harbor-books-main'
  const { agents } = (await owner.get(`/api/nodes/${node_id}/agents`)).body
  const agent = agents.find((a: any) => !a.paused).name
  expect(await act({ type: 'agent.pause', node_id, agent })).toBe('done')
  expect(await act({ type: 'agent.pause', node_id, agent })).toBe('changed')
  expect(await act({ type: 'agent.resume', node_id, agent })).toBe('done')
  const tool = agents.find((a: any) => a.name === agent).tools.find((t: any) => t.mode !== 'off').name
  expect(await act({ type: 'tool.set', node_id, agent, tool, mode: 'off' })).toBe('done')
  expect(await act({ type: 'tool.set', node_id, agent, tool, mode: null })).toBe('done')
  const { limits } = (await owner.get(`/api/nodes/${node_id}/limits`)).body
  const { value } = limits.find((l: any) => l.name === 'usd_per_day')
  expect(await act({ type: 'limit.set', node_id, limit: 'usd_per_day', value: value / 2 })).toBe('done')

  const stop = (node: string) => ({ type: 'agent.pause', node_id: node, agent: null })
  expect(await act(stop('lakeside-legal-main'))).toBe('switched_off')
  expect(await act(stop('northwind-repairs-main'))).toBe('changes_off')
  expect(await act({ type: 'agent.resume', node_id: 'tidy-homes-main', agent: null })).toBe('not_allowed')

  const { changes } = (await owner.get(`/api/nodes/${node_id}/changes`)).body
  expect(changes[0]).toMatchObject({ kind: 'limit', via: 'control', by: 'Test owner', reason: 'The client asked' })
  expect((await record(s.owner)).filter((l) => l.kind === 'action.finished').map((l) => l.outcome)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok'])
})

test('text: only where the client allows it, and it stays nowhere', async () => {
  const text = async (id: string) => {
    const { runs } = (await owner.get(`/api/nodes/${id}/runs`)).body
    await passkeyUsed(s.owner, owner.hash, { text: { node_id: id, run_id: runs[0].id } })
    return owner.post(`/api/nodes/${id}/runs/${runs[0].id}/text`, { reason: 'The client asked' })
  }
  expect(JSON.stringify((await text('demo-shop-test')).body)).toContain(MARK)
  expect((await text('harbor-books-main')).body.code).toBe('text_off')
  const { rows } = await s.owner.query(`SELECT string_agg(t::text, ' ') AS all FROM (SELECT to_jsonb(r) t FROM record r UNION ALL SELECT to_jsonb(n) FROM node_snapshots n UNION ALL SELECT to_jsonb(a) FROM actions a) x`)
  expect(rows[0].all).not.toContain(MARK)
})
