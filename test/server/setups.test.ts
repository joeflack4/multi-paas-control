import { generateKeyPairSync } from 'node:crypto'
import { beforeAll, describe, expect, test } from 'vitest'
import { signingKey } from '../../src/server/keys.ts'
import { addSiteKey, setNodeAddress } from '../../src/server/local-actions.ts'
import { STEPS } from '../../src/server/setup-steps.ts'
import { publicText } from '../../src/shared/pass.ts'
import { madeUpCustomer, newSiteKey, sitePublicKey, siteSender } from '../../src/standin/site.ts'
import { fakeNode, passkeyUsed, record, server, status } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let owner: Awaited<ReturnType<typeof s.signedIn>>, helper: typeof owner, viewer: typeof owner
let site: ReturnType<typeof siteSender>
beforeAll(async () => {
  s = await server()
  owner = await s.signedIn('owner', { name: 'Sam Rivers' })
  helper = await s.signedIn('helper')
  viewer = await s.signedIn('viewer')
  const key = newSiteKey()
  const { kid, public_key } = sitePublicKey(key)
  await s.owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', [kid, public_key])
  site = siteSender(s.url, key)
})

const customer = () => madeUpCustomer({ company: 'Tidy Homes; DROP TABLE clients', name: '<b>Robin</b>', email: 'robin@tidyhomes.example' })
const publicKey = () => publicText(generateKeyPairSync('ed25519').privateKey)
const act = async (who: typeof owner, action: unknown, reason = 'Setting up the client') => {
  const { status, body } = await who.post('/api/actions/preview', { action })
  if (status !== 200) return { status, body }
  await passkeyUsed(s.owner, who.hash, { action: body.id })
  return who.post(`/api/actions/${body.id}/confirm`, { reason })
}
async function arrived() {
  const request = customer().newNode()
  await site.request(request)
  return { request, path: `/api/requests/${request.request_id}` }
}
let made = 0
async function started(agreed = { connection: 'full', database: 'neon' }) {
  const { request, path } = await arrived()
  const client_id = `tidy-${++made}`
  await owner.post(`${path}/client`, { client_id, name: 'Tidy Homes' })
  const { body } = await owner.post('/api/setups', { client_id, request_id: request.request_id, ...agreed })
  return { client_id, request, id: body.id as string, path: `/api/setups/${body.id}`, body }
}

describe('requests', () => {
  test('shown as they came. The customer reads only the state and the message, and Joe\'s answer is on record without the words', async () => {
    const { request, path } = await arrived()
    const { body } = await viewer.get(path)
    expect(body).toMatchObject({ contents: request, state: 'received', client: null, payment: { mode: 'standin' }, setup_id: null })
expect(body).toMatchObject({ deleted_at: null, delete_after: expect.stringMatching(/Z$/) })
    expect((await viewer.get('/api/requests')).body.requests[0]).toMatchObject({ request_id: request.request_id, sensitive_data: 'personal' })

    const say = (more = {}) => ({ state: 'needs_customer', message: 'Which app will use it?\nThank you.', node_url: null, ...more })
    expect((await owner.post(`${path}/answer`, say())).status).toBe(200)
    expect((await site.state(request.request_id)).body).toMatchObject({ state: 'needs_customer', message: 'Which app will use it?\nThank you.', node_url: null })
    expect((await owner.post(`${path}/answer`, say({ state: 'ready', node_url: 'https://tidy.example' }))).status).toBe(200)
    expect((await site.state(request.request_id)).body.node_url).toBe('https://tidy.example')
    const line = (await record(s.owner)).at(-1)
    expect(line).toMatchObject({ kind: 'request.answer', person: 'Sam Rivers' })
    expect(JSON.stringify(line)).not.toMatch(/Which app|Tidy|Robin/)

    for (const bad of [say({ node_url: 'https://x.example' }), say({ state: 'ready', node_url: 'http://x.example' }), say({ state: 'ready', node_url: 'javascript:alert(1)' }),
      say({ state: 'ready', node_url: 'https://a:b@x.example' }), say({ message: '' }), say({ message: 'x'.repeat(501) }), say({ message: 'a\u0007b' }), say({ state: 'gone' })]) {
      expect((await owner.post(`${path}/answer`, bad)).status, JSON.stringify(bad)).toBe(422)
    }
    for (const who of [viewer, helper]) expect((await who.post(`${path}/answer`, say())).status).toBe(403)
    expect((await s.stranger().get(path)).status).toBe(401)
  })

  test('becomes a client with an id that a person chose. Later requests and payments follow', async () => {
    const c = customer()
    const first = c.newCustomer()
    await site.request(first)
    const path = `/api/requests/${first.request_id}/client`
    expect((await helper.post(path, { client_id: 'tidy', name: 'Tidy Homes' })).status).toBe(403)
    expect((await owner.post(path, { client_id: 'Tidy Homes; DROP', name: 'Tidy' })).status).toBe(422)
    expect((await owner.post(path, { client_id: 'tidy', name: null })).status).toBe(404)
    expect((await owner.post(path, { client_id: 'tidy', name: 'Tidy Homes' })).body).toMatchObject({ client: { id: 'tidy', name: 'Tidy Homes' }, delete_after: null })
    expect(await owner.post(path, { client_id: 'tidy', name: 'Again' })).toMatchObject({ status: 422, body: { fields: ['client_id'] } })
    const later = c.newNode()
    await site.request(later)
    await site.payment(c.payment('failed'))
    expect((await viewer.get(`/api/requests/${later.request_id}`)).body).toMatchObject({ client: { id: 'tidy' }, payment: { status: 'failed' } })
    expect((await viewer.get('/api/requests?client=tidy')).body.requests).toHaveLength(2)
    expect((await viewer.get('/api/clients/tidy/payments')).body.payments[0].payment.status).toBe('failed')
    expect((await record(s.owner)).filter((l) => l.client_id === 'tidy').map((l) => l.kind)).toEqual(['client.linked', 'client.linked'])
  })
})

describe('keys', () => {
  test('of the site: two steps, the passkey, owners only, and never again after they ended', async () => {
    const key = newSiteKey()
    const { kid, public_key } = sitePublicKey(key)
    const add = { type: 'site_key.add', kid, public_key }
    expect((await act(helper, add)).status).toBe(403)
    const { body } = await owner.post('/api/actions/preview', { action: add })
    expect(body).toMatchObject({ title: 'Take in this key of the site', before: null, passkey: true })
    expect((await owner.post(`/api/actions/${body.id}/confirm`, { reason: 'The site is new' })).body.code).toBe('passkey_needed')
    expect((await siteSender(s.url, key).state('a'.repeat(32))).status).toBe(401)
    await passkeyUsed(s.owner, owner.hash, { action: body.id })
    expect((await owner.post(`/api/actions/${body.id}/confirm`, { reason: 'The site is new' })).body.state).toBe('done')
    expect((await siteSender(s.url, key).state('a'.repeat(32))).status).toBe(404)
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'action.confirmed', what: `Took in the public site's key ${kid}`, reason: 'The site is new', outcome: 'ok' })
    expect((await act(owner, add)).status).toBe(422)
    expect((await act(owner, { type: 'site_key.retire', kid })).body.state).toBe('done')
    expect((await siteSender(s.url, key).state('a'.repeat(32))).status).toBe(401)
    expect((await act(owner, add)).status).toBe(422)
    expect((await act(owner, { type: 'site_key.retire', kid })).status).toBe(409)
    expect((await act(owner, { ...add, kid: 'new', public_key: `${'A'.repeat(42)}B` })).status).toBe(422)
    expect((await viewer.get('/api/site-keys')).body.keys.find((k: any) => k.kid === kid).retired_at).not.toBeNull()
  })

  test('two people confirm the same key: once', async () => {
    const add = { type: 'site_key.add', kid: 'twice', public_key: publicKey() }
    const [a, b] = [await owner.post('/api/actions/preview', { action: add }), await owner.post('/api/actions/preview', { action: add })]
    for (const { body } of [a, b]) await passkeyUsed(s.owner, owner.hash, { action: body.id })
    expect((await owner.post(`/api/actions/${a.body.id}/confirm`, { reason: 'Once' })).status).toBe(200)
    expect((await owner.post(`/api/actions/${b.body.id}/confirm`, { reason: 'Twice' })).status).toBe(422)
    expect((await owner.post(`/api/actions/${a.body.id}/confirm`, { reason: 'Again' })).body.message).toContain('confirmed before')
  })

  test('from the command line: on record, and safe to repeat', async () => {
    const key = publicKey()
    expect(await addSiteKey(s.owner, 'site-cli', key)).toBe(true)
    expect(await addSiteKey(s.owner, 'site-cli', key)).toBe(false)
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'key.added', person: 'Command line', what: 'Took in the public site\'s key site-cli' })
    await expect(addSiteKey(s.owner, 'site-cli', publicKey())).rejects.toThrow('new kid')
    await expect(addSiteKey(s.owner, 'site-cli2', 'MC4CAQAwBQYDK2Vw')).rejects.toThrow('43 characters')
  })
})

test('a node\'s address changes only from the command line, checked and on record', async () => {
  await fakeNode(s.owner, s.config.encryptionKey, 'moving')
  await expect(setNodeAddress(s.owner, 'moving', 'https://10.0.0.1', false)).rejects.toThrow('must be https')
  await setNodeAddress(s.owner, 'moving', 'https://new.example/', false)
  expect((await viewer.get('/api/nodes/moving')).body.host).toBe('new.example')
  expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'node.address', node_id: 'moving', person: 'Command line' })
})

describe('setups', () => {
  test('from a request: only for its own client, and once', async () => {
    const { request, path } = await arrived()
    const start = (client_id: string) => owner.post('/api/setups', { client_id, request_id: request.request_id, connection: 'read', database: 'neon' })
    await s.owner.query(`INSERT INTO clients (id, name) VALUES ('other', 'Other')`)
    expect((await start('other')).status).toBe(409)
    await owner.post(`${path}/client`, { client_id: 'mill', name: 'Old Mill' })
    expect(await start('mill')).toMatchObject({ status: 200, body: { client: { id: 'mill' }, next: 'The shared part is ready', done: 0, node: null, settings: null } })
    expect((await start('mill')).status).toBe(409)
    expect((await viewer.get(path)).body.setup_id).toMatch(/^[0-9a-f]{32}$/)
    expect((await owner.post(`${path}/client`, { client_id: 'other', name: null })).status).toBe(409)
    expect((await helper.post('/api/setups', { client_id: 'mill', request_id: null, connection: 'read', database: 'neon' })).status).toBe(403)
  })

  test('steps wait for others, Control\'s own can\'t be ticked, and each says who and when', async () => {
    const { path } = await started()
    const tick = (step: string, body: object = { state: 'done' }) => owner.post(`${path}/steps/${step}`, body)
    expect((await tick('project')).body.error).toBe('First: The shared part is ready, Contract and data agreements are signed.')
    expect((await helper.post(`${path}/steps/shared`, { state: 'done' })).status).toBe(403)
    const { body } = await tick('shared', { state: 'done', note: 'Done in December' })
    expect(body.steps[0]).toMatchObject({ state: 'done', note: 'Done in December', done_by: 'Sam Rivers' })
    expect((await tick('node')).body.code).toBe('not_allowed')
    expect((await tick('node', { state: 'skipped' })).body.code).toBe('not_allowed')
    expect((await tick('event_key', { state: 'skipped' })).status).toBe(200)
    expect((await tick('event_key', { state: 'open' })).status).toBe(200)
    expect((await tick('nothing')).status).toBe(404)
    expect((await tick('shared', { state: 'open' })).body.steps[0]).toMatchObject({ state: 'open', done_at: null, done_by: null })
    expect((await owner.post(`${path}/check`, { step: 'last' })).status).toBe(409)
    const lines = JSON.stringify((await record(s.owner)).slice(-6))
    expect(lines).not.toContain('December')
  })

  test('the client\'s file has the shape that MultiPaaS uses, and nothing that the customer typed', async () => {
    const { body, client_id } = await started()
    const file = JSON.parse(body.file)
    expect(Object.keys(file)).toEqual(['client', 'enabled', 'host', 'database', 'version', 'model', 'limits', 'secrets'])
    expect(file).toMatchObject({ client: client_id, enabled: false, secrets: { DATABASE_URL: `${client_id}-agents-database-url:latest` } })
    expect(body.file).not.toMatch(/Tidy Homes|Robin|Front desk/)
  })

  test('from start to finish: the node and its key, its event key, first contact, last check', async () => {
    const { path, id, client_id } = await started()
    const node_id = `${client_id}-main`
    const tick = async (...steps: string[]) => { for (const step of steps) expect((await owner.post(`${path}/steps/${step}`, { state: 'done' })).status, step).toBe(200) }
    // Answers with the right key once it was given to it, like a node that was deployed with the settings
    const real = await fakeNode(s.owner, s.config.encryptionKey, 'stand-in')
    const create = { type: 'node.create', setup_id: id, node_id, label: 'main', environment: 'production', base_url: 'https://node.example/', region: null }
    expect((await act(owner, create)).body.error).toContain('Choose the database')
    await tick('shared', 'agreements', 'choices')
    expect((await act(helper, create)).status).toBe(403)
    for (const base_url of ['http://node.example', 'https://10.0.0.1', 'https://node.example:8443', 'https://node.example/?x=1', 'ftp://x', 'nonsense']) {
      expect((await act(owner, { ...create, base_url })).body.fields, base_url).toEqual(['base_url'])
    }
    expect((await act(owner, { ...create, node_id: '../x' })).status).toBe(422)
    expect((await act(owner, { ...create, node_id: 'stand-in' })).body.fields).toEqual(['node_id'])
    expect((await act(owner, create)).body.state).toBe('done')
    expect((await act(owner, { ...create, node_id: 'second' })).status).toBe(409)
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'action.confirmed', node_id, client_id, what: `Made the node ${node_id} and its key pair` })

    const now = (await viewer.get(path)).body
    expect(now.steps.find((x: any) => x.step === 'node')).toMatchObject({ state: 'done', done_by: 'Sam Rivers' })
    const settings = Object.fromEntries(now.settings.map((x: any) => [x.name, x.value]))
    const { kid, key } = await signingKey(s.db, s.config.encryptionKey, node_id)
    expect(settings).toEqual({ AGENTS_CONTROL_PUBLIC_KEYS: JSON.stringify({ [kid]: publicText(key) }), AGENTS_CONTROL_NODE: node_id, AGENTS_CONTROL_URL: s.config.origin, AGENTS_CONTROL_CONNECTION: 'full' })
    expect(JSON.stringify(now)).not.toContain(key.export({ format: 'jwk' }).d)

    expect((await owner.post(`${path}/agreed`, { connection: 'full', database: 'cloudsql' })).status).toBe(409)
    expect((await act(owner, { type: 'event_key.add', node_id, kid: 'ev1', public_key: publicKey() })).body.state).toBe('done')
    expect((await viewer.get(path)).body.event_keys).toMatchObject([{ kid: 'ev1', retired_at: null }])
    await tick('file', 'project', 'database', 'model_key', 'settings', 'deploy', 'restore')

    // The made-up node checks passes for its own id, so it's lent this node's key and name
    await s.owner.query('UPDATE nodes SET base_url = $2 WHERE id = $1', [node_id, `${real.url}`])
    await s.owner.query('DELETE FROM node_keys WHERE node_id = $1', ['stand-in'])
    const check = (step: string) => owner.post(`${path}/check`, { step })
    expect((await check('contact')).body.findings).toEqual([{ ok: false, words: 'The node refused Control\'s key' }])
    expect((await viewer.get(path)).body.steps.find((x: any) => x.step === 'contact').state).toBe('open')
    expect((await check('last')).body.error).toBe('First: First contact.')
    expect((await helper.post(`${path}/check`, { step: 'contact' })).status).toBe(403)
  })
})

describe('checks against a node that answers', () => {
  // A setup around a node that is there already, with everything ticked but the two checks
  async function ready(connection: string) {
    const name = `ready-${++made}`
    const node = await fakeNode(s.owner, s.config.encryptionKey, name)
    node.answers['GET /status'] = status({ node: name })
    node.answers['GET /check'] = { checks: [{ name: 'database', ok: true, detail: 'words', ms: 1 }] }
    const { body } = await owner.post('/api/setups', { client_id: 'shop', request_id: null, connection, database: 'neon' })
    await s.owner.query('UPDATE setups SET node_id = $2 WHERE id = $1', [body.id, name])
    await s.owner.query(`UPDATE setup_steps SET state = 'done' WHERE setup_id = $1 AND step NOT IN ('contact', 'last')`, [body.id])
    return { node, name, path: `/api/setups/${body.id}`, check: (step: string) => owner.post(`/api/setups/${body.id}/check`, { step }) }
  }
  const failed = (answer: any) => answer.body.findings.filter((f: any) => !f.ok).map((f: any) => f.words)

  test('fine: ticked, finished, and then closed for changes', async () => {
    const { path, check, node } = await ready('full')
    expect(failed(await check('contact'))).toEqual([])
    const { body } = await check('last')
    expect(body.findings.map((f: any) => f.words)).toEqual(['The right node answers', 'The connection is as agreed: full', 'The node is healthy', 'Its own check of database: fine'])
    expect(body.setup).toMatchObject({ done: STEPS.length, next: null })
    expect(body.setup.finished_at).not.toBeNull()
    expect((await owner.post(`${path}/steps/shared`, { state: 'open' })).body.error).toBe('This setup is finished.')
    expect(node.changes()).toHaveLength(0)
  })

  test('another connection, another node, or not healthy: said, and not ticked', async () => {
    const { check, node, name } = await ready('read')
    expect(failed(await check('contact'))).toEqual(['The connection is full. Agreed was: read'])
    node.answers['GET /status'] = status({ node: 'someone-else', connection: { mode: 'read', text: false, since: null, by: null } })
    expect(failed(await check('contact'))).toEqual(['Another node answers at this address'])
    node.answers['GET /status'] = status({ node: name, connection: { mode: 'read', text: false, since: null, by: null } })
    expect(failed(await check('contact'))).toEqual([])
    node.answers['GET /status'] = status({ node: name, connection: { mode: 'read', text: false, since: null, by: null }, today: { usd: 10, usd_limit: 10 } })
    node.answers['GET /check'] = { checks: [{ name: 'model', ok: false, detail: 'secret words', ms: null }] }
    const last = await check('last')
    expect(failed(last)).toEqual(['Today\'s cost limit of $10.00 is reached', 'Its own check of model: failed'])
    expect(last.body.setup.finished_at).toBeNull()
  })

  test('off, as agreed, is fine too', async () => {
    const { check, node } = await ready('off')
    node.answers['GET /status'] = (_: any, res: any) => res.status(403).json({ error: 'x', code: 'switched_off', since: null })
    expect(failed(await check('contact'))).toEqual([])
    expect((await check('last')).body.setup.finished_at).not.toBeNull()
  })
})

test('in the call view, none of this shows, whoever it is about', async () => {
  const mine = await started()
  const other = await started()
  const joe = await s.signedIn('owner')
  const fresh = await arrived()
  expect((await joe.get('/api/home')).body.requests.map((r: any) => r.request_id)).toContain(fresh.request.request_id)
  expect((await joe.post(`/api/clients/${mine.client_id}/call-view`)).status).toBe(200)
  for (const path of ['/api/requests', `/api/requests?client=${mine.client_id}`, '/api/setups', '/api/site-keys', mine.path, other.path, fresh.path, `/api/requests/${mine.request.request_id}`]) {
    expect((await joe.get(path)).body, path).toMatchObject({ code: 'call_view' })
  }
  for (const [path, body] of [
    [`${fresh.path}/answer`, { state: 'declined', message: 'No', node_url: null }], [`${fresh.path}/client`, { client_id: 'sneaky', name: 'Sneaky' }],
    ['/api/setups', { client_id: mine.client_id, request_id: null, connection: 'full', database: 'neon' }], [`${mine.path}/steps/shared`, { state: 'done' }],
    [`${mine.path}/agreed`, { connection: 'full', database: 'neon' }], [`${mine.path}/check`, { step: 'contact' }],
  ] as const) expect((await joe.post(path, body)).body, path).toMatchObject({ code: 'call_view' })
  const node = { type: 'node.create', setup_id: mine.id, node_id: 'sneaky-main', label: 'main', environment: 'test', base_url: 'https://x.example', region: null }
  for (const action of [node, { type: 'site_key.add', kid: 'sneaky', public_key: publicKey() }]) expect((await joe.post('/api/actions/preview', { action })).status).toBe(404)
  expect((await joe.get('/api/home')).body.requests).toBeNull()
  expect((await joe.get('/api/home')).body.deletions).toBeNull()
  expect((await joe.post(`/api/site-deletions/${'a'.repeat(32)}/seen`)).body.code).toBe('call_view')
  expect((await joe.get(`/api/clients/${mine.client_id}/payments`)).body.payments).toHaveLength(1)
  expect((await joe.get(`/api/clients/${other.client_id}/payments`)).status).toBe(404)
})
