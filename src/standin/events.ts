/** Sending events to Control: a key pair for each node, a few tries, then they are dropped. Nothing waits for this. */
import { createPrivateKey, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { NodeEvents } from '../shared/node-protocol.ts'
import { publicText, signPass } from '../shared/pass.ts'

export type Event = NodeEvents['events'][number]
export interface EventKey { kid: string; key: KeyObject }

/** With a folder, the keys last over restarts, and the public halves are written for Control to read. */
export function eventKeys(ids: string[], dir?: string): Map<string, EventKey> {
  const kept = dir ? join(dir, 'standin-event-private.json') : undefined
  const old: Record<string, { kid: string; pem: string }> = kept && existsSync(kept) ? JSON.parse(readFileSync(kept, 'utf8')) : {}
  const keys = new Map(ids.map((id) => {
    const found = old[id]
    return [id, found ? { kid: found.kid, key: createPrivateKey(found.pem) } : { kid: `ev_${randomBytes(4).toString('hex')}`, key: generateKeyPairSync('ed25519').privateKey }] as const
  }))
  if (dir) {
    mkdirSync(dir, { recursive: true })
    // Renamed into place, so that nobody reads half a file
    const write = (file: string, value: unknown, mode: number) => {
      writeFileSync(`${file}.new`, `${JSON.stringify(value, null, 1)}\n`, { mode })
      renameSync(`${file}.new`, file)
    }
    write(kept!, Object.fromEntries([...keys].map(([id, k]) => [id, { kid: k.kid, pem: k.key.export({ format: 'pem', type: 'pkcs8' }) }])), 0o600)
    write(join(dir, 'standin-event-keys.json'), publicKeys(keys), 0o644)
  }
  return keys
}

export const publicKeys = (keys: Map<string, EventKey>) => Object.fromEntries([...keys].map(([id, k]) => [id, { [k.kid]: publicText(k.key) }]))

const MAX_EVENTS = 100
const MAX_BYTES = 64 * 1024

export interface Sending {
  /** Where Control is, such as http://127.0.0.1:4301 */
  url: string
  /** The waits between tries, in milliseconds. One try more than there are waits. */
  retryMs?: number[]
}

export function sender(node: string, { kid, key }: EventKey, { url, retryMs = [500, 2000] }: Sending, now: () => number, closed: AbortSignal) {
  const target = new URL(`${url.replace(/\/$/, '')}/intake/v1/node-events`)
  let queue: Event[] = []
  let busy = false
  let dropped = new AbortController()

  function batch() {
    let size = 20, length = 0
    for (const event of queue.slice(0, MAX_EVENTS)) {
      size += Buffer.byteLength(JSON.stringify(event)) + 1
      if (size > MAX_BYTES) break
      length++
    }
    return queue.splice(0, Math.max(1, length))
  }

  async function post(body: string, stop: AbortSignal) {
    const token = signPass({ key, kid, iss: node, aud: 'multipaas-control', use: 'event', method: 'POST', path: target.pathname, body, now: now() / 1000 })
    const res = await fetch(target, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.any([stop, AbortSignal.timeout(5000)]),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    })
    await res.body?.cancel()
    return res.ok
  }

  async function run() {
    if (busy) return
    busy = true
    while (queue.length && !closed.aborted) {
      const stop = AbortSignal.any([closed, dropped.signal])
      const body = JSON.stringify({ events: batch() })
      for (let attempt = 0; attempt <= retryMs.length && !stop.aborted; attempt++) {
        if (await post(body, stop).catch(() => false)) break
        if (attempt < retryMs.length) await sleep(retryMs[attempt], undefined, { signal: stop, ref: false }).catch(() => {})
      }
    }
    busy = false
  }

  return {
    push(event: Event) {
      queue.push(event)
      // If Control is away for long, the oldest go
      if (queue.length > 500) queue.shift()
      // Gathers what happens at the same moment into one request
      queueMicrotask(() => void run())
    },
    /** Forgets what is still waiting to be sent. */
    drop() {
      queue = []
      dropped.abort()
      dropped = new AbortController()
    },
  }
}
