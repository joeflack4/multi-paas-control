/** Made-up nodes on one port, at /<node id>/control/v1/. Test helpers, only if asked for, are at /_test/<node id>/, without a pass. */
import { readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import express, { type ErrorRequestHandler, type Response } from 'express'
import { z } from 'zod'
import { ConnectionMode, EventType, NodeEvents, ReasonCode } from '../shared/node-protocol.ts'
import { NODE_IDS, makeNode, makeRun, newestFirst, step } from './data.ts'
import { eventKeys, publicKeys, sender, type EventKey, type Sending } from './events.ts'
import { ROUTES, advance, emit, end, fail, newNode, ok, record, watchLimits, type Answer, type Node } from './node.ts'
import { checkPass } from './pass.ts'

/** `{"<node id>": {"<kid>": "<public key, base64url>"}}` */
export type Keys = Record<string, Record<string, string>>

export interface StandinOptions {
  /** 0 picks a free one. */
  port: number
  /** Where to listen. Only this computer if left out. */
  host?: string
  /** `/_test/`, which needs no pass. Off unless asked for. */
  testHelpers?: boolean
  /** The keys, or the path of a JSON file with them, which is read again when it changes. */
  keys: Keys | string | (() => Keys)
  /** Milliseconds. */
  now?: () => number
  /** How long the sleeping node takes to wake. */
  wakeMs?: number
  /** Added to every made-up text, so that a test can look for it. */
  textMark?: string
  /** Send events to Control. Off if left out. */
  events?: Sending
  /** Where the keys for events are kept. Without it they are new each time. */
  eventKeyDir?: string
  /** The keys for events, when nothing on disk lasts. Used instead of the folder. */
  eventKeys?: Map<string, EventKey>
}

const SLEEPER = 'tidy-homes-main'
export const MADE_UP = 'Made-up data. These are the demo nodes of MultiPaaS Control: no real client, person or node is behind them.'
const Keys = z.record(z.string(), z.record(z.string(), z.string()))

function keyFile(path: string): () => Keys {
  let seen = '', keys: Keys = {}
  return () => {
    try {
      const { mtimeMs, size, ino } = statSync(path)
      const stamp = `${mtimeMs} ${size} ${ino}`
      if (stamp !== seen) {
        keys = Keys.parse(JSON.parse(readFileSync(path, 'utf8')))
        seen = stamp
      }
    } catch (error) {
      // A half-written file keeps the last keys
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { keys = {}; seen = '' }
    }
    return keys
  }
}

interface Running { node: Node; down: 'drop' | '503' | null; slow: number; lastAnswer: number; awake: Promise<unknown> | null }

const Helpers = {
  connection: z.strictObject({ mode: ConnectionMode, text: z.boolean().optional(), decisions: z.boolean().optional() }),
  down: z.strictObject({ mode: z.enum(['drop', '503']).nullable() }),
  slow: z.strictObject({ ms: z.number().int().min(0).max(120_000) }),
  reset: z.strictObject({}),
  fail: z.strictObject({ reason_code: ReasonCode.optional(), agent: z.string().optional(), run: z.string().optional() }),
  event: z.strictObject({ type: EventType, data: NodeEvents.shape.events.element.shape.data.default({}) }),
}

export async function startStandin({ port, host = '127.0.0.1', testHelpers = false, keys, now = Date.now, wakeMs = 6000, textMark, events, eventKeyDir, eventKeys: given }: StandinOptions) {
  const allKeys = typeof keys === 'string' ? keyFile(keys) : typeof keys === 'function' ? keys : () => keys
  const signing = given ?? eventKeys(NODE_IDS, eventKeyDir)
  const closed = new AbortController()
  const senders = new Map(events ? NODE_IDS.map((id) => [id, sender(id, signing.get(id)!, events, now, closed.signal)]) : [])
  const fresh = (id: string): Running => {
    const at = now()
    return { node: newNode(makeNode(id, at, textMark), at, senders.get(id)?.push), down: null, slow: 0, lastAnswer: -Infinity, awake: null }
  }
  const nodes = new Map(NODE_IDS.map((id) => [id, fresh(id)]))
  const used = new Map<string, number>() // jti of each node, and when its pass ends

  const app = express()
  app.disable('x-powered-by')
  app.disable('etag')
  app.use(express.raw({ type: () => true, limit: '64kb', inflate: false }))
  const send = (res: Response, { status, body }: Answer) => res.status(status).set('Cache-Control', 'no-store').json(body)
  const notFound = () => fail('not_found', 'Not found')
  const parse = (body: Buffer): unknown => {
    try { return JSON.parse(body.toString('utf8')) } catch { return undefined }
  }

  function helper(path: string, req: IncomingMessage, body: Buffer): Answer {
    // Only for this computer, and not for a web page that is open on it
    const host = req.headers.host?.replace(/:\d+$/, '')
    if ((host !== '127.0.0.1' && host !== 'localhost') || req.headers.origin !== undefined) return notFound()
    const [, id, what] = /^\/_test\/([a-z0-9-]+)\/([a-z]+)$/.exec(path) ?? []
    const running = nodes.get(id ?? '')
    if (!running || req.method !== 'POST' || !what || !Object.hasOwn(Helpers, what)) return notFound()
    const given = body.length ? parse(body) : {}
    const bad = fail('invalid', 'The request is not valid')
    const { node } = running
    const at = now()
    advance(node, at)
    if (what === 'connection') {
      const { data } = Helpers.connection.safeParse(given)
      if (!data) return bad
      const before = node.data.connection.mode
      node.data.connection = { mode: data.mode, text: data.text ?? node.data.connection.text, decisions: data.decisions ?? node.data.connection.decisions, since: at, by: 'user_201' }
      record(node, at, 'connection', { by: 'user_201', via: 'client' }, 'Changed the connection', { before, after: data.mode })
      if (data.mode !== 'off') emit(node, 'connection_changed', at, { mode: data.mode })
      else if (before !== 'off') {
        // One last word, and nothing after it
        senders.get(id!)?.drop()
        emit(node, 'connection_changed', at, { mode: data.mode }, true)
      }
    } else if (what === 'down') {
      const { data } = Helpers.down.safeParse(given)
      if (!data) return bad
      running.down = data.mode
    } else if (what === 'slow') {
      const { data } = Helpers.slow.safeParse(given)
      if (!data) return bad
      running.slow = data.ms
    } else if (what === 'reset') {
      if (!Helpers.reset.safeParse(given).success) return bad
      senders.get(id!)?.drop()
      nodes.set(id!, fresh(id!))
    } else if (what === 'event') {
      const { data } = Helpers.event.safeParse(given)
      if (!data) return bad
      // `sent` is false if the client switched the connection off, or sending is off
      return ok({ sent: emit(node, data.type, at, data.data) && node.send !== undefined })
    } else {
      const { data } = Helpers.fail.safeParse(given)
      if (!data) return bad
      const code = data.reason_code ?? 'other'
      if (data.run === undefined) {
        // A paused agent's new run ends at once, whatever was asked for
        const held = (name: string) => node.data.pauses.some((p) => p.agent === null || p.agent === name)
        const agent = data.agent ?? (node.data.agents.find((a) => !held(a.name)) ?? node.data.agents[0]!).name
        const run = makeRun(node.data, at - 30_000, held(agent) ? 'paused' : code, agent)
        node.data.runs.push(run)
        node.data.runs.sort(newestFirst)
        if (run.status === 'failed') emit(node, 'run_failed', at, { run: run.id, agent: run.agent, reason_code: code })
        watchLimits(node, at)
        return ok({ id: run.id })
      }
      const run = node.data.runs.find((r) => r.id === data.run)
      if (!run) return notFound()
      if (run.status !== 'running' && run.status !== 'waiting_for_approval') return fail('wrong_state', 'The run has already ended')
      run.steps.push(step(at, 'other', { error: true, outcome: code }))
      end(node, run, at, 'failed', code, 'Made to fail by a test')
      return ok({ id: run.id })
    }
    return ok({ ok: true })
  }

  app.use(async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    res.set({ 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' })
    if (req.method === 'GET' && req.path === '/') return res.type('text/plain').send(`${MADE_UP}\n`)
    if (req.method === 'GET' && req.path === '/robots.txt') return res.type('text/plain').send('User-agent: *\nDisallow: /\n')
    if (testHelpers && req.originalUrl.startsWith('/_test/')) return send(res, helper(req.originalUrl, req, raw))
    const [, id, path] = /^\/([a-z0-9-]+)(\/control\/.*)$/.exec(req.originalUrl) ?? []
    const running = nodes.get(id ?? '')
    if (!id || !path || !running) return send(res, notFound())
    if (running.down === 'drop') return req.socket.destroy()
    if (running.down === '503') return res.status(503).type('text').send('Service unavailable')

    if (id === SLEEPER && !running.awake && now() - running.lastAnswer > 60_000) {
      running.awake = sleep(wakeMs, undefined, { ref: false }).then(() => { running.lastAnswer = now(); running.awake = null })
    }
    await running.awake
    if (running.slow) await sleep(running.slow, undefined, { ref: false })
    running.lastAnswer = now()

    const { node } = running
    const nodeKeys = allKeys()[id]
    if (!nodeKeys || Object.keys(nodeKeys).length === 0) return send(res, notFound())

    const at = now()
    const mark = path.indexOf('?')
    const pathname = mark < 0 ? path : path.slice(0, mark)
    let params: string[] = []
    const route = ROUTES.find((r) => {
      const match = r.method === req.method && r.pattern.exec(pathname)
      if (match) params = match.slice(1)
      return match
    })
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
    const claims = checkPass({ token, keys: nodeKeys, aud: id, use: route?.use, method: req.method, path, body: raw, now: at / 1000 })
    const wrong = fail('wrong_pass', 'The pass is not accepted')
    if (!claims) return send(res, wrong)
    if (claims.use !== 'read') {
      for (const [jti, ends] of used) if (ends <= at / 1000) used.delete(jti)
      const jti = `${id} ${claims.jti}`
      if (used.has(jti)) return send(res, wrong)
      used.set(jti, claims.exp)
    }

    const { connection, can } = node.data
    if (connection.mode === 'off') return send(res, fail('switched_off', 'The client has switched the connection off', { since: connection.since === null ? null : new Date(connection.since).toISOString() }))
    if (!route) return send(res, fail('unsupported', 'This node’s version does not have this'))
    if (route.can && !can.includes(route.can)) return send(res, fail('unsupported', 'This node’s version does not have this'))
    if (route.use === 'change' && connection.mode === 'read') return send(res, fail('changes_off', 'The client allows reading only'))
    if (route.use === 'text' && !connection.text) return send(res, fail('text_off', 'The client does not allow reading text'))

    advance(node, at)
    const body = raw.length ? parse(raw) : undefined
    const answer = route.run(node, { params, query: new URLSearchParams(mark < 0 ? '' : path.slice(mark)), body, sent: `${req.method} ${path}\n${raw.toString('base64')}`, claims, now: at })
    watchLimits(node, at)
    return send(res, answer)
  })
  // A body that could not be read, or a fault here. Nothing of the request goes into the answer
  const broken: ErrorRequestHandler = (error: Error & { status?: number }, _req, res, _next) => {
    if (error.status && error.status < 500) return void send(res, fail('invalid', 'The request is not valid'))
    console.error(error.stack)
    send(res, fail('node_fault', 'The made-up node failed'))
  }
  app.use(broken)

  const server = createServer(app)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  const address = server.address() as { port: number }
  // A node is awake when something happens on it, so runs end and are reported without being asked
  const clock = events && setInterval(() => { for (const { node } of nodes.values()) advance(node, now()) }, 500)
  clock?.unref()
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    /** The public halves of the nodes' own keys, by node and kid. */
    eventKeys: publicKeys(signing),
    close: () => new Promise<void>((resolve) => {
      clearInterval(clock)
      closed.abort()
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
