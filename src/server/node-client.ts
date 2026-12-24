/** Asks a node. The rules are in docs/node-protocol.md. Nothing that a node says is trusted before its schema has checked it. */
import http from 'node:http'
import https from 'node:https'
import type { z } from 'zod'
import { ErrorCode, NodeError } from '../shared/node-protocol.ts'
import { CONTROL, signPass } from '../shared/pass.ts'
import { BadAddress, guardedLookup, nodeUrl, resolve, type Resolve } from './addresses.ts'
import { withoutReordering } from '../shared/checks.ts'
import { NODE } from './caps.ts'
import type { Db } from './db.ts'
import { signingKey } from './keys.ts'

export type NodeProblem = z.infer<typeof ErrorCode> | 'unreachable' | 'bad_answer'
/**
 * `sure`: whether a change certainly didn't happen. It's false when the request may have arrived and no clear answer came back.
 * `unreachable` with `sure` means that nothing was sent.
 */
export type NodeAnswer<T> = { ok: true; value: T } | { ok: false; code: NodeProblem; sure: boolean; since: string | null; /** How far the node's clock is ahead of ours, from its `Date` header */ skewMs?: number
  /** We stopped waiting early, for a time limit of our own. Says nothing about the node. */ cutShort?: true
  /** Another node answered. */ other?: true }

export interface NodeRequest<S extends z.ZodType> {
  node: { id: string; base_url: string }
  person: { id: string; name: string }
  use: 'read' | 'text' | 'change'
  method: 'GET' | 'POST' | 'PUT'
  path: string // From /control/v1/, with the query
  body?: unknown
  reason?: string
  schema: S
  /** The answer has to be there by then, in milliseconds. See `within`. */
  until?: number
}

export interface NodeClientOptions {
  db: Db; encryptionKey: Buffer; dev: boolean
  timeoutMs?: number; find?: Resolve // For tests
}
export type NodeClient = ReturnType<typeof nodeClient>

export function nodeClient({ db, encryptionKey, dev, timeoutMs = NODE.questionMs, find = resolve }: NodeClientOptions) {
  return async function ask<S extends z.ZodType>({ node, person, use, method, path, body, reason, schema, until = Infinity }: NodeRequest<S>): Promise<NodeAnswer<z.output<S>>> {
    const left = until - Date.now()
    if (left <= 0) return { ok: false, code: 'unreachable', sure: true, since: null, cutShort: true }
    const text = body === undefined ? '' : JSON.stringify(body)
    const { kid, key } = await signingKey(db, encryptionKey, node.id)
    const pass = signPass({ key, kid, iss: CONTROL, aud: node.id, sub: person.id, name: person.name, use, method, path, body: text, ...(reason === undefined ? {} : { reason }) })
    const answer = await send({ baseUrl: node.base_url, dev, timeoutMs: Math.min(timeoutMs, left), find, method, path, text, pass })
    if (!answer.ok) return { ok: false, code: answer.tooMuch ? 'bad_answer' : 'unreachable', sure: !answer.sent, since: null, ...(answer.late && left < timeoutMs ? { cutShort: true } : {}) }

    let json: unknown
    try { if (depth(answer.body) <= NODE.answerDepth) json = JSON.parse(withoutReordering(answer.body)) } catch { /* Stays undefined, and no schema takes that */ }
    if (answer.status === 200) {
      const { success, data } = schema.safeParse(json)
      return success ? { ok: true, value: data } : { ok: false, code: 'bad_answer', sure: false, since: null }
    }
    // A clear no counts only with the status and code that belong together
    const error = NodeError.safeParse(json).data
    const code = ErrorCode.safeParse(error?.code).data
    const skew = Date.parse(answer.date ?? '') - Date.now()
    // A fault in the middle of a change says nothing about how far it came
    if (code && STATUS[code] === answer.status) return { ok: false, code, sure: code !== 'node_fault', since: error?.since ?? null, ...(code === 'wrong_pass' && Math.abs(skew) > 5000 ? { skewMs: skew } : {}) }
    return { ok: false, code: answer.status >= 500 ? 'unreachable' : 'bad_answer', sure: false, since: null }
  }
}

/** One time limit for everything that is asked through what comes back. */
export const within = (ask: NodeClient, ms: number): NodeClient => {
  const until = Date.now() + ms
  return (request) => ask({ ...request, until })
}

/** How deep lists and objects lie in each other. Very deep ones can be read, and then break whatever writes them again. */
function depth(json: string): number {
  let now = 0, most = 0
  for (const [mark] of json.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}]/gs)) {
    if (mark === '[' || mark === '{') most = Math.max(most, ++now)
    else if (mark === ']' || mark === '}') now--
  }
  return most
}

const STATUS: Record<z.infer<typeof ErrorCode>, number> = {
  wrong_pass: 401, switched_off: 403, changes_off: 403, text_off: 403, decisions_off: 403, not_found: 404, unsupported: 404, changed: 409, maybe_done: 409,
  wrong_state: 409, paused: 409, paused_by_client: 403, node_fault: 503,
  looser: 422, above_ceiling: 422, invalid: 422, too_many: 429,
}

type Sent = { ok: true; status: number; body: string; date: string | undefined } | { ok: false; sent: boolean; tooMuch?: boolean; late?: boolean }
interface Send { baseUrl: string; dev: boolean; timeoutMs: number; find: Resolve; method: string; path: string; text: string; pass: string }

/** One request on its own connection. Doesn't follow redirects: a 3xx is an answer like any other, and not a good one. */
function send({ baseUrl, dev, timeoutMs, find, method, path, text, pass }: Send): Promise<Sent> {
  return new Promise((done) => {
    let sent = false
    let place: ReturnType<typeof nodeUrl>
    try { place = nodeUrl(baseUrl, dev) } catch { return done({ ok: false, sent }) }
    const { url, allowed } = place
    const secure = url.protocol === 'https:'
    const request = (secure ? https : http).request({
      host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, method, path: url.pathname.replace(/\/$/, '') + path,
      agent: false, lookup: guardedLookup(allowed, find), ...(secure ? { rejectUnauthorized: true } : {}),
      headers: {
        host: url.host, authorization: `Bearer ${pass}`, accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': 'multipaas-control', connection: 'close',
        ...(text ? { 'content-type': 'application/json' } : {}), ...(method === 'GET' ? {} : { 'content-length': Buffer.byteLength(text) }),
      },
    })
    const end = (result: Sent) => { clearTimeout(timer); done(result); request.destroy() }
    const fail = (why: { tooMuch?: true; late?: true } = {}) => end({ ok: false, sent, ...why })
    const timer = setTimeout(() => fail({ late: true }), timeoutMs)
    request.on('socket', (socket) => {
      socket.once('connect', () => {
        // Looked at once more, on the open connection and before anything is sent
        if (!allowed(socket.remoteAddress ?? '')) return void request.destroy(new BadAddress())
        if (!secure) sent = true
      })
      socket.once('secureConnect', () => { sent = true })
    })
    request.on('error', () => fail())
    request.on('response', (response) => {
      const parts: Buffer[] = []
      let size = 0
      response.on('data', (part: Buffer) => {
        size += part.length
        if (size > NODE.answerBytes) return fail({ tooMuch: true })
        parts.push(part)
      })
      response.on('error', () => fail())
      response.on('aborted', () => fail())
      response.on('end', () => { if (response.complete) end({ ok: true, status: response.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8'), date: response.headers.date }) })
    })
    request.end(text)
  })
}
