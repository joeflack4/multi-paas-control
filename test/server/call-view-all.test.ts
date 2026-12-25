/**
 * Every route of the app, in the call view of one client: nothing of any other client comes back, in no answer and no header.
 * The routes come from the app itself. A new one fails here until it has an input below, and is refused, narrowed or about one client.
 */
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { allRoutes } from '../../src/server/app.ts'
import { NARROWED, OPEN } from '../../src/server/call-view.ts'
import { addLine } from '../../src/server/record.ts'
import { seed } from '../../src/server/seed.ts'
import { sha256 } from '../../src/shared/pass.ts'
import { startStandin } from '../../src/standin/server.ts'
import { madeUpCustomer } from '../../src/standin/site.ts'
import { Browser, server, type Answer } from './helpers.ts'

const OWN = 'harbor-books'
const OTHERS = ['pine-dental', 'northwind-repairs', 'old-mill']
/** What a company used, in the alert about a limit: alerts hold no words of anybody, so their numbers tell them apart. */
const amount = (client: string) => 1000.17 + 100 * [OWN, ...OTHERS].indexOf(client)
const hex = () => randomBytes(16).toString('hex')
const ME = { id: 'me', name: 'Joe' }

/** What a request can name. */
type Ids = Record<'client' | 'node' | 'run' | 'contact' | 'note' | 'problem' | 'request' | 'setup' | 'deletion' | 'action' | 'call' | 'alert', string>
const PARAMS: Record<string, keyof Ids | { is: string }> = {
  client: 'client', node: 'node', run: 'run', contact: 'contact', note: 'note', problem: 'problem', request: 'request', setup: 'setup', deletion: 'deletion', alert: 'alert', id: 'action', step: { is: 'choices' },
}
const contact = { name: 'New Person', role: '', email: '', phone: '', reach: '' }
const credential = { id: 'AAAA', rawId: 'AAAA', type: 'public-key', response: { clientDataJSON: 'AAAA', authenticatorData: 'AAAA', signature: 'AAAA' } }
const agreed = { connection: 'full', database: 'neon' }
const kid = 'key-1', public_key = '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo'
/** What to send, for every route that needs more than its address. Several, if it can be asked in several ways. */
const INPUTS: Record<string, (ids: Ids) => object[]> = {
  'get /api/record': (i) => [{}, { limit: 200 }, { client: i.client, limit: 200 }, { node: i.node, limit: 200 }, { person: 'Joe', limit: 200 }, { kind: 'x', limit: 200 }, { before: 100000, limit: 200 }],
  'post /api/auth/register/options': () => [{ token: 'x'.repeat(43) }],
  'post /api/auth/register/verify': () => [{ token: 'x'.repeat(43), response: { ...credential, response: { clientDataJSON: 'AAAA', attestationObject: 'AAAA' } } }],
  'post /api/auth/login/verify': () => [{ response: credential }],
  'post /api/auth/again/options': (i) => [{ for: { action: i.action } }, { for: { text: { node_id: i.node, run_id: i.run } } }],
  'post /api/auth/again/verify': () => [{ response: credential }],
  'get /api/nodes/:node/runs': () => [{}, { status: 'failed' }],
  'get /api/nodes/:node/metrics': () => [{}, { range: '7d' }],
  'get /api/alerts': (i) => [{}, { client: i.client }, { node: i.node }, { client: i.client, node: i.node }],
  'post /api/nodes/:node/runs/:run/text': () => [{ reason: 'The client asked' }],
  'post /api/actions/preview': (i) => [
    { type: 'run.stop', node_id: i.node, run_id: i.run }, { type: 'agent.pause', node_id: i.node, agent: null }, { type: 'event_key.add', node_id: i.node, kid, public_key }, { type: 'event_key.retire', node_id: i.node, kid },
    { type: 'site_key.add', kid, public_key }, { type: 'site_key.retire', kid },
    { type: 'node.create', setup_id: i.setup, node_id: i.node, label: 'main', environment: 'test', base_url: 'https://new.example', region: null },
  ].map((action) => ({ action })),
  'post /api/actions/:id/confirm': () => [{ reason: 'The client asked' }],
  'post /api/clients': () => [{ name: 'A new client' }],
  'post /api/clients/:client': () => [{ name: 'Harbor Books', plan: 'Plus', state: 'active', time_zone: null, app_url: null, dashboard_url: null }],
  'post /api/clients/:client/contacts': () => [contact],
  'post /api/clients/:client/contacts/:contact': () => [contact],
  'post /api/clients/:client/notes': () => [{ body: 'A new note' }],
  'post /api/clients/:client/notes/:note': () => [{ body: 'A changed note' }],
  'post /api/clients/:client/problems': (i) => [{ title: 'A new problem', state: 'open', node_id: null }, { title: 'A new problem', state: 'open', node_id: i.node }],
  'post /api/clients/:client/problems/:problem': (i) => [{ title: 'A changed problem', state: 'open', node_id: null }, { title: 'A changed problem', state: 'open', node_id: i.node }],
  'post /api/clients/:client/calls': (i) => [{}, { node_id: i.node, call_view: true }],
  'post /api/calls/current/notes': (i) => [{ call_id: i.call, notes: 'New notes' }],
  'post /api/calls/current/end': (i) => [{ call_id: i.call, notes: '', outcome: 'All is well', left_to_do: '', add_problem: false }],
  'get /api/requests': (i) => [{}, { client: i.client }, { before: i.request }],
  'post /api/requests/:request/answer': () => [{ state: 'in_review', message: 'We look at it', node_url: null }],
  'post /api/requests/:request/client': (i) => [{ client_id: i.client, name: null }, { client_id: 'brand-new', name: 'Brand New' }],
  'post /api/setups': (i) => [{ ...agreed, client_id: i.client, request_id: null }],
  'post /api/setups/:setup/agreed': () => [agreed],
  'post /api/setups/:setup/steps/:step': () => [{ state: 'done' }],
  'post /api/setups/:setup/check': () => [{ step: 'contact' }],
}

let s: Awaited<ReturnType<typeof server>>
let standin: Awaited<ReturnType<typeof startStandin>>
let keys = {}
const made: Record<string, Ids> = {}
/** Every piece of text that only other clients have. */
let marks: string[] = []

/** Everything that Control keeps of these clients, as rows. */
async function rowsOf(clients: string[], people = [ME.id]) {
  const ask = async (sql: string) => (await s.owner.query(sql, [clients])).rows
  const of = 'IN (SELECT id FROM nodes WHERE client_id = ANY($1))'
  return {
    clients: await ask('SELECT * FROM clients WHERE id = ANY($1) ORDER BY id'), nodes: await ask('SELECT * FROM nodes WHERE client_id = ANY($1) ORDER BY id'),
    contacts: await ask('SELECT * FROM contacts WHERE client_id = ANY($1) ORDER BY id'), notes: await ask('SELECT * FROM notes WHERE client_id = ANY($1) ORDER BY id'),
    problems: await ask('SELECT * FROM problems WHERE client_id = ANY($1) ORDER BY id'), calls: await ask('SELECT * FROM calls WHERE client_id = ANY($1) ORDER BY id'),
    record: await ask('SELECT * FROM record WHERE client_id = ANY($1) ORDER BY n'), setups: await ask('SELECT * FROM setups WHERE client_id = ANY($1) ORDER BY id'),
    steps: await ask('SELECT t.* FROM setup_steps t JOIN setups u ON u.id = t.setup_id WHERE u.client_id = ANY($1) ORDER BY t.setup_id, t.step'),
    deletions: await ask('SELECT * FROM site_deletes WHERE client_id = ANY($1) ORDER BY delete_id'), customers: await ask('SELECT * FROM site_customers WHERE client_id = ANY($1) ORDER BY customer_id'),
    requests: await ask('SELECT r.* FROM site_requests r JOIN site_customers c USING (customer_id) WHERE c.client_id = ANY($1) ORDER BY r.request_id'),
    payments: await ask('SELECT p.* FROM site_payments p JOIN site_customers c USING (customer_id) WHERE c.client_id = ANY($1) ORDER BY p.event_id'),
    actions: (await s.owner.query(`SELECT * FROM actions WHERE node_id ${of} AND person_id = ANY($2) ORDER BY id`, [clients, people])).rows,
    event_keys: await ask(`SELECT * FROM node_event_keys WHERE node_id ${of} ORDER BY node_id, kid`), events: await ask(`SELECT * FROM node_events WHERE node_id ${of} ORDER BY n`),
    alerts: await ask('SELECT * FROM alerts WHERE client_id = ANY($1) ORDER BY n'),
    snapshots: await ask(`SELECT * FROM node_snapshots WHERE node_id ${of} ORDER BY node_id`),
  }
}
function texts(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') found.add(value)
  else if (value && typeof value === 'object' && !(value instanceof Date)) for (const v of Object.values(value)) texts(v, found)
  return found
}

beforeAll(async () => {
  s = await server()
  standin = await startStandin({ port: 0, keys: () => keys, wakeMs: 50 })
  keys = await seed(s.owner, s.config.encryptionKey, standin.url)
  await s.owner.query(`INSERT INTO people (id, name, role, may_read_text, may_decide) VALUES ($1, $2, 'owner', true, true)`, [ME.id, ME.name])
  const plainly = await session(null)
  for (const client of [OWN, ...OTHERS]) {
    const node = `${client}-main`, mark = `only-${client}`
    const line = { person: ME, client_id: client, outcome: 'ok' as const }
    const { runs } = (await plainly.get(`/api/nodes/${node}/runs`)).body
    const ids: Ids = {
      client, node, run: runs.find((r: any) => r.status === 'running')?.id ?? runs[0].id, contact: hex(), note: hex(), problem: hex(), request: '', setup: hex(), deletion: hex(), action: hex(), call: hex(), alert: '',
    }
    await s.owner.query('INSERT INTO contacts (id, client_id, name, email, phone, reach) VALUES ($1, $2, $3, $4, $5, $6)', [ids.contact, client, `Person ${mark}`, `person@${mark}.example`, `555 ${mark}`, `Reach ${mark}`])
    await s.owner.query('INSERT INTO notes (id, client_id, body, person) VALUES ($1, $2, $3, $4)', [ids.note, client, `Note ${mark}`, 'Joe'])
    await s.owner.query('INSERT INTO problems (id, client_id, node_id, title) VALUES ($1, $2, $3, $4)', [ids.problem, client, node, `Problem ${mark}`])
    await s.owner.query(`INSERT INTO calls (id, client_id, node_id, person_id, person, ended_at, notes, outcome, left_to_do) VALUES ($1, $2, $3, 'me', 'Joe', now(), $4, $5, $6)`, [ids.call, client, node, `Call notes ${mark}`, `Outcome ${mark}`, `Left ${mark}`])
    await addLine(s.db, { ...line, kind: 'x.client', what: `Something ${mark}`, reason: `Reason ${mark}` })
    await addLine(s.db, { ...line, client_id: undefined, node: { id: node, label: 'main', client_id: client }, kind: 'x.node', what: `Something at the node ${mark}` })
    const customer = madeUpCustomer({ company: `Company ${mark}`, name: `Customer ${mark}`, email: `customer@${mark}.example` })
    const request = customer.newNode()
    ids.request = request.request_id
    await s.owner.query(`INSERT INTO site_requests (request_id, customer_id, kind, contents, contents_sha256, created_at) VALUES ($1, $2, $3, $4, 'x', now())`, [request.request_id, customer.customer_id, request.kind, request])
    const payment = customer.payment('failed') // Opens an alert
    await s.owner.query(`INSERT INTO site_payments (event_id, customer_id, contents, contents_sha256, at) VALUES ($1, $2, $3, 'x', now())`, [payment.event_id, customer.customer_id, payment])
    await s.owner.query('INSERT INTO site_customers (customer_id, client_id) VALUES ($1, $2)', [customer.customer_id, client])
    await s.owner.query('INSERT INTO setups (id, client_id, request_id, connection, database, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [ids.setup, client, ids.request, 'full', 'neon', 'Joe'])
    await s.owner.query(`INSERT INTO setup_steps (setup_id, step, note) VALUES ($1, 'choices', $2)`, [ids.setup, `Setup ${mark}`])
    await s.owner.query(`INSERT INTO site_deletes (delete_id, contents_sha256, request_id, at) VALUES ($1, 'x', $2, now())`, [ids.deletion, hex()])
    await s.owner.query('UPDATE site_deletes SET client_id = $2 WHERE delete_id = $1', [ids.deletion, client])
    await s.owner.query(`INSERT INTO node_events (node_id, id, type, data, at) VALUES ($1, $2, 'changed', '{}', now())`, [node, hex()])
    await s.owner.query(`INSERT INTO actions (id, person_id, node_id, request, shown, risky, loosens, expires_at) VALUES ($1, 'me', $2, $3, $4, false, false, now() + interval '1 hour')`,
      [ids.action, node, { type: 'run.stop', node_id: node, run_id: ids.run }, { title: `Stop ${mark}`, effects: [] }])
    // An open alert with an amount that nobody else has, one that was seen, and one that closed
    await s.owner.query(`INSERT INTO node_events (node_id, id, type, data, at) VALUES ($1, $2, 'limit_reached', $3, now())`,
      [node, hex(), { limit: 'usd_per_day_per_company', used: amount(client), value: 900 }])
    await plainly.post(`/api/nodes/${node}/refresh`)
    ids.alert = String((await s.owner.query(`SELECT n FROM alerts WHERE node_id = $1 AND kind = 'limit' AND what = 'usd_per_day_per_company' AND closed_at IS NULL`, [node])).rows[0].n)
    expect((await s.owner.query(`UPDATE alerts SET seen_at = now(), seen_by = $2 WHERE client_id = $1 AND kind = 'payment' AND closed_at IS NULL`, [client, `Seer ${mark}`])).rowCount).toBe(1)
    await s.owner.query(`INSERT INTO alerts (client_id, node_id, kind, level, sure, facts, since, known_at, closed_at, closed_why, seen_at, seen_by)
      VALUES ($1, $2, 'approval', 'warning', 'answered', '{"waiting": 3}', now() - interval '3 hours', now() - interval '3 hours', now() - interval '2 hours', 'not_waiting', now(), $3)`, [client, node, `Closed ${mark}`])
    made[client] = ids
  }
  // Lines about this client whose words name another one, by the name, the id and the node
  for (const name of ['Pine Dental', 'pine-dental', 'OLD-MILL-main', 'Northwind  Repairs']) {
    await addLine(s.db, { person: ME, client_id: OWN, kind: 'x.names', what: `The same as at ${name}, said here`, outcome: 'ok' })
    await addLine(s.db, { person: ME, node: { id: `${OWN}-main`, label: 'main', client_id: OWN }, kind: 'action.finished', what: 'Something', reason: `${name} asked too`, outcome: 'ok' })
  }
  await addLine(s.db, { person: ME, kind: 'x.nobody', what: 'A line of no client that names Pine Dental', outcome: 'ok' })
  await s.owner.query(`INSERT INTO notes (id, client_id, body, person) VALUES ('names', $1, 'Like Pine Dental, they close at noon', 'Joe')`, [OWN])
  await s.owner.query(`INSERT INTO problems (id, client_id, title) VALUES ('names', $1, 'Slow since Old Mill moved')`, [OWN])
  await s.owner.query(`INSERT INTO contacts (id, client_id, name, role) VALUES ('names', $1, 'Kim Lee', 'Also at Pine Dental')`, [OWN])
  await s.owner.query(`INSERT INTO calls (id, client_id, person_id, person, ended_at, notes, outcome) VALUES ('names', $1, 'me', 'Joe', now(), 'Knows Northwind Repairs', 'Fine')`, [OWN])

  const own = [...texts(await rowsOf([OWN]))].filter((text) => !/pine|old.mill|northwind/i.test(text))
  const { snapshots: _, alerts, record: lines, ...theirs } = await rowsOf(['pine-dental', 'lakeside-legal', 'northwind-repairs', 'tidy-homes', 'old-mill', 'demo-shop'])
  // Made of plain words that anybody has, such as "Standard", if this client has it too. Hashes and secrets come with the rows, which does no harm
  marks = [...texts([theirs, lines.map((l) => [l.what, l.reason]), alerts.map((a) => a.seen_by)])].filter((text) => text.length > 5 && !own.some((o) => o.includes(text)))
    .filter((text) => !['received', 'changed', 'choices', 'run.stop', 'us-central', 'us-west', 'eu-west', 'Made-up data', 'paused', 'active', 'waiting'].includes(text))
  // Not their runs: below, one is asked for at this client's own node, and then the record rightly has it
  marks = marks.filter((text) => !OTHERS.some((client) => made[client]!.run === text))
  marks.push(...OTHERS.map((client) => `$${amount(client)}`))
  marks.push(...marks.filter((text) => /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(text)).map((text) => text.replace(' ', '-').toLowerCase()))
}, 60_000)
afterAll(() => standin?.close())

/** A session of its own for each request: one that is signed out, or has left the view, tells nothing about the next. */
async function session(view: string | null) {
  const token = hex()
  await s.owner.query('INSERT INTO sessions (token_hash, person_id, call_view_client_id) VALUES ($1, $2, $3)', [sha256(token), ME.id, view])
  return Object.assign(new Browser(s.url), { cookie: `control=${token}`, hash: sha256(token) })
}

const routes = () => allRoutes({ config: s.config, db: s.db }).map((r) => ({ ...r, key: `${r.method} ${r.path}` }))
type Route = ReturnType<typeof routes>[number]
const about = (path: string) => /\/:(client|node)(\/|$)/.test(path)

/** Asks a route in each of its ways, in the call view. */
async function ask({ key, method, path }: Route, ids: Ids, view: string | null = OWN): Promise<{ answer: Answer; way: string }[]> {
  const url = path.replace(/:(\w+)/g, (_, name: string) => {
    const param = PARAMS[name]
    if (!param) throw new Error(`${key}: say in PARAMS what :${name} is`)
    return encodeURIComponent(typeof param === 'string' ? ids[param] : param.is)
  })
  const answers = []
  for (const input of INPUTS[key]?.(ids) ?? [{}]) {
    const me = await session(view)
    if (!path.startsWith('/api/calls/current')) await s.owner.query('UPDATE calls SET ended_at = now() WHERE ended_at IS NULL')
    // As if the passkey had just been used, so that the answer isn't only about that
    for (const what of [`action:${ids.action}`, `text:${ids.node}:${ids.run}`]) await s.owner.query('INSERT INTO passkey_uses (session_hash, about) VALUES ($1, $2)', [me.hash, what])
    const query = new URLSearchParams(Object.entries(input).map(([k, v]) => [k, String(v)])).toString()
    const answer = method === 'get' ? await me.get(`${url}${query && `?${query}`}`) : await me.post(url, input)
    answers.push({ answer, way: `${key} ${JSON.stringify(input)}` })
  }
  return answers
}
/** The marks of other clients in an answer, but for what the request itself held. */
const leaks = (answer: Answer) => {
  const all = `${JSON.stringify(answer.body)}\n${JSON.stringify([...answer.headers])}`.toLowerCase()
  return marks.filter((mark) => all.includes(JSON.stringify(mark).slice(1, -1).toLowerCase()))
}
const nothing = (): Ids => ({ ...made[OWN]!, ...Object.fromEntries(Object.keys(made[OWN]!).map((k) => [k, hex()])), client: 'no-client', node: 'no-node', alert: '999999' } as Ids)

describe('in the call view of one client', () => {
  test('the marks are found when the view is off, so this test can see a leak', async () => {
    expect(marks.length).toBeGreaterThan(100)
    for (const some of ['Pine Dental', 'pine-dental-main', 'Lakeside Legal', 'Dr. Lena Park', 'Note only-old-mill', 'person@only-old-mill.example', made['old-mill']!.setup, made['old-mill']!.request, 'Seer only-old-mill', 'Closed only-old-mill', '$1300.17']) expect(marks).toContain(some)
    const seen = new Set<string>()
    for (const route of routes().filter((r) => r.method === 'get')) for (const { answer } of await ask(route, made['pine-dental']!, null)) if (leaks(answer).length) seen.add(route.key)
    for (const key of ['get /api/nodes', 'get /api/clients', 'get /api/home', 'get /api/record', 'get /api/requests', 'get /api/requests/:request', 'get /api/setups', 'get /api/setups/:setup', 'get /api/alerts', 'get /api/clients/:client', 'get /api/nodes/:node']) expect(seen).toContain(key)
  })

  test('every route is refused, narrowed, or about one client, and none gives anything of another', async () => {
    const before = await rowsOf(OTHERS)
    for (const route of routes()) {
      const listed = route.rule === 'anyone' || OPEN.has(route.key) || NARROWED.has(route.key) || route.path.startsWith('/api/actions/')
      for (const client of OTHERS) {
        for (const { answer, way } of await ask(route, made[client]!)) {
          expect(answer.status, `${way}: give it an input that fits, in INPUTS`).not.toBe(422)
          expect(answer.status, way).toBeLessThan(500)
          expect(leaks(answer), way).toEqual([])
          if (about(route.path)) expect(answer, way).toMatchObject({ status: 404, body: { code: 'not_found' } })
          else if (!listed) expect(answer, way).toMatchObject({ status: 403, body: { error: 'Leave the call view first.', code: 'call_view' } })
        }
      }
    }
    expect(await rowsOf(OTHERS)).toEqual(before) // And nothing was changed
  })

  test('what is there and what isn\'t get the same answer', async () => {
    const own = made[OWN]!
    const same = async (route: Route, there: Ids, not: Ids) => {
      const [a, b] = [await ask(route, not), await ask(route, there)]
      // An answer that worked may hold times and new ids. A refusal says all it says
      const told = ({ answer }: (typeof a)[number]) => ({ status: answer.status, refusal: answer.status < 300 ? null : answer.body })
      expect(b.map(told), route.key).toEqual(a.map(told))
      for (const { answer, way } of b) expect(leaks(answer), way).toEqual([])
    }
    for (const route of routes()) {
      if (route.rule === 'anyone') continue
      const other = made['pine-dental']!
      await same(route, other, nothing())
      // This client, and in it something of another. Ways that work here aren't refused, so what they make is taken away again
      await same(route, { ...other, client: OWN, node: own.node }, { ...nothing(), client: OWN, node: own.node })
    }
  }, 60_000)

  test('its own things are there, also after all of that, and hold nothing of another', async () => {
    const own = made[OWN]!
    let worked = 0
    for (const route of routes()) {
      if (route.path.startsWith('/api/calls/current')) {
        await s.owner.query('UPDATE calls SET ended_at = now() WHERE ended_at IS NULL')
        await s.owner.query('UPDATE calls SET ended_at = NULL, outcome = NULL WHERE id = $1', [own.call])
      }
      for (const { answer, way } of await ask(route, own)) {
        expect(answer.status, way).not.toBe(422)
        expect(answer.status, way).toBeLessThan(500)
        expect(leaks(answer), way).toEqual([])
        if (route.method === 'get' && (about(route.path) || NARROWED.has(route.key))) expect(answer.status, way).toBe(200)
        if (answer.status === 200) worked++
      }
    }
    expect(worked).toBeGreaterThan(40)
  }, 60_000)

  test('alerts: only its own are listed, counted and marked', async () => {
    const [inside, outside] = [await session(OWN), await session(null)]
    const get = async (query = '') => (await inside.get(`/api/alerts${query}`)).body
    const all = await get()
    const own = (await s.owner.query('SELECT n, closed_at FROM alerts WHERE client_id = $1', [OWN])).rows
    const ids = (alerts: any[]) => alerts.map((a) => a.id ?? a.n).sort((a, b) => a - b)
    expect(ids(all.open)).toEqual(ids(own.filter((a) => !a.closed_at)))
    expect(ids(all.closed)).toEqual(ids(own.filter((a) => a.closed_at)))
    expect(all.open.length).toBeGreaterThan(1)
    expect(all.closed.length).toBeGreaterThan(0)
    expect(all.open_total).toBe(all.open.length)
    expect((await outside.get('/api/alerts')).body.open_total).toBeGreaterThan(all.open_total + 5)
    // Asked for another's, it's as for one that isn't there
    expect(await get('?client=pine-dental')).toEqual(await get('?client=no-client'))
    expect((await get('?client=pine-dental')).open_total).toBe(0)
    expect(await get('?node=pine-dental-main')).toEqual(await get('?node=no-node'))

    // Open, seen and closed ones of others, at this client's address and at theirs
    const before = await rowsOf([OWN, ...OTHERS])
    const none = await inside.post(`/api/clients/${OWN}/alerts/999999/seen`)
    expect(none).toMatchObject({ status: 404, body: { code: 'not_found' } })
    const others = before.alerts.filter((a) => a.client_id !== OWN)
    expect(others.some((a) => !a.closed_at && !a.seen_at) && others.some((a) => !a.closed_at && a.seen_at) && others.some((a) => a.closed_at)).toBe(true)
    for (const { n, client_id } of others) {
      expect(await inside.post(`/api/clients/${OWN}/alerts/${n}/seen`)).toMatchObject({ status: 404, body: none.body })
      expect(await inside.post(`/api/clients/${client_id}/alerts/${n}/seen`)).toMatchObject({ status: 404, body: { error: 'There is no such client.' } })
    }
    expect(await rowsOf([OWN, ...OTHERS])).toEqual(before) // Also no line in the record
  })

  test('alerts: a look in the view works out no other client\'s, and waits for none', async () => {
    const [inside, outside] = [await session(OWN), await session(null)]
    // A look would close this one: the site said nothing about a payment of this client
    const { rows: [{ n }] } = await s.owner.query(
      `INSERT INTO alerts (client_id, kind, level, sure, facts, since, known_at) VALUES ('tidy-homes', 'payment', 'bad', 'site', '{"real": true}', now(), now()) RETURNING n`)
    const open = async () => (await s.owner.query('SELECT closed_at FROM alerts WHERE n = $1', [n])).rows[0].closed_at === null
    // Somebody is working on another client's node, so a look at everything can't check it
    const held = await s.owner.connect()
    try {
      await held.query('BEGIN')
      await held.query(`INSERT INTO alert_turns (subject) VALUES ('node pine-dental-main') ON CONFLICT (subject) DO UPDATE SET subject = excluded.subject`)
      expect((await inside.get('/api/alerts')).body.unchecked).toEqual([])
      expect(await open()).toBe(true)
      expect((await outside.get('/api/alerts')).body.unchecked).toMatchObject([{ client_id: 'pine-dental' }])
      expect(await open()).toBe(false)
    } finally {
      await held.query('ROLLBACK')
      held.release()
    }
  })

  test('what somebody typed here that names another client is left out, and is back afterwards', async () => {
    const [inside, outside] = [await session(OWN), await session(null)]
    const get = async (who: Browser) => {
      const lines = (await who.get(`/api/record?client=${OWN}&limit=200`)).body.lines
      const { notes, problems, contacts, calls } = (await who.get(`/api/clients/${OWN}`)).body
      const { timeline } = (await who.get(`/api/nodes/${OWN}-main/overview`)).body
      return JSON.stringify([lines, notes, problems, contacts, calls, timeline])
    }
    for (const words of ['said here', 'asked too', 'close at noon', 'Slow since', 'Kim Lee', 'Knows Northwind']) {
      expect(await get(outside), words).toContain(words)
      expect(await get(inside), words).not.toContain(words)
    }
    // Its own words stay, also its own name
    await addLine(s.db, { person: ME, client_id: OWN, kind: 'x.own', what: 'Harbor Books: pine shelves, an old saw mill', outcome: 'ok' })
    expect(await get(inside)).toContain('pine shelves')
  })

  test('no count of changes at other clients is told', async () => {
    await s.owner.query(`INSERT INTO actions (id, person_id, node_id, request, shown, risky, loosens, state, expires_at, confirmed_at)
      SELECT 'count-' || i, 'me', 'old-mill-main', '{"type": "agent.pause"}', '{}', false, false, 'done', now(), now() FROM generate_series(1, 7) i`)
    const { agents } = (await (await session(OWN)).get(`/api/nodes/${OWN}-main/agents`)).body
    const action = { type: 'agent.pause', node_id: `${OWN}-main`, agent: agents.find((a: any) => !a.paused).name }
    expect((await (await session(OWN)).post('/api/actions/preview', { action })).body.passkey_why).toBe('You made many changes in the last 10 minutes, so each further one needs your passkey')
    expect((await (await session(null)).post('/api/actions/preview', { action })).body.passkey_why).toMatch(/^You made \d+ changes/)
  })

  test('somebody else\'s sign-in doesn\'t end a view whose session ran out', async () => {
    const mine = await session(OWN)
    await s.owner.query(`UPDATE sessions SET last_used_at = now() - interval '31 minutes' WHERE token_hash = $1`, [mine.hash])
    const { startSession } = await import('../../src/server/sessions.ts')
    const { rows: [other] } = await s.owner.query(`INSERT INTO people (id, name, role) VALUES ('somebody', 'Somebody', 'viewer') RETURNING id`)
    const res = { cookie: () => {} } as any
    expect(await startSession(s.db, s.config, res, other.id)).toBeNull()
    await s.owner.query('DELETE FROM sessions WHERE person_id = $1 AND token_hash <> $2', [ME.id, mine.hash])
    expect(await startSession(s.db, s.config, res, ME.id)).toBe(OWN)
  })
})
