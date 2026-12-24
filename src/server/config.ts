import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

/** The project's folder, from src/server and from dist/server. */
export const ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const LOCAL = join(ROOT, '.local')

const Key = z.string().transform((text, ctx) => {
  const bytes = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64')
  if (bytes.length === 32) return bytes
  ctx.addIssue({ code: 'custom', message: 'must be 32 bytes, as base64 or hex' })
  return z.NEVER
})
const on = z.enum(['0', '1']).default('0').transform((v) => v === '1')

const Env = z.object({
  CONTROL_DEV: on,
  CONTROL_HOST: z.string().default('127.0.0.1'),
  CONTROL_PORT: z.coerce.number().int().min(0).max(65535).default(4301),
  CONTROL_ORIGIN: z.url(),
  CONTROL_DATABASE_URL: z.string().min(1),
  CONTROL_KEY_ENCRYPTION_KEY: Key,
  CONTROL_TRUSTED_PROXIES: z.coerce.number().int().min(0).max(5).default(0),
}).superRefine((env, ctx) => {
  const { protocol, hostname, origin } = new URL(env.CONTROL_ORIGIN)
  const wrong = (message: string) => ctx.addIssue({ code: 'custom', path: ['CONTROL_ORIGIN'], message })
  if (origin !== env.CONTROL_ORIGIN) wrong('must be only scheme, host and port')
  if (env.CONTROL_DEV && hostname !== 'localhost') wrong('must be localhost when CONTROL_DEV=1')
  if (!env.CONTROL_DEV && protocol !== 'https:') wrong('must be https')
})

export interface Config {
  dev: boolean; host: string; port: number; origin: string; rpId: string
  databaseUrl: string; encryptionKey: Buffer; trustedProxies: number
}

export const DEV_DATABASE = 'postgresql://control_app@127.0.0.1:5544/control'
export const DEV_OWNER_DATABASE = 'postgresql://postgres@127.0.0.1:5544/control'

/** Reads .env, and in development .local/dev.env, where a missing key is made. What is already set wins. */
export function loadFiles() {
  const load = (file: string) => { if (existsSync(file)) process.loadEnvFile(file) }
  load(join(ROOT, '.env'))
  if (process.env.CONTROL_DEV !== '1') return
  const file = join(LOCAL, 'dev.env')
  load(file)
  process.env.CONTROL_ORIGIN ??= 'http://localhost:4300'
  process.env.CONTROL_DATABASE_URL ??= DEV_DATABASE
  process.env.CONTROL_OWNER_DATABASE_URL ??= DEV_OWNER_DATABASE
  if (!process.env.CONTROL_KEY_ENCRYPTION_KEY) {
    const key = randomBytes(32).toString('base64')
    mkdirSync(LOCAL, { recursive: true })
    appendFileSync(file, `\nCONTROL_KEY_ENCRYPTION_KEY=${key}\n`, { mode: 0o600 })
    process.env.CONTROL_KEY_ENCRYPTION_KEY = key
  }
}

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const { data, error } = Env.safeParse(env)
  // Names and messages only: a value may be a secret
  if (!data) throw new Error(`Settings are wrong. ${error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('. ')}`)
  return {
    dev: data.CONTROL_DEV, host: data.CONTROL_HOST, port: data.CONTROL_PORT, origin: data.CONTROL_ORIGIN, rpId: new URL(data.CONTROL_ORIGIN).hostname,
    databaseUrl: data.CONTROL_DATABASE_URL, encryptionKey: data.CONTROL_KEY_ENCRYPTION_KEY, trustedProxies: data.CONTROL_TRUSTED_PROXIES,
  }
}

/** Only for the command line. The app never needs the owner's address. */
export function ownerUrl() {
  const url = process.env.CONTROL_OWNER_DATABASE_URL
  if (!url) throw new Error('CONTROL_OWNER_DATABASE_URL is not set')
  return url
}
