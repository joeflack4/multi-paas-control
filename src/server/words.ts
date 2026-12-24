import { z } from 'zod'

/** One line that a person typed: no control characters, no spaces around it. */
export const line = (max: number, min = 1) => z.string().trim().min(min).max(max).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u)
export const reason = line(300, 3)
/** Lines that a person typed, such as a note. */
export const lines = (max: number, min = 1) => z.string().trim().min(min).max(max).regex(/^(?:[^\p{Cc}]|[\n\r\t])*$/u)

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function ago(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return plural(minutes, 'minute')
  if (minutes < 48 * 60) return plural(Math.floor(minutes / 60), 'hour')
  return plural(Math.floor(minutes / 1440), 'day')
}
export const dollars = (n: number) => `$${n.toFixed(2)}`
