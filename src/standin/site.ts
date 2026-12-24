/** Stands in for the public site: signs and sends what the real one sends, in its order. A new customer first, then payments and node requests. */
import { createPrivateKey, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONTROL, publicText, signPass, SITE } from '../shared/pass.ts'
import type { SiteDelete, SitePayment, SiteRequest } from '../shared/site-contract.ts'

export interface SiteKey { kid: string; key: KeyObject }
export const newSiteKey = (): SiteKey => ({ kid: `site-${randomBytes(4).toString('hex')}`, key: generateKeyPairSync('ed25519').privateKey })

/** The made-up site's key pair. With a folder it lasts over restarts. */
export function siteKey(dir: string): SiteKey {
  const file = join(dir, 'standin-site-private.json')
  if (existsSync(file)) {
    const { kid, pem } = JSON.parse(readFileSync(file, 'utf8')) as { kid: string; pem: string }
    return { kid, key: createPrivateKey(pem) }
  }
  const made = newSiteKey()
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, JSON.stringify({ kid: made.kid, pem: made.key.export({ format: 'pem', type: 'pkcs8' }) }), { mode: 0o600 })
  return made
}
export const sitePublicKey = ({ kid, key }: SiteKey) => ({ kid, public_key: publicText(key) })

export interface SiteAnswer { status: number; body: any }
/** `now` in milliseconds. */
export function siteSender(url: string, { kid, key }: SiteKey, now = Date.now) {
  async function send(method: 'GET' | 'POST', path: string, use: 'request' | 'state', value?: unknown): Promise<SiteAnswer> {
    const body = value === undefined ? '' : JSON.stringify(value)
    const token = signPass({ key, kid, iss: SITE, aud: CONTROL, use, method, path, body, now: now() / 1000 })
    const response = await fetch(url + path, {
      method, redirect: 'error', headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body } : {}),
    })
    return { status: response.status, body: await response.json() }
  }
  return {
    send,
    request: (request: SiteRequest) => send('POST', '/intake/v1/site/requests', 'request', request),
    payment: (payment: SitePayment) => send('POST', '/intake/v1/site/payment', 'request', payment),
    delete: (wish: SiteDelete) => send('POST', '/intake/v1/site/delete', 'request', wish),
    state: (id: string) => send('GET', `/intake/v1/site/requests/${id}`, 'state'),
  }
}

const hex = () => randomBytes(16).toString('hex')

/** One made-up customer, and the messages about them as the site makes them. */
export function madeUpCustomer(who: { company: string; name: string; email: string }, at = () => new Date().toISOString()) {
  const customer_id = `cus_${randomBytes(6).toString('hex')}`
  const pay = (status: 'none' | 'trial' | 'paid' | 'failed') => ({ provider: 'standin', customer_ref: `standin_${customer_id}`, subscription_ref: status === 'none' ? null : 'sub_1', status, mode: 'standin' as const, ends_at: null })
  const base = (kind: SiteRequest['kind'], more: Partial<SiteRequest> = {}): SiteRequest => ({
    request_id: hex(), kind, customer_id, company: who.company, contact_name: who.name, contact_email: who.email, contact_email_verified: true,
    plan: null, payment: null, node: null, terms_version: '2026-12', created_at: at(), ...more,
  })
  return {
    customer_id,
    newCustomer: (more?: Partial<SiteRequest>) => base('new_customer', more),
    payment: (status: 'none' | 'trial' | 'paid' | 'failed', more: Partial<SitePayment> = {}): SitePayment => ({ event_id: hex(), customer_id, plan: 'starter', payment: pay(status), at: at(), ...more }),
    delete: (request_id: string | null = null): SiteDelete => ({ delete_id: hex(), customer_id, request_id, at: at() }),
    newNode: (more?: Partial<SiteRequest>) => base('new_node', {
      plan: 'starter', payment: pay('paid'),
      node: { name: 'Front desk helper', region: 'us', use: 'Answers questions about opening hours, and moves appointments.\nA person should agree before anything is cancelled.', expected_use: 'small', sensitive_data: 'personal' }, ...more,
    }),
  }
}
