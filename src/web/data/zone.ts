/** Times on the client's clock, and what somebody pasted. */

export const inZone = (iso: string, zone: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: zone, timeZoneName: 'short' }).format(new Date(iso))

/** How far the zone's clock is ahead of UTC at that moment, in milliseconds. */
function ahead(at: number, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at).map((p) => [p.type, Number(p.value)]))
  return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(at / 1000) * 1000
}

/** The value of a `datetime-local` field, read on the clock of `zone`, or of this computer if null. */
export function fromLocal(local: string, zone: string | null): string | undefined {
  if (!local) return undefined
  const plain = Date.parse(zone ? `${local}Z` : local)
  if (Number.isNaN(plain)) return undefined
  if (!zone) return new Date(plain).toISOString()
  // Asked twice, for the days on which the clock changes
  return new Date(plain - ahead(plain - ahead(plain, zone), zone)).toISOString()
}

export function pasted(value: string): 'run' | 'request' | null {
  if (/^[0-9a-f]{32}$/.test(value)) return 'run'
  return /^req_[\w-]{4,116}$/.test(value) ? 'request' : null
}
