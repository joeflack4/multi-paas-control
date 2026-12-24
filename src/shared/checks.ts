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
 * One line. No control characters, no half characters (a database refuses some of them), and no format characters:
 * those can't be seen, and can turn the order of the letters around them.
 */
export const LINE = /^[^\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]*$/u
/** The same, with tabs and line breaks. */
export const LINES = /^(?:[^\p{Cc}\p{Cs}\p{Cf}]|[\t\n\r])*$/u

/**
 * What a map of ours has under this key, or undefined. Every key that somebody else chose goes through here:
 * a plain `map[key]` also finds what every object has, such as `constructor`.
 */
export const own = <T>(map: Readonly<Record<string, T>>, key: string | null | undefined): T | undefined =>
  (key !== null && key !== undefined && Object.hasOwn(map, key) ? map[key] : undefined)
