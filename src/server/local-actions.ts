/** Two-step actions that Control does in its own database: making a node with its key pair, and the public keys of nodes and the site. */
import { createPublicKey } from 'node:crypto'
import type { AnyAction, LocalAction } from '../shared/api.ts'
import { BadAddress, nodeUrl } from './addresses.ts'
import type { Config } from './config.ts'
import type { Client } from './db.ts'
import { Refused } from './http.ts'
import { makeNodeKey } from './keys.ts'
import { getNode, type NodeRow } from './nodes.ts'
import { addLine } from './record.ts'
import { markDone } from './setups.ts'

/** What the person sees, and `what` for the record. */
export interface LocalShown { title: string; effects: string[]; before?: string; after?: string; warnings?: string[]; what: string }
interface LocalPlan { node?: NodeRow; shown: LocalShown }

const TYPES = new Set<string>(['node.create', 'event_key.add', 'event_key.retire', 'site_key.add', 'site_key.retire'] satisfies LocalAction['type'][])
export const isLocal = (action: AnyAction): action is LocalAction => TYPES.has(action.type)

const wrong = (field: string, message: string) => new Refused(422, 'invalid', message, [field])
const notNow = (message: string) => new Refused(409, 'changed', message)

function address(text: string, dev: boolean) {
  try {
    return nodeUrl(text, dev).url.href.replace(/\/$/, '')
  } catch (error) {
    if (error instanceof BadAddress) throw wrong('base_url', 'The address must be https, public, and without a port, query or password')
    throw error
  }
}

/** The raw 32 bytes of an Ed25519 public key as base64url, in the one way to write them. */
export function checkPublicKey(text: string) {
  try {
    if (Buffer.from(text, 'base64url').toString('base64url') !== text) throw new Error()
    createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: text }, format: 'jwk' })
  } catch { throw wrong('public_key', 'This is not the public half of an Ed25519 key') }
}

const NODE_KEYS = 'SELECT retired_at FROM node_event_keys WHERE node_id = $1 AND kid = $2'
const SITE_KEYS = 'SELECT retired_at FROM site_keys WHERE kid = $1'
/** A key is added once, and ended once. */
async function keyState(db: Client, sql: string, values: string[], adding: boolean) {
  const { rows: [row] } = await db.query<{ retired_at: Date | null }>(sql, values)
  if (adding && row) throw wrong('kid', row.retired_at ? 'A key with this id was ended. A new key needs a new id' : 'There is a key with this id already')
  if (!adding && !row) throw new Refused(404, 'not_found', 'There is no such key')
  if (!adding && row!.retired_at) throw notNow('This key was ended already')
}

export async function planLocal(db: Client, config: Config, action: LocalAction): Promise<LocalPlan> {
  switch (action.type) {
    case 'node.create': {
      const { rows: [setup] } = await db.query<{ client_name: string; node_id: string | null; ready: boolean }>(
        `SELECT c.name AS client_name, s.node_id, (SELECT t.state <> 'open' FROM setup_steps t WHERE t.setup_id = s.id AND t.step = 'choices') AS ready
         FROM setups s JOIN clients c ON c.id = s.client_id WHERE s.id = $1`, [action.setup_id])
      if (!setup) throw new Refused(404, 'not_found', 'There is no such setup')
      if (setup.node_id) throw notNow('This setup has its node already')
      if (!setup.ready) throw notNow('Choose the database and the connection first, and tick that step')
      if ((await db.query('SELECT 1 FROM nodes WHERE id = $1', [action.node_id])).rowCount) throw wrong('node_id', 'There is a node with this id already')
      const url = address(action.base_url, config.dev)
      return { shown: {
        title: 'Make this node', after: `${action.node_id} at ${url}`, what: `Made the node ${action.node_id} and its key pair`,
        effects: [`${setup.client_name} gets the node ${action.node_id}, for ${action.environment === 'test' ? 'tests' : 'real work'}`, 'Control makes a key pair for it, and shows you the public half', 'Nothing is deployed, and nothing is asked'],
        warnings: ['The id can\'t be changed later, and the address only at the command line'],
      } }
    }
    case 'event_key.add': {
      const node = await getNode(db, action.node_id)
      checkPublicKey(action.public_key)
      await keyState(db, NODE_KEYS, [node.id, action.kid], true)
      return { node, shown: {
        title: 'Take in this event key', after: `${action.kid}: ${action.public_key}`, what: `Took in the node's event key ${action.kid}`,
        effects: ['Control believes events that are signed with this key, for this node only', 'Keys that are there already stay, until you end them'],
      } }
    }
    case 'event_key.retire': {
      const node = await getNode(db, action.node_id)
      await keyState(db, NODE_KEYS, [node.id, action.kid], false)
      return { node, shown: { title: 'End this event key', before: action.kid, after: 'Ended', what: `Ended the node's event key ${action.kid}`, effects: ['Control refuses events that are signed with this key'], warnings: ['This can\'t be taken back. The node needs a new key for events'] } }
    }
    case 'site_key.add':
      checkPublicKey(action.public_key)
      await keyState(db, SITE_KEYS, [action.kid], true)
      return { shown: {
        title: 'Take in this key of the site', after: `${action.kid}: ${action.public_key}`, what: `Took in the public site's key ${action.kid}`,
        effects: ['Whoever has the private half can hand over requests, and read the state of requests', 'Keys that are there already stay, until you end them'],
      } }
    case 'site_key.retire':
      await keyState(db, SITE_KEYS, [action.kid], false)
      return { shown: { title: 'End this key of the site', before: action.kid, after: 'Ended', what: `Ended the public site's key ${action.kid}`, effects: ['Control refuses everything that is signed with this key'], warnings: ['This can\'t be taken back. Without another key, no request can come in'] } }
  }
}

const same = (a: LocalShown, b: LocalShown) => (['title', 'before', 'after', 'what', 'effects', 'warnings'] as const).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))

/** In the transaction of the confirmation. Looks once more, and does only what the person saw. */
export async function doLocal(client: Client, config: Config, action: LocalAction, shown: LocalShown, person: { name: string }): Promise<{ message: string; node?: NodeRow }> {
  const { node, shown: now } = await planLocal(client, config, action)
  if (!same(shown, now)) throw notNow('Something changed in between. Look again')
  switch (action.type) {
    case 'node.create': {
      const { rows: [setup] } = await client.query<{ client_id: string; database: string }>('SELECT client_id, database FROM setups WHERE id = $1 AND node_id IS NULL FOR UPDATE', [action.setup_id])
      if (!setup) throw notNow('This setup has its node already')
      await client.query('INSERT INTO nodes (id, client_id, label, environment, base_url, region, database) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [action.node_id, setup.client_id, action.label, action.environment, address(action.base_url, config.dev), action.region, DATABASES[setup.database]])
      await makeNodeKey(client, config.encryptionKey, action.node_id)
      await client.query('UPDATE setups SET node_id = $2 WHERE id = $1', [action.setup_id, action.node_id])
      await markDone(client, action.setup_id, 'node', person.name)
      return { message: 'The node and its key are made. The settings for it are on the setup\'s page.', node: await getNode(client, action.node_id) }
    }
    case 'event_key.add': {
      await client.query('INSERT INTO node_event_keys (node_id, kid, public_key) VALUES ($1, $2, $3)', [action.node_id, action.kid, action.public_key])
      const { rows: [setup] } = await client.query<{ id: string }>('SELECT id FROM setups WHERE node_id = $1 AND finished_at IS NULL', [action.node_id])
      if (setup) await markDone(client, setup.id, 'event_key', person.name)
      return { message: 'Control knows this key now.', node }
    }
    case 'event_key.retire':
      await client.query('UPDATE node_event_keys SET retired_at = now() WHERE node_id = $1 AND kid = $2', [action.node_id, action.kid])
      return { message: 'The key is ended.', node }
    case 'site_key.add':
      await client.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', [action.kid, action.public_key])
      return { message: 'Control knows this key now.' }
    case 'site_key.retire':
      await client.query('UPDATE site_keys SET retired_at = now() WHERE kid = $1', [action.kid])
      return { message: 'The key is ended.' }
  }
}
const DATABASES: Record<string, string> = { neon: 'Neon', cloudsql: 'Cloud SQL' }

/** For the command line, with the owner's database user. False if exactly this key is there already. */
export async function addSiteKey(owner: Client, kid: string, public_key: string): Promise<boolean> {
  if (!/^[\w.-]{1,64}$/.test(kid)) throw new Error('A kid has up to 64 letters, digits, . _ or -')
  if (!/^[\w-]{43}$/.test(public_key)) throw new Error('A public key has 43 characters: 32 bytes as base64url. Never give the private half')
  checkPublicKey(public_key)
  const { rows: [old] } = await owner.query<{ public_key: string; retired_at: Date | null }>('SELECT public_key, retired_at FROM site_keys WHERE kid = $1', [kid])
  if (old && !old.retired_at && old.public_key === public_key) return false
  if (old) throw new Error('There is, or was, another key with this kid. A new key needs a new kid')
  await owner.query('INSERT INTO site_keys (kid, public_key) VALUES ($1, $2)', [kid, public_key])
  await addLine(owner, { person: { id: null, name: 'Command line' }, kind: 'key.added', what: `Took in the public site's key ${kid}`, outcome: 'ok' })
  return true
}

/** For the command line, with the owner's database user: the app itself can't change where a node is. */
export async function setNodeAddress(owner: Client, nodeId: string, baseUrl: string, dev: boolean) {
  const node = await getNode(owner, nodeId)
  const url = address(baseUrl, dev)
  await owner.query('UPDATE nodes SET base_url = $2 WHERE id = $1', [nodeId, url])
  await addLine(owner, { person: { id: null, name: 'Command line' }, kind: 'node.address', what: `Changed the node's address (${node.base_url} → ${url})`, node, outcome: 'ok' })
}
