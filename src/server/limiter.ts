/** Counting tries. In memory: each part of Control is one process. */
import type { RequestHandler } from 'express'
import { network } from './addresses.ts'
import { Refused } from './refused.ts'

/** Counts for each key, from 1, again every minute. */
export function counter() {
  let start = 0
  const seen = new Map<string, number>()
  return (key: string) => {
    const now = Date.now()
    if (now - start >= 60_000) { start = now; seen.clear() }
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return count
  }
}

const tooMany = (message: string) => new Refused(429, 'too_many', message)

/** So many tries in a minute for each address. */
export function limiter(perMinute: number) {
  const count = counter()
  return (ip: string) => {
    if (count(network(ip)) > perMinute) throw tooMany('Too many tries. Wait a minute')
  }
}

/** So many requests at the same moment for each address, so that one stranger can't hold them all. */
export function openLimit(most: number): RequestHandler {
  const open = new Map<string, number>()
  return (req, res, next) => {
    const who = network(req.ip ?? '')
    const now = open.get(who) ?? 0
    if (now >= most) throw tooMany('Too many requests at the same moment. Wait a little')
    open.set(who, now + 1)
    res.once('close', () => {
      const left = open.get(who)! - 1
      if (left) open.set(who, left)
      else open.delete(who)
    })
    next()
  }
}
