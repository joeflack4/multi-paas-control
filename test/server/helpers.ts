import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import express, { type Request, type Response } from 'express'
import { afterAll } from 'vitest'
import type { PasskeyFor, Role } from '../../src/shared/api.ts'
import { sha256, verifyPass, type PassClaims } from '../../src/shared/pass.ts'
import { createApp, type AppOptions } from '../../src/server/app.ts'
import { readConfig } from '../../src/server/config.ts'
import { connect, type Db } from '../../src/server/db.ts'
import type { IntakeOptions } from '../../src/server/intake.ts'
import { makeNodeKey } from '../../src/server/keys.ts'
import { createDatabase, migrate } from '../../src/server/migrate.ts'
import { passkeyAbout } from '../../src/server/sessions.ts'

export const ORIGIN = 'http://localhost:4300'
const cleanUp: (() => Promise<unknown>)[] = []
/** Closes what was opened. By itself at the end of a file; a file that opens much calls it after each test, or Postgres runs out of connections. */
export const closeAll = async () => { for (const work of cleanUp.splice(0).reverse()) await work() }
afterAll(closeAll)

/** A database of its own for a test file, with both users. */
export async function database() {
  const url = new URL(process.env.TEST_DATABASE_URL!)
  const name = `test_${randomBytes(6).toString('hex')}`
  const admin = connect(url.href)
  url.pathname = `/${name}`
  await createDatabase(url.href)
  await migrate(url.href)
  const app = new URL(url)
  app.username = 'control_app'
  const narrow = new URL(url)
  narrow.username = 'control_intake'
  const owner = connect(url.href)
  const db = connect(app.href)
  const intakeDb = connect(narrow.href)
  cleanUp.push(async () => {
    await Promise.all([db.end(), owner.end(), intakeDb.end()])
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`)
    await admin.end()
  })
  return { db, owner, intakeDb, appUrl: app.href, intakeUrl: narrow.href, ownerUrl: url.href }
}

export const testConfig = (env: Record<string, string> = {}) => readConfig({
  CONTROL_DEV: '1', CONTROL_ORIGIN: ORIGIN, CONTROL_DATABASE_URL: 'unused', CONTROL_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), ...env,
})

/** As it must be set outside development. */
export const onlineConfig = (env: Record<string, string> = {}) => testConfig({
  CONTROL_DEV: '0', CONTROL_PART: 'app', CONTROL_ORIGIN: 'https://control.example.com', CONTROL_DATABASE_URL: 'postgresql://control_app@db.example.com/control?sslmode=verify-full', CONTROL_TRUSTED_PROXIES: '1', ...env,
})

export async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  cleanUp.push(() => new Promise((done) => { server.close(done); server.closeAllConnections() }))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

export type Answer = { status: number; body: any; headers: Headers }
/** A browser with a cookie, that may lie about where it is. */
export class Browser {
  cookie = ''
  constructor(readonly url: string) {}
  async send(method: string, path: string, body?: unknown, headers: Record<string, string | undefined> = {}): Promise<Answer> {
    const all = { origin: ORIGIN, 'x-control': '1', 'content-type': 'application/json', cookie: this.cookie, ...headers }
    const response = await fetch(this.url + path, {
      method, redirect: 'manual', headers: Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => !!e[1])),
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    for (const line of response.headers.getSetCookie()) this.cookie = line.split(';')[0]!
    const text = await response.text()
    return { status: response.status, headers: response.headers, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text }
  }
  get = (path: string) => this.send('GET', path)
  post = (path: string, body: unknown = {}, headers?: Record<string, string | undefined>) => this.send('POST', path, body, headers)
}

export async function server({ intake, ...options }: Partial<Omit<AppOptions, 'intake'>> & { intake?: Partial<IntakeOptions> } = {}) {
  const dbs = await database()
  const config = options.config ?? testConfig()
  const url = await listen(createApp({ config, db: dbs.db, intake: { db: dbs.intakeDb, ...intake }, ...options }))
  const signedIn = async (role: Role, rights: { may_read_text?: boolean; may_decide?: boolean; name?: string } = {}) => {
    const id = randomBytes(16).toString('hex')
    const token = randomBytes(32).toString('base64url')
    await dbs.owner.query('INSERT INTO people (id, name, role, may_read_text, may_decide) VALUES ($1, $2, $3, $4, $5)', [id, rights.name ?? `Test ${role}`, role, !!rights.may_read_text, !!rights.may_decide])
    await dbs.owner.query('INSERT INTO sessions (token_hash, person_id) VALUES ($1, $2)', [sha256(token), id])
    return Object.assign(new Browser(url), { cookie: `${config.dev ? 'control' : '__Host-control'}=${token}`, id, hash: sha256(token) })
  }
  return { ...dbs, config, url, signedIn, stranger: () => new Browser(url) }
}

/** As if the passkey had just been used for this action, or this look at text. */
export const passkeyUsed = (owner: Db, hash: string, what: PasskeyFor, ago = '0') =>
  owner.query('INSERT INTO passkey_uses (session_hash, about, at) VALUES ($1, $2, now() - $3::interval)', [hash, passkeyAbout(what), ago])

export const record = async (db: Db) => (await db.query('SELECT * FROM record ORDER BY n')).rows

// --- A node

export const at = () => new Date().toISOString()
export const RUN = 'a'.repeat(32)
export const status = (more: Record<string, unknown> = {}) => ({
  protocol: 1, node: 'shop-main', version: '1.0', commit: null, started_at: at(), deployed_at: null, now: at(), services: [{ name: 'app', kind: 'web', health: 'healthy', detail: null }],
  connection: { mode: 'full', text: true, decisions: true, since: null, by: null },
  can: ['agents', 'limits', 'runs', 'metrics', 'changes', 'check', 'text', 'stop', 'decide', 'retry', 'pause', 'tools', 'set_limits'],
  pauses: [], counts: { running: 1, waiting: 0, runs_24h: 8, failed_24h: 0, oldest_waiting_at: null }, today: { usd: 1, usd_limit: 10 }, model: 'm', ...more,
})
export const run = (more: Record<string, unknown> = {}) => ({
  id: RUN, org_id: 'o', user_id: 'u', agent: 'support', agent_version: '1', model: 'm', status: 'running', reason_code: null, outcome: null, confirmed: null, stopping: false, waiting_for: null,
  model_calls: 1, tokens_in: 1, tokens_out: 1, cost_usd: 0.1, created_at: at(), updated_at: at(), ended_at: null, request_id: 'r', message_chars: 5, answer_chars: null, tools: {},
  approval: null, steps: [], retry: { ok: false, why: null }, ...more,
})
export const agents = () => ({
  agents: [{
    name: 'support', version: '1', paused: false, tools: [
      { name: 'refund', title: 'Refund', changes: true, file_mode: 'on', mode: 'ask' },
      { name: 'mail', title: 'Mail', changes: true, file_mode: 'ask', mode: 'ask' },
    ],
  }],
})
export const limits = () => ({ limits: [{ name: 'usd_per_day', value: 10, file_value: 20, ceiling: 50, used: 6 }] })

export interface Seen { method: string; path: string; body: any; claims: PassClaims }
type Answers = Record<string, unknown>
/** A small node that checks passes. `answers` by "METHOD /path" without the query: a value, or a function that answers itself. */
export async function fakeNode(owner: Db, encryptionKey: Buffer, id = 'shop-main') {
  const seen: Seen[] = []
  const answers: Answers = {}
  const keys: Record<string, string> = {}
  const app = express()
  app.use(express.raw({ type: () => true }))
  app.use(async (req: Request, res: Response) => {
    const path = req.url.replace(`/${id}`, '')
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    const use = path.endsWith('/text') ? 'text' : req.method === 'GET' ? 'read' : 'change'
    const claims = verifyPass({ token: (req.get('authorization') ?? '').slice(7), keys, iss: 'multipaas-control', aud: id, use, method: req.method, path, body })
    if (!claims) return void res.status(401).json({ error: 'no', code: 'wrong_pass' })
    const json = body.length ? JSON.parse(body.toString()) : undefined
    seen.push({ method: req.method, path, body: json, claims })
    const answer = answers[`${req.method} ${path.replace('/control/v1', '').split('?')[0]}`]
    if (typeof answer === 'function') return void (await answer(req, res, json))
    if (answer === undefined && req.method !== 'GET') return void res.json({ ok: true, action_id: json.action_id, result: {} })
    if (answer === undefined) return void res.status(404).json({ error: 'no', code: 'not_found' })
    res.json(answer)
  })
  const url = `${await listen(app)}/${id}`
  await owner.query(`INSERT INTO clients (id, name) VALUES ('shop', 'Test Shop') ON CONFLICT DO NOTHING`)
  await owner.query(`INSERT INTO nodes (id, client_id, label, environment, base_url, database) VALUES ($1, 'shop', 'main', 'test', $2, 'Test')`, [id, url])
  const { kid, public_key } = await makeNodeKey(owner, encryptionKey, id)
  keys[kid] = public_key
  Object.assign(answers, { 'GET /status': status({ node: id }), [`GET /runs/${RUN}`]: run(), 'GET /agents': agents(), 'GET /limits': limits() })
  return { id, url, seen, answers, changes: () => seen.filter((s) => s.claims.use === 'change') }
}
export const refuse = (code: number, name: string) => (_req: Request, res: Response) => { res.status(code).json({ error: 'words of the node', code: name }) }

// --- A passkey in software

function cbor(value: unknown): Buffer {
  const head = (type: number, n: number) => (n < 24 ? Buffer.from([type << 5 | n]) : n < 256 ? Buffer.from([type << 5 | 24, n]) : Buffer.from([type << 5 | 25, n >> 8, n & 255]))
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)])
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value])
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])])
  throw new Error('not needed here')
}
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest()

export class Passkey {
  readonly id = randomBytes(16)
  counter = 0
  private keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  constructor(private lies: { origin?: string; rpId?: string; verified?: boolean } = {}) {}

  private clientData = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin: this.lies.origin ?? ORIGIN, crossOrigin: false }))
  private authData(attested = Buffer.alloc(0)) {
    const flags = 1 | (this.lies.verified === false ? 0 : 4) | (attested.length ? 64 : 0)
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(++this.counter)
    return Buffer.concat([hash(this.lies.rpId ?? 'localhost'), Buffer.from([flags]), counter, attested])
  }
  private wrap = (response: Record<string, unknown>) => ({ id: this.id.toString('base64url'), rawId: this.id.toString('base64url'), type: 'public-key', clientExtensionResults: {}, response })

  create({ challenge }: { challenge: string }) {
    const { x, y } = this.keys.publicKey.export({ format: 'jwk' })
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, 'base64url')], [-3, Buffer.from(y!, 'base64url')]]))
    const authData = this.authData(Buffer.concat([Buffer.alloc(16), Buffer.from([0, 16]), this.id, cose]))
    const attestation = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))
    return this.wrap({ clientDataJSON: this.clientData('webauthn.create', challenge).toString('base64url'), attestationObject: attestation.toString('base64url'), transports: ['internal'] })
  }
  get({ challenge }: { challenge: string }) {
    const clientData = this.clientData('webauthn.get', challenge)
    const authData = this.authData()
    const signature = sign('sha256', Buffer.concat([authData, hash(clientData)]), this.keys.privateKey)
    return this.wrap({ clientDataJSON: clientData.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: signature.toString('base64url') })
  }
}
