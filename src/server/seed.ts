/** Made-up clients and nodes for development. Safe to run again. Gives the stand-in the public keys, and takes in the keys of the made-up nodes and site. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publicText } from '../shared/pass.ts'
import { eventKeys, publicKeys } from '../standin/events.ts'
import { siteKey, sitePublicKey } from '../standin/site.ts'
import { loadFiles, LOCAL, ownerUrl, readConfig } from './config.ts'
import { connect, type Client } from './db.ts'
import { makeNodeKey, signingKey } from './keys.ts'
import { seedClients } from './seed-clients.ts'

const STANDIN = 'http://127.0.0.1:4310'

const NODES = [
  ['harbor-books', 'Harbor Books', 'main', 'production', 'us-east'],
  ['pine-dental', 'Pine Dental', 'main', 'production', 'us-east'],
  ['lakeside-legal', 'Lakeside Legal', 'main', 'production', 'us-central'],
  ['northwind-repairs', 'Northwind Repairs', 'main', 'production', 'eu-west'],
  ['tidy-homes', 'Tidy Homes', 'main', 'production', 'us-west'],
  ['old-mill', 'Old Mill', 'main', 'production', 'us-east'],
  ['demo-shop', 'Demo Shop', 'test', 'test', 'us-east'],
] as const

/** Returns the public keys: {"<node id>": {"<kid>": "<public>"}}. */
export async function seed(owner: Client, encryptionKey: Buffer, standin = STANDIN) {
  const keys: Record<string, Record<string, string>> = {}
  for (const [client, name, label, environment, region] of NODES) {
    const id = `${client}-${label}`
    await owner.query('INSERT INTO clients (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [client, name])
    await owner.query(
      `INSERT INTO nodes (id, client_id, label, environment, base_url, region, database) VALUES ($1, $2, $3, $4, $5, $6, 'Made-up Postgres')
       ON CONFLICT (id) DO UPDATE SET base_url = $5`, [id, client, label, environment, `${standin}/${id}`, region])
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
    writeFileSync(join(LOCAL, 'standin-keys.json'), `${JSON.stringify(keys, null, 1)}\n`)
    console.log(`${Object.keys(keys).length} made-up nodes are ready. Their public keys are in .local/standin-keys.json`)
  } finally {
    await owner.end()
  }
}
