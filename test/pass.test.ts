import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { publicText, signPass, verifyPass } from '../src/shared/pass.ts'

interface Case { name: string; accept: boolean; method: string; path: string; body: string; use: string; token: string }
interface File { keys: Record<string, string>; now: number; aud: string; iss: string; cases: Case[] }

describe.each(['control', 'event', 'site'])('%s passes', (name) => {
  const { cases, ...file } = JSON.parse(readFileSync(`contract/${name}-passes.json`, 'utf8')) as File
  test.each(cases)('$name', ({ accept, name: _, ...sent }) => {
    expect(verifyPass({ ...file, ...sent }) !== null).toBe(accept)
  })
})

describe('a pass we sign', () => {
  const { privateKey } = generateKeyPairSync('ed25519')
  const keys = { a: publicText(privateKey) }
  const request = { iss: 'multipaas-control', aud: 'shop-main', use: 'change', method: 'POST', path: '/control/v1/pause', body: '{"café":1}' }
  const token = signPass({ key: privateKey, kid: 'a', ...request, sub: 'p1', name: 'Test Person', reason: 'The client asked' })

  test('is accepted, and tells who and why', () => {
    expect(verifyPass({ token, keys, ...request })).toMatchObject({ sub: 'p1', name: 'Test Person', reason: 'The client asked' })
  })
  test('is refused with other padding, a list without its key, or a kid that every object has', () => {
    expect(verifyPass({ token: `${token}=`, keys, ...request })).toBeNull()
    expect(verifyPass({ token, keys: {}, ...request })).toBeNull()
    const odd = signPass({ key: privateKey, kid: 'constructor', ...request, sub: 'p1', name: 'Test Person', reason: 'The client asked' })
    expect(verifyPass({ token: odd, keys, ...request })).toBeNull()
  })
  test('has its own jti each time', () => {
    const read = { key: privateKey, kid: 'a', iss: 'multipaas-control', aud: 'shop-main', use: 'read', method: 'GET', path: '/control/v1/status', sub: 'p1', name: 'Test' }
    const jti = () => verifyPass({ keys, body: '', ...read, token: signPass(read) })!.jti
    expect(jti()).not.toBe(jti())
  })
})
