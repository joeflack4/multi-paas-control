import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { SiteRequest } from '../src/shared/site-contract.ts'

test.each(['control', 'site', 'event'])('%s passes: the file has right and wrong cases, each with its own name', (name) => {
  const { cases } = JSON.parse(readFileSync(`contract/${name}-passes.json`, 'utf8')) as { cases: { name: string; accept: boolean }[] }
  expect(cases.filter((c) => c.accept).length).toBeGreaterThan(1)
  expect(cases.filter((c) => !c.accept).length).toBeGreaterThan(20)
  expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length)
})

test('a request as the site sends it fits the contract', () => {
  const request = {
    request_id: 'a'.repeat(32), kind: 'new_node', customer_id: 'cus_1', company: null, contact_name: null,
    contact_email: 'someone@example.com', contact_email_verified: true, plan: 'starter',
    payment: { provider: 'standin', customer_ref: 'c1', subscription_ref: null, status: 'trial', mode: 'standin', ends_at: null },
    node: { name: 'main', region: 'eu', use: '', expected_use: 'small', sensitive_data: 'unsure' }, terms_version: null, created_at: '2026-12-24T10:00:00Z',
  }
  expect(SiteRequest.safeParse(request).success).toBe(true)
  expect(SiteRequest.safeParse({ ...request, node: null }).success).toBe(false)
  expect(SiteRequest.safeParse({ ...request, card: '1' }).success).toBe(false)
  expect(SiteRequest.safeParse({ ...request, payment: { ...request.payment, mode: undefined } }).success).toBe(false)
})
