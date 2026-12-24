import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { NodeEvents, Status } from '../src/shared/node-protocol.ts'
import { verifyPass } from '../src/shared/pass.ts'
import { NODE_IDS } from '../src/standin/data.ts'
import { startStandin } from '../src/standin/server.ts'
import { newId, standin } from './standin.helpers.ts'

interface Got { token: string; path: string; body: string }
let got: Got[] = []
let answer = 200
let tries = 0

const control = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    tries++
    if (answer === 200) got.push({ token: req.headers.authorization!.slice(7), path: req.url!, body: Buffer.concat(chunks).toString() })
    res.writeHead(answer).end()
  })
})
let url = ''
beforeAll(async () => {
  await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(control.address() as { port: number }).port}`
})
afterAll(() => void control.close())

const events = () => got.flatMap((g) => NodeEvents.parse(JSON.parse(g.body)).events)
const types = () => events().map((e) => e.type)
const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

async function start(mark?: string) {
  got = []; answer = 200; tries = 0
  return standin({ events: { url, retryMs: [10, 10] }, textMark: mark })
}

test('events are signed by the node, and have no text', async () => {
  const s = await start('zebrafinch')
  const id = 'harbor-books-main'
  await s.helper(id, 'fail', { reason_code: 'model_error' })
  await s.post(id, 'pause', { action_id: newId(), agent: null })
  await vi.waitFor(() => expect(types()).toEqual(expect.arrayContaining(['run_failed', 'changed'])))
  for (const { token, path, body } of got) {
    const claims = verifyPass({ token, keys: s.server.eventKeys[id]!, iss: id, aud: 'multipaas-control', use: 'event', method: 'POST', path, body })
    expect(claims).not.toBeNull()
    expect(claims).not.toHaveProperty('sub')
    expect(claims).not.toHaveProperty('reason')
    expect(path).toBe('/intake/v1/node-events')
    expect(body).not.toContain('zebrafinch')
    expect(body).not.toContain('"person"')
  }
  expect(events().find((e) => e.type === 'changed')!.data).toMatchObject({ kind: 'pause', via: 'control', by: 'Test Person' })
  await s.server.close()
})

test('a run that ends is reported without anybody asking', async () => {
  const s = await start()
  // The test shop's refunds cost something, so its day limit is set where one more step reaches it
  const id = 'demo-shop-test'
  const today = ((await s.get(id, 'status')).body as { today: { usd: number } }).today.usd
  await s.post(id, 'limits/usd_per_day', { action_id: newId(), value: today + 0.000001, expected: 2 }, 'PUT')
  await settle()
  got = []
  // Its running run ends within half an hour, and nothing asks the node after this
  s.forward(1_800_000)
  await vi.waitFor(() => expect(types()).toContain('limit_reached'), { timeout: 2000 })
  await s.server.close()
})

test('a lower limit that today is near or over is reported once', async () => {
  const s = await start()
  const id = 'harbor-books-main'
  for (let i = 0; i < 3; i++) await s.helper(id, 'fail', { reason_code: 'tool_failed' })
  const status = (await s.get(id, 'status')).body as { today: { usd: number } }
  expect(status.today.usd).toBeGreaterThan(0)
  const set = (value: number, expected: number) => s.post(id, 'limits/usd_per_day', { action_id: newId(), value, expected }, 'PUT')
  await set(status.today.usd / 2, 2)
  await set(status.today.usd / 4, status.today.usd / 2)
  await settle()
  expect(types().filter((t) => t === 'limit_reached')).toHaveLength(1)
  await s.server.close()
})

test('switched off: one last connection_changed, then nothing', async () => {
  const s = await start()
  const id = 'demo-shop-test'
  await s.helper(id, 'connection', { mode: 'off' })
  await s.helper(id, 'connection', { mode: 'off' })
  await s.helper(id, 'fail', { reason_code: 'model_error' })
  expect(await s.helper(id, 'event', { type: 'started' })).toEqual({ sent: false })
  await settle()
  expect(events().map((e) => [e.type, e.data.mode])).toEqual([['connection_changed', 'off']])
  expect(await s.helper('lakeside-legal-main', 'event', { type: 'started' })).toEqual({ sent: false })
  await s.server.close()
})

test('a few tries, then dropped, and nothing waits for it', async () => {
  const s = await start()
  answer = 503
  expect(await s.helper('demo-shop-test', 'event', { type: 'started' })).toEqual({ sent: true })
  await vi.waitFor(() => expect(tries).toBe(3))
  await settle()
  answer = 200
  await s.helper('demo-shop-test', 'event', { type: 'run_waiting' })
  await vi.waitFor(() => expect(types()).toEqual(['run_waiting']))
  await s.server.close()
})

test('any type can be sent, and much at once is split', async () => {
  const s = await start()
  for (const type of NodeEvents.shape.events.element.shape.type.options) await s.helper('demo-shop-test', 'event', { type })
  for (let i = 0; i < 150; i++) await s.helper('demo-shop-test', 'event', { type: 'changed', data: { what: 'x'.repeat(500) } })
  await vi.waitFor(() => expect(events()).toHaveLength(159))
  for (const g of got) expect(Buffer.byteLength(g.body)).toBeLessThanOrEqual(64 * 1024)
  await s.server.close()
})

test('the keys last over restarts, and sending is off unless asked for', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'standin-'))
  const run = () => startStandin({ port: 0, keys: {}, eventKeyDir: dir, testHelpers: true })
  const first = await run()
  await first.close()
  const second = await run()
  expect(second.eventKeys).toEqual(first.eventKeys)
  expect(JSON.parse(readFileSync(join(dir, 'standin-event-keys.json'), 'utf8'))).toEqual(second.eventKeys)
  expect(Object.keys(second.eventKeys)).toEqual(NODE_IDS)
  const res = await fetch(`${second.url}/_test/demo-shop-test/event`, { method: 'POST', body: '{"type":"started"}' })
  expect(await res.json()).toEqual({ sent: false })
  await second.close()
  rmSync(dir, { recursive: true })
})

test('every node but the old one can send events', async () => {
  const s = await standin()
  for (const id of NODE_IDS.filter((id) => id !== 'lakeside-legal-main')) {
    expect(Status.parse((await s.get(id, 'status')).body).can.includes('events')).toBe(id !== 'old-mill-main')
  }
  await s.server.close()
})
