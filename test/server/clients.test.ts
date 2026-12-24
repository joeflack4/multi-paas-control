import { beforeAll, describe, expect, test } from 'vitest'
import { record, server, fakeNode } from './helpers.ts'

let s: Awaited<ReturnType<typeof server>>
let owner: Awaited<ReturnType<typeof s.signedIn>>, helper: typeof owner, viewer: typeof owner
beforeAll(async () => {
  s = await server()
  await fakeNode(s.owner, s.config.encryptionKey)
  owner = await s.signedIn('owner', { name: 'Owner' })
  helper = await s.signedIn('helper', { name: 'Helper' })
  viewer = await s.signedIn('viewer')
})

const fields = { name: 'Harbor Books', plan: 'Standard', state: 'active', time_zone: 'Europe/Dublin', app_url: 'https://app.example.com', dashboard_url: null }

describe('clients', () => {
  test('only an owner adds and edits one, and the record says what changed', async () => {
    expect((await helper.post('/api/clients', { name: 'Harbor Books' })).status).toBe(403)
    expect((await owner.post('/api/clients', { name: 'Harbor Books' })).body).toEqual({ id: 'harbor-books' })
    expect((await owner.post('/api/clients', { name: 'Harbor Books' })).body).toEqual({ id: 'harbor-books-2' })
    expect((await helper.post('/api/clients/harbor-books', fields)).status).toBe(403)
    expect((await owner.post('/api/clients/harbor-books', fields)).status).toBe(200)
    expect((await viewer.get('/api/clients/harbor-books')).body.client).toEqual({ id: 'harbor-books', ...fields })
    expect((await record(s.owner)).at(-1)).toMatchObject({ kind: 'client.changed', client_id: 'harbor-books', person: 'Owner', what: 'Harbor Books: changed plan, state (trial → active), time zone, app address' })
    const lines = (await record(s.owner)).length
    await owner.post('/api/clients/harbor-books', fields)
    expect(await record(s.owner)).toHaveLength(lines)
    expect((await owner.post('/api/clients/nobody', fields)).status).toBe(404)
    expect((await viewer.get('/api/clients/nobody')).status).toBe(404)
  })

  test.each([
    ['a time zone', { time_zone: 'Mars/Base' }], ['a script link', { app_url: 'javascript:alert(1)' }], ['a password in a link', { dashboard_url: 'https://a:b@example.com' }],
    ['a state', { state: 'gone' }], ['an empty name', { name: ' ' }], ['an unknown field', { evil: 1 }],
  ])('refuses %s', async (_what, wrong) => {
    expect((await owner.post('/api/clients/harbor-books', { ...fields, ...wrong })).status).toBe(422)
  })

  test('contacts: owners only, and the record never holds what was in them', async () => {
    const path = '/api/clients/harbor-books/contacts'
    const contact = { name: 'Maya Ortiz', role: 'Owner', email: 'maya@example.com', phone: '555-0101', reach: 'Email' }
    expect((await helper.post(path, contact)).status).toBe(403)
    const { id } = (await owner.post(path, contact)).body
    expect((await owner.post(`${path}/${id}`, { ...contact, phone: '555-0199' })).status).toBe(200)
    expect((await viewer.get('/api/clients/harbor-books')).body.contacts).toEqual([{ id, ...contact, phone: '555-0199' }])
    expect((await owner.post(path, { ...contact, email: 'no' })).status).toBe(422)
    // Not through another client's address
    expect((await owner.post(`/api/clients/shop/contacts/${id}`, contact)).status).toBe(404)
    expect((await owner.post(`/api/clients/shop/contacts/${id}/remove`)).status).toBe(404)
    expect((await owner.post(`${path}/${id}/remove`)).status).toBe(200)
    expect(JSON.stringify(await record(s.owner))).not.toContain('555-01')
  })

  test('notes and problems: helpers too, viewers not, and old words of a note aren\'t kept', async () => {
    const notes = '/api/clients/shop/notes'
    expect((await viewer.post(notes, { body: 'x' })).status).toBe(403)
    const { id } = (await helper.post(notes, { body: 'First words\nSecond line' })).body
    expect((await helper.post(`${notes}/${id}`, { body: 'New words' })).status).toBe(200)
    expect((await viewer.get('/api/clients/shop')).body.notes).toMatchObject([{ body: 'New words', person: 'Helper' }])
    expect((await helper.post(`/api/clients/harbor-books/notes/${id}`, { body: 'moved' })).status).toBe(404)

    const problems = '/api/clients/shop/problems'
    const problem = { title: 'Assistant is slow', state: 'open', node_id: 'shop-main' }
    expect((await viewer.post(problems, problem)).status).toBe(403)
    expect((await helper.post('/api/clients/harbor-books/problems', problem)).status).toBe(422) // Not their node
    const made = (await helper.post(problems, problem)).body.id
    expect((await viewer.get('/api/home')).body.problems).toMatchObject([{ id: made, client_name: 'Test Shop', node_label: 'main', state: 'open', solved_at: null }])
    expect((await viewer.get('/api/clients')).body.clients.find((c: any) => c.id === 'shop')).toMatchObject({ open_problems: 1, nodes: [{ id: 'shop-main' }] })
    expect((await helper.post(`${problems}/${made}`, { ...problem, state: 'solved' })).status).toBe(200)
    expect((await viewer.get('/api/home')).body.problems).toEqual([])
    expect((await viewer.get('/api/clients/shop')).body.problems[0].solved_at).toBeTruthy()

    expect((await helper.post(`${notes}/${id}/remove`)).status).toBe(200)
    expect(JSON.stringify(await record(s.owner))).not.toMatch(/First words|New words/)
  })

  test('home: nodes that need a look, and runs that wait, from the last answers', async () => {
    expect((await viewer.get('/api/home')).body).toMatchObject({ nodes: [{ id: 'shop-main', state: 'unknown' }], waiting: [] })
    await viewer.post('/api/nodes/shop-main/refresh')
    expect((await viewer.get('/api/home')).body.nodes).toEqual([])
  })
})

describe('calls', () => {
  const end = (call_id: string, more = {}) => ({ call_id, notes: 'They saw slow answers', outcome: 'Stopped a stuck run', left_to_do: 'Check the model tomorrow', add_problem: true, ...more })

  test('what is done for the client during a call is in its history, and nothing else', async () => {
    expect((await viewer.post('/api/clients/shop/calls')).status).toBe(403)
    expect((await helper.post('/api/clients/harbor-books/calls', { node_id: 'shop-main' })).status).toBe(422)
    await helper.post('/api/clients/shop/notes', { body: 'Before the call' })
    const { id } = (await helper.post('/api/clients/shop/calls', { node_id: 'shop-main' })).body
    expect((await helper.post('/api/clients/harbor-books/calls')).status).toBe(409) // One at a time
    expect((await owner.get('/api/calls/current')).body.call).toBeNull() // Each person has their own

    await helper.post('/api/nodes/shop-main/refresh')
    await helper.get('/api/nodes/shop-main/check') // The made-up node has none, and it was still asked
    await helper.post('/api/clients/harbor-books/notes', { body: 'Another client' })
    await owner.post('/api/clients/shop/notes', { body: 'Another person' })
    expect((await helper.post('/api/calls/current/notes', { call_id: id, notes: 'They saw slow answers' })).status).toBe(200)
    expect((await helper.post('/api/calls/current/notes', { call_id: 'other', notes: 'x' })).status).toBe(409)
    expect((await helper.get('/api/calls/current')).body.call).toMatchObject({ id, client_name: 'Test Shop', notes: 'They saw slow answers', ended_at: null })

    expect((await helper.post('/api/calls/current/end', end(id, { outcome: '' }))).status).toBe(422)
    expect((await helper.post('/api/calls/current/end', end(id))).status).toBe(200)
    expect((await helper.post('/api/calls/current/end', end(id))).status).toBe(409)
    await helper.post('/api/clients/shop/notes', { body: 'After the call' })

    const { calls, problems } = (await viewer.get('/api/clients/shop')).body
    expect(calls).toMatchObject([{ id, person: 'Helper', outcome: 'Stopped a stuck run', left_to_do: 'Check the model tomorrow', notes: 'They saw slow answers' }])
    expect(calls[0].done.map((l: any) => l.kind)).toEqual(['node.checked', 'node.checked', 'problem.added'])
    expect(problems.map((p: any) => p.title)).toContain('Check the model tomorrow')
    expect((await viewer.get('/api/home')).body.calls).toHaveLength(1)

    // Newest first
    const next = (await helper.post('/api/clients/shop/calls')).body.id
    expect((await viewer.get('/api/clients/shop')).body.calls.map((c: any) => c.id)).toEqual([next, id])
    await helper.post('/api/calls/current/end', end(next, { left_to_do: '' }))
  })

  test('a look at a node without a call isn\'t on record', async () => {
    const lines = (await record(s.owner)).length
    await helper.post('/api/nodes/shop-main/refresh')
    expect(await record(s.owner)).toHaveLength(lines)
  })
})
