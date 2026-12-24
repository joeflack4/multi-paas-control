import { expect, test } from 'vitest'
import { fits } from '../src/web/data/own-address.ts'

const own = (address: string, nodes: string[] | undefined = ['harbor-books-main', 'harbor-books-test']) => {
  const { pathname, search, hash } = new URL(address, 'http://localhost')
  return fits(pathname, search, hash, 'harbor-books', nodes)
}

test('in the call view only addresses about the client fit', () => {
  for (const address of ['/', '/#main', '/clients', '/clients/', '/clients/harbor-books', '/nodes', '/nodes/harbor-books-main', '/nodes/harbor-books-test/runs?status=failed&user=u1', '/nodes/harbor-books-main/runs/abc',
    '/record', '/record?client=harbor-books&node=harbor-books-main&kind=auth&person=Joe']) expect(own(address), address).toBe(true)
  for (const address of ['/clients/pine-dental', '/clients/harbor-books-2', '/clients/harbor-books/pine-dental', '/nodes/pine-dental-main', '/nodes/pine-dental-main/runs/abc', '/nodes?q=pine', '/?q=pine', '/#pine', '/clients?q=pine',
    '/record?client=pine-dental', '/record?node=pine-dental-main', '/record?client=harbor-books&node=pine-dental-main', '/record?q=pine', '/requests', '/requests/abc', '/setups', '/pine-dental', '/%E0%A4%A']) expect(own(address), address).toBe(false)
})
test('a node isn\'t shown before its client is known', () => {
  for (const address of ['/nodes/harbor-books-main', '/record?node=pine-dental-main']) expect(fits(new URL(address, 'http://x').pathname, new URL(address, 'http://x').search, '', 'harbor-books', undefined)).toBeNull()
})
