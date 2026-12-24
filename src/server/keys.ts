/** Control's private keys for nodes. Encrypted in the database, bound to the node and the key id, and used only to sign. */
import { createCipheriv, createDecipheriv, createPrivateKey, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { publicText } from '../shared/pass.ts'
import type { Client } from './db.ts'

const about = (nodeId: string, kid: string) => Buffer.from(JSON.stringify(['node-key', 1, nodeId, kid]))

export function encryptKey(key: KeyObject, encryptionKey: Buffer, nodeId: string, kid: string): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv).setAAD(about(nodeId, kid))
  const secret = Buffer.concat([cipher.update(key.export({ format: 'der', type: 'pkcs8' })), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), secret])
}

/** Fails if the row was moved to another node or changed. */
export function decryptKey(secret: Buffer, encryptionKey: Buffer, nodeId: string, kid: string): KeyObject {
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, secret.subarray(0, 12), { authTagLength: 16 })
    .setAAD(about(nodeId, kid)).setAuthTag(secret.subarray(12, 28))
  return createPrivateKey({ key: Buffer.concat([decipher.update(secret.subarray(28)), decipher.final()]), format: 'der', type: 'pkcs8' })
}

/** With the owner's database user. Gives the public half, for the node's settings. */
export async function makeNodeKey(owner: Client, encryptionKey: Buffer, nodeId: string): Promise<{ kid: string; public_key: string }> {
  const { privateKey } = generateKeyPairSync('ed25519')
  const kid = `c${randomBytes(6).toString('hex')}`
  const public_key = publicText(privateKey)
  await owner.query('INSERT INTO node_keys (node_id, kid, public_key, secret) VALUES ($1, $2, $3, $4)', [nodeId, kid, public_key, encryptKey(privateKey, encryptionKey, nodeId, kid)])
  return { kid, public_key }
}

/** The newest key that holds. */
export async function signingKey(db: Client, encryptionKey: Buffer, nodeId: string): Promise<{ kid: string; key: KeyObject }> {
  const { rows: [row] } = await db.query<{ kid: string; secret: Buffer }>(
    'SELECT kid, secret FROM node_keys WHERE node_id = $1 AND retired_at IS NULL ORDER BY created_at DESC, kid LIMIT 1', [nodeId])
  if (!row) throw new Error('This node has no key')
  return { kid: row.kid, key: decryptKey(row.secret, encryptionKey, nodeId, row.kid) }
}
