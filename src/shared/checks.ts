/** What holds for every word and time from outside, whoever sent it: a node or the site. */
import { z } from 'zod'

/** Hours that a time zone can be away from UTC. More is no real zone, and a database refuses some of it. */
const MAX_OFFSET_HOURS = 14
/** A real moment between 2000 and 2100. */
export const At = z.iso.datetime({ offset: true }).refine((time) => {
  const ms = Date.parse(time)
  if (!(ms >= Date.UTC(2000, 0) && ms < Date.UTC(2101, 0))) return false
  const [, hours, minutes] = /[+-](\d\d):?(\d\d)$/.exec(time) ?? []
  return !hours || Number(hours) * 60 + Number(minutes) <= MAX_OFFSET_HOURS * 60
}, 'must be between 2000 and 2100, at most 14 hours from UTC')

/**
 * JSON from outside without the nine characters that reorder the text around them (U+202A to U+202E, U+2066 to U+2069), written plainly
 * or as an escape. Every other format character stays: emoji, Persian and others need joiners and direction marks.
 * Works on the text before it's parsed, so it's the same for names, values and however deep they lie. Escapes are read one by one:
 * in `\\u202e` the first backslash belongs to the second, and that one is no such character.
 */
export const withoutReordering = (json: string) =>
  json.replace(/\\(?:u(?:202[a-e]|206[6-9])|[^])|[\u202A-\u202E\u2066-\u2069]/gi, (found) => (/^\\(?!u(?:202[a-e]|206[6-9])$)/i.test(found) ? found : ''))

/** One line. No control characters, and no half characters: a database refuses some of them. */
export const LINE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]*$/u
/** The same, with tabs and line breaks. */
export const LINES = /^(?:[^\p{Cc}\p{Cs}]|[\t\n\r])*$/u

/**
 * What a map of ours has under this key, or undefined. Every key that somebody else chose goes through here:
 * a plain `map[key]` also finds what every object has, such as `constructor`.
 */
export const own = <T>(map: Readonly<Record<string, T>>, key: string | null | undefined): T | undefined =>
  (key !== null && key !== undefined && Object.hasOwn(map, key) ? map[key] : undefined)
