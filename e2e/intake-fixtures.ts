// Made-up requests and one setup, and the answers of the server about them.
import type { PublicKeyLine, Setup, SiteDeletion, SiteRequestFull, SiteRequestGone } from '../src/shared/api.ts'
import { STEPS, withState, type StepRow } from '../src/server/setup-steps.ts'
import type { MockOptions, Reply } from './mock-api.ts'

export const REQUEST = 'a1'.repeat(16)
export const OLD_REQUEST = 'b2'.repeat(16)
export const GONE_REQUEST = 'd4'.repeat(16)
export const DELETION = 'e5'.repeat(16)
export const deletions: SiteDeletion[] = []
export const SETUP = 'c3'.repeat(16)
/** Tries to be more than text, and is as wide as it may be. */
export const NASTY = `<img src=x onerror="alert(1)"> {{7*7}} ; DROP TABLE clients; -- ${'W'.repeat(400)}\nhttps://evil.example/`
const KEY = 'q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA'
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

export function request(id: string, more: Partial<SiteRequestFull['contents']> = {}): SiteRequestFull {
  const contents: SiteRequestFull['contents'] = {
    request_id: id, kind: 'new_node', customer_id: `cus_${id.slice(0, 6)}`, company: 'Pine Dental', contact_name: 'Robin Hale', contact_email: 'robin@pinedental.example', contact_email_verified: true, plan: 'starter',
    payment: { provider: 'standin', customer_ref: 'c1', subscription_ref: 's1', status: 'paid', mode: 'standin', ends_at: null },
    node: { name: 'Front desk helper', region: 'us', use: NASTY, expected_use: 'small', sensitive_data: 'health' }, terms_version: '2026-12', created_at: ago(20), ...more,
  }
  const { kind, company, contact_name, contact_email, contact_email_verified, plan, payment, node } = contents
  return {
    request_id: id, kind, company, contact_name, contact_email, contact_email_verified, plan, sensitive_data: node?.sensitive_data ?? null, payment, state: 'received', received_at: ago(20), updated_at: ago(20),
    client: null, delete_after: ago(-800 * 1440), deleted_at: null, contents, message: 'We got your request, and will look at it soon.', node_url: null, setup_id: null,
    payments: payment ? [{ event_id: null, at: ago(20), plan, payment }] : [], payments_next: null,
  }
}

export function intakeMock() {
  deletions.splice(0, Infinity, { delete_id: DELETION, at: ago(30), request_id: GONE_REQUEST, client: { id: 'harbor-books', name: 'Harbor Books' } })
  const requests = [
    request(REQUEST),
    { ...request(OLD_REQUEST, { company: 'Tidy Homes', contact_email: 'jo@tidyhomes.example', contact_email_verified: false, payment: { provider: 'stripe', customer_ref: 'c2', subscription_ref: 's2', status: 'failed', mode: 'live', ends_at: ago(-3000) } }),
      state: 'setting_up' as const, client: { id: 'tidy-homes', name: 'Tidy Homes' }, delete_after: null, setup_id: SETUP },
  ]
  const siteKeys: PublicKeyLine[] = [{ kid: 'site-1a2b3c4d', public_key: KEY, created_at: ago(9000), retired_at: null }]
  const rows: StepRow[] = STEPS.map(({ step }) => ['shared', 'choices', 'node'].includes(step)
    ? { step, state: 'done', note: step === 'choices' ? 'Neon Launch is enough: no health data.' : '', done_at: new Date(ago(60)), done_by: 'Sam Rivers' } : { step, state: 'open', note: '', done_at: null, done_by: null })
  const setup = (): Setup => {
    const steps = withState(rows)
    return {
      id: SETUP, client: { id: 'tidy-homes', name: 'Tidy Homes' }, request_id: OLD_REQUEST, node_id: 'tidy-homes-main', connection: 'read', database: 'neon', created_at: ago(100), created_by: 'Sam Rivers', finished_at: null,
      steps, done: steps.filter((s) => s.state !== 'open').length, steps_total: steps.length, next: steps.find((s) => s.state === 'open' && !s.waits_for.length)?.title ?? null,
      node: { label: 'main', base_url: 'https://tidy-homes-123456789.us-east1.run.app' }, file: '{\n  "client": "tidy-homes",\n  "enabled": false\n}\n', event_keys: [],
      settings: [{ name: 'AGENTS_CONTROL_PUBLIC_KEYS', value: `{"c1a2b3c4d5e6":"${KEY}"}` }, { name: 'AGENTS_CONTROL_NODE', value: 'tidy-homes-main' }],
    }
  }
  const ok = (body: unknown): Reply => ({ status: 200, body })
  const invalid = (): Reply => ({ status: 422, body: { error: 'Something is missing or wrong.', code: 'invalid' } })

  return (key: string, body: any, options: MockOptions, q: URLSearchParams): Reply | null => {
    if (key === 'GET /requests') {
      const all = [...requests, ...(options.junk ? Array.from({ length: options.junk }, (_, i) => request(i.toString(16).padStart(32, '0'), { company: `Junk ${i}` })) : [])].filter((r) => !q.get('state') || r.state === q.get('state'))
      const from = q.get('before') ? all.findIndex((r) => r.request_id === q.get('before')) + 1 : 0
      const page = all.slice(from, from + 50)
      return ok({ requests: page, next: all.length > from + 50 ? page.at(-1)!.request_id : null, skipped: from ? 0 : options.skipped ?? 0 })
    }
    const older = /^GET \/requests\/[0-9a-f]{32}\/payments$/.test(key)
    if (older) return ok({ payments: [{ event_id: 'f0'.repeat(16), at: ago(9999), plan: 'starter', payment: requests[0]!.payment }], next: null })
    if (key === 'GET /clients/harbor-books/payments') return ok({ payments: requests[0]!.payments, next: null })
    if (/^GET \/clients\/[^/]+\/payments$/.test(key)) return ok({ payments: [], next: null })
    if (key === 'GET /site-keys') return ok({ keys: siteKeys })
    if (key === `GET /requests/${GONE_REQUEST}`) return ok({ request_id: GONE_REQUEST, state: 'ready', deleted_at: ago(30), client: { id: 'harbor-books', name: 'Harbor Books' }, setup_id: null } satisfies SiteRequestGone)
    if (key === `POST /site-deletions/${DELETION}/seen`) { deletions.length = 0; return ok({ ok: true }) }
    if (key === 'GET /setups') return ok({ setups: [setup()], clients: [{ id: 'tidy-homes', name: 'Tidy Homes' }] })
    if (key === `GET /setups/${SETUP}`) return ok(setup())
    const [, id, what] = /^(?:GET|POST) \/requests\/([0-9a-f]{32})(?:\/(answer|client))?$/.exec(key) ?? []
    const found = requests.find((r) => r.request_id === id)
    if (found) {
      if (what === 'answer') Object.assign(found, body, { updated_at: new Date().toISOString() })
      if (what === 'client') Object.assign(found, { client: { id: body.client_id, name: body.name ?? 'Tidy Homes' }, delete_after: null })
      return ok({ ...found, payments_next: options.junk ? 1 : null })
    }
    const step = new RegExp(`^POST /setups/${SETUP}/steps/(\\w+)$`).exec(key)?.[1]
    if (step) {
      const row = rows.find((r) => r.step === step)
      if (!row) return invalid()
      Object.assign(row, body, body.state ? { done_at: body.state === 'open' ? null : new Date(), done_by: body.state === 'open' ? null : 'Sam Rivers' } : {})
      return ok(setup())
    }
    if (key === 'POST /actions/preview' && body.action.type === 'site_key.add') {
      return ok({ id: 'site_action', title: 'Take in this key of the site', effects: ['Whoever has the private half can hand over requests'], before: null, after: body.action.kid, warnings: [], passkey: !!options.passkey, passkey_why: null, expires_at: ago(-5) })
    }
    if (key === 'POST /actions/site_action/confirm') {
      siteKeys.unshift({ kid: 'site-new', public_key: KEY, created_at: new Date().toISOString(), retired_at: null })
      return ok({ id: 'site_action', state: 'done', message: 'Control knows this key now.', result: null })
    }
    return null
  }
}
