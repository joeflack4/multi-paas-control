/** Joe may be sharing his screen: in the call view, the server gives nothing of any other client. */
import { beforeAll, describe, expect, test } from 'vitest'
import { allRoutes } from '../../src/server/app.ts'
import { makeLink } from '../../src/server/auth.ts'
import { sha256 } from '../../src/shared/pass.ts'
import { seed } from '../../src/server/seed.ts'
import { addLine } from '../../src/server/record.ts'
import { Passkey, record, RUN, server } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let me: Awaited<ReturnType<typeof s.signedIn>>
/** What only the other client has: none of it may appear. */
const OTHER = /pine|Lena Park|Sam Reed|Bookings by the assistant/i

beforeAll(async () => {
  s = await server()
  await seed(s.owner, s.config.encryptionKey, 'http://127.0.0.1:1')
  me = await s.signedIn('owner', { may_read_text: true, may_decide: true, name: 'Joe' })
  await addLine(s.db, { person: { id: me.id, name: 'Joe' }, kind: 'x.y', what: 'Something at Pine Dental', client_id: 'pine-dental', outcome: 'ok' })
  await addLine(s.db, { person: { id: me.id, name: 'Joe' }, kind: 'x.y', what: 'A line of no client that names Pine Dental', outcome: 'ok' })
  // A call with the other client, earlier
  const { id } = (await me.post('/api/clients/pine-dental/calls')).body
  await me.post('/api/calls/current/end', { call_id: id, notes: 'pine notes', outcome: 'pine outcome', left_to_do: '', add_problem: false })
})

const inView = async () => {
  expect((await me.post('/api/clients/harbor-books/call-view')).status).toBe(200)
  expect((await me.get('/api/session')).body.call_view).toEqual({ client_id: 'harbor-books', client_name: 'Harbor Books' })
}

describe('the call view', () => {
  test('lists, home, record and the running call hold one client only', async () => {
    expect(JSON.stringify((await me.get('/api/home')).body)).toMatch(OTHER) // It's there without the view
    await inView()
    for (const path of ['/api/nodes', '/api/clients', '/api/home', '/api/record', '/api/record?limit=200', '/api/record?person=Joe', '/api/record?node=pine-dental-main', '/api/calls/current', '/api/record/check', '/api/session']) {
      const got = await me.get(path)
      expect(got.status, path).toBe(200)
      expect(JSON.stringify(got.body), path).not.toMatch(OTHER)
    }
    expect((await me.get('/api/clients')).body.clients.map((c: any) => c.id)).toEqual(['harbor-books'])
    expect((await me.get('/api/nodes')).body.nodes.map((n: any) => n.id)).toEqual(['harbor-books-main'])
    expect((await me.get('/api/clients/harbor-books')).status).toBe(200)
  })

  test('another client\'s addresses answer like ones that don\'t exist', async () => {
    await inView()
    const lines = (await record(s.owner)).length
    const gets = ['/api/clients/pine-dental', '/api/nodes/pine-dental-main', '/api/nodes/pine-dental-main/runs', `/api/nodes/pine-dental-main/runs/${RUN}`, '/api/record?client=pine-dental']
    for (const path of gets) expect((await me.get(path)).status, path).toBe(404)
    const posts: [string, unknown][] = [
      ['/api/nodes/pine-dental-main/refresh', {}], [`/api/nodes/pine-dental-main/runs/${RUN}/text`, { reason: 'Because' }],
      ['/api/clients/pine-dental/call-view', {}], ['/api/clients/pine-dental/calls', {}], ['/api/clients/pine-dental/notes', { body: 'x' }],
      ['/api/actions/preview', { action: { type: 'run.stop', node_id: 'pine-dental-main', run_id: RUN } }],
      [`/api/actions/${'0'.repeat(32)}/confirm`, { reason: 'Because' }],
    ]
    for (const [path, body] of posts) expect((await me.post(path, body)).status, path).toBe(404)
    expect((await me.get('/api/nodes/pine-dental-main')).body).toEqual({ error: 'There is no such node.', code: 'not_found' })
    expect((await me.post('/api/clients', { name: 'New' })).body.code).toBe('call_view')
    expect(await record(s.owner)).toHaveLength(lines)
  })

  test('an action offered before the view can\'t be confirmed in it', async () => {
    await me.post('/api/call-view/leave')
    await s.owner.query(`INSERT INTO actions (id, person_id, node_id, request, shown, risky, loosens, expires_at) VALUES ($1, $2, 'pine-dental-main', '{}', '{}', false, false, now() + interval '5 minutes')`, ['1'.repeat(32), me.id])
    await inView()
    expect(await me.post(`/api/actions/${'1'.repeat(32)}/confirm`, { reason: 'Because' })).toMatchObject({ status: 404, body: { error: 'There is no such action.' } })
  })

  /** Also guards the routes that are added later. */
  test('no route of the app gives anything of another client', async () => {
    await inView()
    const fill: Record<string, string> = { ':client': 'pine-dental', ':node': 'pine-dental-main', ':run': RUN }
    for (const { method, path, rule } of allRoutes({ config: s.config, db: s.db })) {
      if (rule === 'anyone') continue
      const url = path.replace(/:\w+/g, (name) => fill[name] ?? '1'.repeat(32))
      const got = method === 'get' ? await me.get(url) : await me.post(url, {})
      expect(JSON.stringify(got.body), `${method} ${path}`).not.toMatch(OTHER)
      if (/:(client|node)\b/.test(path) && got.status !== 422) expect(got.status, `${method} ${path}`).toBe(404)
      // Leaving ends the view, and the next routes need it
      if (path === '/api/call-view/leave') await inView()
    }
  })

  test('it can\'t start while on a call with somebody else, and a call elsewhere doesn\'t show', async () => {
    await me.post('/api/call-view/leave')
    const { id } = (await me.post('/api/clients/pine-dental/calls')).body
    expect((await me.post('/api/clients/harbor-books/call-view')).status).toBe(409)
    expect((await me.post('/api/clients/harbor-books/calls', { call_view: true })).status).toBe(409)
    expect((await me.get('/api/session')).body.call_view).toBeUndefined()

    // A second browser of the same person that is in the view
    const second = await s.signedIn('owner')
    await s.owner.query('UPDATE sessions SET person_id = $1, call_view_client_id = $2 WHERE token_hash = $3', [me.id, 'harbor-books', second.hash])
    expect((await second.get('/api/calls/current')).body.call).toBeNull()
    expect((await second.post('/api/calls/current/end', { call_id: id, notes: '', outcome: 'done it', left_to_do: '', add_problem: false })).status).toBe(409)
    await me.post('/api/calls/current/end', { call_id: id, notes: '', outcome: 'done it', left_to_do: '', add_problem: false })
  })

  test('starting a call can turn it on, and leaving is on record', async () => {
    const { id } = (await me.post('/api/clients/harbor-books/calls', { call_view: true })).body
    expect((await me.get('/api/session')).body.call_view).toMatchObject({ client_id: 'harbor-books' })
    await me.post('/api/calls/current/end', { call_id: id, notes: '', outcome: 'All fine', left_to_do: '', add_problem: false })
    expect((await me.get('/api/session')).body.call_view).toMatchObject({ client_id: 'harbor-books' }) // Still sharing, maybe
    expect((await me.post('/api/call-view/leave')).status).toBe(200)
    expect((await me.get('/api/session')).body.call_view).toBeUndefined()
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'view.off', client_id: 'harbor-books' })
  })

  test('a session that ran out in the view passes it on to the next sign-in', async () => {
    const passkey = new Passkey()
    await s.signedIn('owner', { name: 'Recovering' })
    const token = await makeLink(s.owner, 'Recovering')
    const browser = s.stranger()
    const options = (await browser.post('/api/auth/register/options', { token })).body
    expect((await browser.post('/api/auth/register/verify', { token, response: passkey.create(options) })).status).toBe(200)
    await browser.post('/api/clients/harbor-books/call-view')
    await s.owner.query(`UPDATE sessions SET last_used_at = now() - interval '31 minutes' WHERE call_view_client_id IS NOT NULL AND token_hash = $1`, [sha256(browser.cookie.split('=')[1]!)])
    expect((await browser.get('/api/nodes')).status).toBe(401)
    const fresh = s.stranger()
    const again = (await fresh.post('/api/auth/login/options')).body
    expect((await fresh.post('/api/auth/login/verify', { response: passkey.get(again) })).body.call_view).toMatchObject({ client_id: 'harbor-books' })
    expect((await fresh.get('/api/nodes')).body.nodes.map((n: any) => n.id)).toEqual(['harbor-books-main'])
  })
})
