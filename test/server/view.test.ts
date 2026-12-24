/** What a client sees in their own dashboard: read it, and change it in two steps. */
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { fakeNode, passkeyUsed, record, refuse, server, status } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let node: Awaited<ReturnType<typeof fakeNode>>
let owner: Awaited<ReturnType<typeof s.signedIn>>, helper: typeof owner
const part = (id: string, name: string, shown: boolean, file_shown = shown) => ({ id, name, shown, file_shown })
const view = () => ({ parts: [part('cost_total', 'Cost in total and by day', false), part('models', 'Names of models', true), part('tokens', 'Tokens', true, false)], changed_at: null, by: null, via: null })
const sees = (status_: Record<string, unknown> = {}) => status({ can: ['view'], ...status_ })
const set = (parts: Record<string, boolean | null>) => ({ type: 'view.set', node_id: 'shop-main', parts })
const preview = (who: typeof owner, parts: Record<string, boolean | null>) => who.post('/api/actions/preview', { action: set(parts) })
const confirm = async (id: string, passkey = true) => {
  if (passkey) await passkeyUsed(s.owner, owner.hash, { action: id })
  return owner.post(`/api/actions/${id}/confirm`, { reason: 'Asked for on a call' })
}

beforeAll(async () => {
  s = await server()
  node = await fakeNode(s.owner, s.config.encryptionKey)
  owner = await s.signedIn('owner')
  helper = await s.signedIn('helper')
})
beforeEach(() => {
  for (const key of Object.keys(node.answers)) delete node.answers[key]
  Object.assign(node.answers, { 'GET /status': sees(), 'GET /view': view() })
  node.seen.length = 0
})

test('read, preview, the passkey, only what changes is sent, and it is in the record', async () => {
  expect((await helper.get('/api/nodes/shop-main/view')).body.parts).toHaveLength(3)
  const { body } = await preview(owner, { cost_total: true, models: true, tokens: null })
  expect(body).toMatchObject({ title: 'Change what the client sees', passkey: true })
  expect(body.effects).toEqual(['“Cost in total and by day”: hidden → shown to the client', 'Tokens: shown → hidden to the client, as the file says'])
  expect(await confirm(body.id, false)).toMatchObject({ status: 403, body: { code: 'passkey_needed' } })
  expect(node.changes()).toHaveLength(0)
  expect((await confirm(body.id)).body.state).toBe('done')
  expect(node.changes()).toMatchObject([{ method: 'PUT', path: '/control/v1/view', body: { action_id: body.id, parts: { cost_total: true, tokens: null }, expected: { cost_total: false, tokens: true } } }])
  expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'action.finished', outcome: 'ok', what: 'Change what the client sees. Shown: “Cost in total and by day”. Hidden: Tokens', reason: 'Asked for on a call' })
})

test('the view moved in between: look again', async () => {
  const { body } = await preview(owner, { cost_total: true })
  node.answers['PUT /view'] = refuse(409, 'changed')
  expect(await confirm(body.id)).toMatchObject({ status: 409, body: { code: 'changed' } })
})

test('refused: not the owner, an unknown part, nothing to change, read only, and an old node', async () => {
  const code = async (parts: Record<string, boolean | null>, who = owner) => (await preview(who, parts)).body.code
  expect(await code({ cost_total: true }, helper)).toBe('not_allowed')
  expect(await code({ cost_total: true, nothing: true })).toBe('invalid')
  expect(await code({ constructor: true })).toBe('invalid')
  expect(await code({ models: true })).toBe('changed')
  expect(await code({})).toBe('changed')
  node.answers['GET /status'] = sees({ connection: { mode: 'read', text: false, since: null, by: null } })
  expect(await code({ cost_total: true })).toBe('changes_off')
  node.answers['GET /status'] = status({ can: ['runs'] })
  expect(await code({ cost_total: true })).toBe('unsupported')
  node.answers['GET /status'] = refuse(403, 'switched_off')
  expect(await code({ cost_total: true })).toBe('switched_off')
  expect(node.changes()).toHaveLength(0)
})

test('in the call view it works for that client, and for no other', async () => {
  await s.owner.query(`INSERT INTO clients (id, name) VALUES ('other', 'Other Shop')`)
  expect((await owner.post('/api/clients/other/call-view')).status).toBe(200)
  expect((await owner.get('/api/nodes/shop-main/view')).status).toBe(404)
  expect((await preview(owner, { cost_total: true })).status).toBe(404)
  await owner.post('/api/call-view/leave')
  expect((await owner.post('/api/clients/shop/call-view')).status).toBe(200)
  expect((await owner.get('/api/nodes/shop-main/view')).status).toBe(200)
  const { body } = await preview(owner, { cost_total: true })
  expect((await confirm(body.id)).body.state).toBe('done')
})
