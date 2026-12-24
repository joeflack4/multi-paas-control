/**
 * What the command line does to put the demo online (docs/going-online.md). All of it is safe to run again.
 * Secrets go into files with mode 600: never to the screen, and never into a command's arguments.
 */
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import pg from 'pg'
import { z } from 'zod'
import { publicText } from '../shared/pass.ts'
import { nodeUrl } from './addresses.ts'
import { tx, type Db } from './db.ts'
import { DEMO_DATABASE, DEMO_NODE_IDS, DEMO_NODES } from './demo-nodes.ts'
import { makeNodeKey, signingKey } from './keys.ts'
import { addLine } from './record.ts'
import { seedClients } from './seed-clients.ts'
import { plural } from './words.ts'

const EventKeys = z.record(z.string(), z.strictObject({ kid: z.string().regex(/^[\w.-]{1,64}$/), pem: z.string() }))

/** Renamed into place, so that a half-written file is never read. */
function writeFile(file: string, text: string, mode = 0o600) {
  const half = `${file}.new`
  rmSync(half, { force: true })
  writeFileSync(half, text, { mode, flag: 'wx' })
  chmodSync(half, mode)
  renameSync(half, file)
}

/** The text, or nothing if there is no file. */
function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** The errors of the reading don't go on: they can quote the file, which holds private keys. */
function eventKeysOf(text: string, file: string) {
  try {
    const keys = EventKeys.parse(JSON.parse(text))
    for (const { pem } of Object.values(keys)) createPrivateKey(pem)
    return keys
  } catch {
    throw new Error(`${file} is not a file of event keys`)
  }
}

/** The private event keys of the demo nodes. Keeps the ones that are in the file. Returns how many it made. */
export function demoEventKeys(out: string): number {
  const old = read(out)
  const keys = old === null ? {} : eventKeysOf(old, out)
  let made = 0
  for (const id of DEMO_NODE_IDS) {
    if (keys[id]) continue
    const { privateKey } = generateKeyPairSync('ed25519')
    keys[id] = { kid: `ev_${randomBytes(4).toString('hex')}`, pem: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string }
    made++
  }
  writeFile(out, `${JSON.stringify(keys)}\n`)
  return made
}

/**
 * The made-up clients and nodes, pointing at <address>/<node id>, with Control's key pair for each. Writes the public halves
 * that the demo nodes need to `keysOut`, and registers the public halves of the event keys in `eventKeysIn`.
 */
export async function demoSetup(owner: Db, encryptionKey: Buffer, address: string, { keysOut, eventKeysIn }: { keysOut: string; eventKeysIn: string }, dev = false) {
  let base: string
  try {
    base = nodeUrl(address, dev).url.href.replace(/\/$/, '')
  } catch {
    throw new Error('The address of the demo nodes must be https, public, and without a port, query or password')
  }
  const text = read(eventKeysIn)
  if (text === null) throw new Error(`There is no file ${eventKeysIn}. Make it with demo-event-keys`)
  const events = eventKeysOf(text, eventKeysIn)
  const missing = DEMO_NODE_IDS.filter((id) => !events[id])
  if (missing.length) throw new Error(`${eventKeysIn} has no key for ${missing.join(', ')}. Run demo-event-keys on it`)

  const { keys, done } = await tx(owner, async (client) => {
    const keys: Record<string, Record<string, string>> = {}
    const done = { nodes: 0, addresses: 0, keys: 0, eventKeys: 0 }
    for (const [clientId, name, label, environment, region] of DEMO_NODES) {
      const id = `${clientId}-${label}`
      const url = `${base}/${id}`
      await client.query('INSERT INTO clients (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [clientId, name])
      const { rows: [node] } = await client.query<{ base_url: string; database: string }>('SELECT base_url, database FROM nodes WHERE id = $1', [id])
      if (node && node.database !== DEMO_DATABASE) throw new Error(`There is a node ${id} that isn't made up. Nothing was changed`)
      if (!node) {
        await client.query('INSERT INTO nodes (id, client_id, label, environment, base_url, region, database) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, clientId, label, environment, url, region, DEMO_DATABASE])
        done.nodes++
      } else if (node.base_url !== url) {
        await client.query('UPDATE nodes SET base_url = $2 WHERE id = $1', [id, url])
        done.addresses++
      }

      if ((await client.query('SELECT 1 FROM node_keys WHERE node_id = $1 AND retired_at IS NULL', [id])).rowCount) {
        // Never replaced here: another encryption key would mean that the service can't read its keys
        const held = await signingKey(client, encryptionKey, id).catch(() => { throw new Error(`The key of ${id} can't be read with this CONTROL_KEY_ENCRYPTION_KEY. Use the one it was made with. Nothing was changed`) })
        keys[id] = { [held.kid]: publicText(held.key) }
      } else {
        const { kid, public_key } = await makeNodeKey(client, encryptionKey, id)
        keys[id] = { [kid]: public_key }
        done.keys++
      }

      const { kid, pem } = events[id]!
      const publicKey = publicText(createPrivateKey(pem))
      const { rows: [held] } = await client.query<{ public_key: string; retired_at: Date | null }>('SELECT public_key, retired_at FROM node_event_keys WHERE node_id = $1 AND kid = $2', [id, kid])
      if (held && (held.public_key !== publicKey || held.retired_at)) throw new Error(`The event key ${kid} of ${id} was ended, or is another one. Make new event keys in a new file`)
      if (!held) {
        // The demo nodes have one key each: older ones end
        await client.query('UPDATE node_event_keys SET retired_at = now() WHERE node_id = $1 AND retired_at IS NULL', [id])
        await client.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3)', [id, kid, publicKey])
        done.eventKeys++
      }
    }
    await seedClients(client)
    if (Object.values(done).some(Boolean)) {
      await addLine(client, {
        person: { id: null, name: 'Command line' }, kind: 'demo.setup', outcome: 'ok',
        what: `Set up the made-up nodes at ${base} (new nodes: ${done.nodes}, new addresses: ${done.addresses}, new keys: ${done.keys}, new event keys: ${done.eventKeys})`,
      })
    }
    return { keys, done }
  })
  writeFile(keysOut, `${JSON.stringify(keys)}\n`, 0o644)
  return `${plural(DEMO_NODE_IDS.length, 'made-up node')} ready at ${base}. Made now: ${done.nodes} nodes, ${done.keys} keys, ${done.eventKeys} event keys.\nThe public keys for the demo nodes are in ${keysOut}`
}

const USERS = { app: 'control_app', intake: 'control_intake' } as const

/** The password that an earlier run wrote for this user, so that running again changes nothing that is in use. */
function passwordIn(file: string, user: string) {
  const text = read(file)?.trim()
  if (!text || !URL.canParse(text)) return null
  const url = new URL(text)
  return url.username === user && /^[0-9a-f]{64}$/.test(url.password) ? url.password : null
}

/** Random passwords for the two users of the app, and their addresses at `host` in two files. */
export async function setRolePasswords(ownerUrl: string, host: string, out: { app: string; intake: string }) {
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(host)) throw new Error('The host is a name such as db.example.com, without postgresql:// and without a user')
  const database = new URL(ownerUrl).pathname
  if (database.length < 2) throw new Error('CONTROL_OWNER_DATABASE_URL names no database')
  if (out.app === out.intake) throw new Error('The two files must differ')
  const passwords = { app: '', intake: '' }
  // The files first: if the database then refuses, the next run uses the same passwords
  for (const which of ['app', 'intake'] as const) {
    passwords[which] = passwordIn(out[which], USERS[which]) ?? randomBytes(32).toString('hex')
    writeFile(out[which], `postgresql://${USERS[which]}:${passwords[which]}@${host}${database}?sslmode=verify-full`)
  }
  const client = new pg.Client({ connectionString: ownerUrl })
  await client.connect()
  try {
    await client.query('BEGIN')
    // A password can't be a parameter here. It's hex, and escaped all the same
    for (const which of ['app', 'intake'] as const) await client.query(`ALTER ROLE ${USERS[which]} PASSWORD ${client.escapeLiteral(passwords[which])}`)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const { code } = error as { code?: string }
    if (code === '42704') throw new Error('The users are not there yet. Run migrate first')
    if (code === '42501') throw new Error('This owner may not set those passwords. It needs CREATEROLE, and has to be the one who ran migrate')
    throw new Error(`The database did not take the passwords (${code ?? 'no code'})`)
  } finally {
    await client.end()
  }
}
