/** Made-up clients and nodes for development. Safe to run again. Gives the stand-in the public keys, and takes in the keys of the made-up nodes and site. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publicText, sha256 } from '../shared/pass.ts'
import { eventKeys, publicKeys } from '../standin/events.ts'
import { madeUpCustomer, siteKey, sitePublicKey } from '../standin/site.ts'
import { loadFiles, LOCAL, ownerUrl, readConfig } from './config.ts'
import { connect, type Client } from './db.ts'
import { DEMO_DATABASE, DEMO_NODES } from './demo-nodes.ts'
import { makeNodeKey, signingKey } from './keys.ts'
import { seedClients } from './seed-clients.ts'

const STANDIN = 'http://127.0.0.1:4310'

/** Returns the public keys: {"<node id>": {"<kid>": "<public>"}}. */
export async function seed(owner: Client, encryptionKey: Buffer, standin = STANDIN) {
  const keys: Record<string, Record<string, string>> = {}
  for (const [client, name, label, environment, region] of DEMO_NODES) {
    const id = `${client}-${label}`
    await owner.query('INSERT INTO clients (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [client, name])
    await owner.query(
      `INSERT INTO nodes (id, client_id, label, environment, base_url, region, database) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET base_url = $5`, [id, client, label, environment, `${standin}/${id}`, region, DEMO_DATABASE])
    // A key that was encrypted with another encryption key can't be read any more, so it's replaced
    const known = await signingKey(owner, encryptionKey, id).catch(() => null)
    if (known) keys[id] = { [known.kid]: publicText(known.key) }
    else {
      await owner.query('UPDATE node_keys SET retired_at = now() WHERE node_id = $1 AND retired_at IS NULL', [id])
      const { kid, public_key } = await makeNodeKey(owner, encryptionKey, id)
      keys[id] = { [kid]: public_key }
    }
  }
  await seedClients(owner)
  return keys
}

/**
 * Something for each kind of alert, so that a fresh development database shows them before any node was asked: what the made-up nodes
 * would report, one of them not answering, and a made-up payment that failed. Asking a node replaces what is made up here with what it says.
 */
export async function seedAlerts(owner: Client) {
  const HOUR = 3600_000
  const event = async (node: string, key: string, type: string, data: object, ago = 0) => {
    const at = new Date(Date.now() - ago).toISOString()
    await owner.query('INSERT INTO node_events (node_id, id, type, data, at, received_at) VALUES ($1, $2, $3, $4, $5, $5) ON CONFLICT DO NOTHING', [node, sha256(`seed ${key}`).slice(0, 32), type, data, at])
  }
  await event('pine-dental-main', 'service', 'service_unhealthy', { service: 'agents' })
  for (let i = 0; i < 6; i++) await event('pine-dental-main', `failed ${i}`, 'run_failed', { run: sha256(`seed run ${i}`).slice(0, 32), agent: 'front-desk', reason_code: 'model_unreachable' })
  await event('harbor-books-main', 'waiting', 'run_waiting', { run: sha256('seed waiting').slice(0, 32), agent: 'support', tool: 'refund_order' }, 2 * HOUR)
  // A day is a UTC day: only one that is from today says anything
  await event('northwind-repairs-main', 'limit', 'limit_near', { limit: 'usd_per_day', used: 0.92, value: 1 })
  await owner.query(`INSERT INTO node_snapshots (node_id, tried_at, problem) VALUES ('old-mill-main', now(), 'unreachable') ON CONFLICT DO NOTHING`)

  const hex = (words: string) => sha256(`seed ${words}`).slice(0, 32)
  const customer = madeUpCustomer({ company: 'Tidy Homes', name: 'Jo Park', email: 'jo.park@tidy-homes.example.com' })
  const request = { ...customer.newCustomer(), request_id: hex('request'), customer_id: hex('customer') }
  const payment = { ...customer.payment('failed'), event_id: hex('payment'), customer_id: request.customer_id }
  await owner.query('INSERT INTO site_customers (customer_id, client_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [request.customer_id, 'tidy-homes'])
  await owner.query(
    `INSERT INTO site_requests (request_id, customer_id, kind, contents, contents_sha256, created_at, state) VALUES ($1, $2, $3, $4, 'seed', now() - interval '40 days', 'ready') ON CONFLICT DO NOTHING`,
    [request.request_id, request.customer_id, request.kind, { ...request, created_at: new Date(Date.now() - 40 * 24 * HOUR).toISOString() }])
  await owner.query(`INSERT INTO site_payments (event_id, customer_id, contents, contents_sha256, at) VALUES ($1, $2, $3, 'seed', now()) ON CONFLICT DO NOTHING`, [payment.event_id, payment.customer_id, payment])
}

/** The public halves that the made-up nodes and the made-up site sign with. */
export async function seedIntake(owner: Client, events: Record<string, Record<string, string>>, site: { kid: string; public_key: string }) {
  for (const [node, keys] of Object.entries(events)) {
    for (const [kid, key] of Object.entries(keys)) await owner.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [node, kid, key])
  }
  await owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [site.kid, site.public_key])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadFiles()
  const config = readConfig()
  if (!config.dev) throw new Error('Made-up data is only for development: set CONTROL_DEV=1')
  const owner = connect(ownerUrl())
  try {
    const keys = await seed(owner, config.encryptionKey)
    mkdirSync(LOCAL, { recursive: true })
    // Made here if the stand-in hasn't run yet: it starts after this, and uses the same files
    await seedIntake(owner, publicKeys(eventKeys(Object.keys(keys), LOCAL)), sitePublicKey(siteKey(LOCAL)))
    await seedAlerts(owner)
    writeFileSync(join(LOCAL, 'standin-keys.json'), `${JSON.stringify(keys, null, 1)}\n`)
    console.log(`${Object.keys(keys).length} made-up nodes are ready. Their public keys are in .local/standin-keys.json`)
  } finally {
    await owner.end()
  }
}
