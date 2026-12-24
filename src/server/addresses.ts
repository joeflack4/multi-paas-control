/** Which addresses Control may connect to. A node's address must never lead into our own network. */
import { lookup, type LookupAddress } from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'

const refused4 = new BlockList()
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24',
  '192.52.193.0/24', '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
]) refused4.addSubnet(...split(range), 'ipv4')

// Only the public part of IPv6 is allowed, without the ranges in it that stand for something else (an IPv4 address, examples)
const public6 = new BlockList()
public6.addSubnet('2000::', 3, 'ipv6')
const refused6 = new BlockList()
for (const range of ['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20']) refused6.addSubnet(...split(range), 'ipv6')

function split(range: string): [string, number] {
  const [address, bits] = range.split('/')
  return [address!, Number(bits)]
}

export function isPublic(address: string): boolean {
  if (isIP(address) === 4) return !refused4.check(address, 'ipv4')
  if (isIP(address) !== 6 || address.includes('%')) return false
  return public6.check(address, 'ipv6') && !refused6.check(address, 'ipv6')
}
export const isLoopback = (address: string) => (isIP(address) === 4 && address.startsWith('127.')) || address === '::1'

export class BadAddress extends Error { code = 'BAD_ADDRESS' }

/** The node's address, if its form is fine. http works only in development, and only to this computer. */
export function nodeUrl(baseUrl: string, dev: boolean): { url: URL; allowed: (address: string) => boolean } {
  let url: URL
  try { url = new URL(baseUrl) } catch { throw new BadAddress() }
  if (url.username || url.password || url.search || url.hash) throw new BadAddress()
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (dev && url.protocol === 'http:' && (host === 'localhost' || isLoopback(host))) return { url, allowed: isLoopback }
  if (url.protocol !== 'https:' || url.port !== '') throw new BadAddress()
  // Node doesn't look up a plain address, so guardedLookup never sees it
  if (isIP(host) && !isPublic(host)) throw new BadAddress()
  return { url, allowed: isPublic }
}

export type Resolve = (host: string, done: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void
export const resolve: Resolve = (host, done) => lookup(host, { all: true }, done)

/** For the connection itself: it gets the address that was checked, so a name can't point elsewhere in between. */
export function guardedLookup(allowed: (address: string) => boolean, find: Resolve): LookupFunction {
  return (host, options, done) => find(host, (error, addresses) => {
    if (error) return done(error, '', 0)
    if (addresses.length === 0 || !addresses.every((a) => allowed(a.address))) return done(new BadAddress(), '', 0)
    if (options.all) return done(null, addresses)
    done(null, addresses[0]!.address, addresses[0]!.family)
  })
}

/** Who counts as one stranger: an IPv4 address, or a whole IPv6 /64, as one person gets at least that many addresses. */
export function network(address: string): string {
  if (isIP(address) !== 6) return address
  const [head = '', tail] = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1).split('::') as [string, string?]
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const all = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  if (all.slice(0, 6).join(':') !== '0:0:0:0:0:ffff') return `${all.slice(0, 4).join(':')}::/64`
  // An IPv4 address that is written as IPv6
  return all.slice(6).flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join('.')
}
