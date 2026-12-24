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

const TLS_WORDS = 'must be an address with sslmode=verify-full'
/** Does the database driver check the certificate and the name for this address? */
function verifiesTls(url: string) {
  if (!URL.canParse(url)) return false
  const { searchParams } = new URL(url)
  const modes = searchParams.getAll('sslmode')
  return modes.length === 1 && modes[0] === 'verify-full' && !searchParams.has('uselibpqcompat')
}

const Env = z.object({
  CONTROL_DEV: on,
  CONTROL_HOST: z.string().default('127.0.0.1'),
  CONTROL_PORT: z.coerce.number().int().min(0).max(65535).default(4301),
  CONTROL_ORIGIN: z.url(),
  CONTROL_DATABASE_URL: z.string().min(1),
  CONTROL_INTAKE_DATABASE_URL: z.string().default('').transform((url) => url || undefined),
  CONTROL_KEY_ENCRYPTION_KEY: Key,
  CONTROL_TRUSTED_PROXIES: z.coerce.number().int().min(0).max(5).optional(),
  CONTROL_OWNER_DATABASE_URL: z.string().optional(),
  NODE_TLS_REJECT_UNAUTHORIZED: z.string().optional(),
}).superRefine((env, ctx) => {
  const { protocol, hostname, origin } = new URL(env.CONTROL_ORIGIN)
  const wrong = (message: string) => ctx.addIssue({ code: 'custom', path: ['CONTROL_ORIGIN'], message })
  if (origin !== env.CONTROL_ORIGIN) wrong('must be only scheme, host and port')
  if (env.CONTROL_DEV && hostname !== 'localhost') wrong('must be localhost when CONTROL_DEV=1')
  if (env.CONTROL_DEV) return
  if (protocol !== 'https:') wrong('must be https')
  const refuse = (name: keyof typeof env, message: string) => ctx.addIssue({ code: 'custom', path: [name], message })
  // This server speaks plain http, so online a proxy always stands in front. Without the number, all strangers and the owner look like one
  if (!env.CONTROL_TRUSTED_PROXIES) refuse('CONTROL_TRUSTED_PROXIES', 'must say how many proxies stand in front of the server, 1 to 5')
  if (env.CONTROL_OWNER_DATABASE_URL) refuse('CONTROL_OWNER_DATABASE_URL', 'must not be set for the app. Only the command line needs it')
  if (!verifiesTls(env.CONTROL_DATABASE_URL)) refuse('CONTROL_DATABASE_URL', TLS_WORDS)
  if (env.CONTROL_INTAKE_DATABASE_URL && !verifiesTls(env.CONTROL_INTAKE_DATABASE_URL)) refuse('CONTROL_INTAKE_DATABASE_URL', TLS_WORDS)
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') refuse('NODE_TLS_REJECT_UNAUTHORIZED', 'must not be 0: that switches off all checks of certificates')
})

export interface Config {
  dev: boolean; host: string; port: number; origin: string; rpId: string
  databaseUrl: string; intakeDatabaseUrl?: string; encryptionKey: Buffer; trustedProxies: number
}

export const DEV_DATABASE = 'postgresql://control_app@127.0.0.1:5544/control'
export const DEV_INTAKE_DATABASE = 'postgresql://control_intake@127.0.0.1:5544/control'
export const DEV_OWNER_DATABASE = 'postgresql://postgres@127.0.0.1:5544/control'

/** Reads .env, and in development .local/dev.env, where a missing key is made. What is already set wins. */
export function loadFiles() {
  const load = (file: string) => { if (existsSync(file)) process.loadEnvFile(file) }
  load(join(ROOT, '.env'))
  if (process.env.CONTROL_DEV !== '1' || process.env.NODE_ENV === 'production') return
  const file = join(LOCAL, 'dev.env')
  load(file)
  process.env.CONTROL_ORIGIN ??= 'http://localhost:4300'
  process.env.CONTROL_DATABASE_URL ??= DEV_DATABASE
  process.env.CONTROL_INTAKE_DATABASE_URL ??= DEV_INTAKE_DATABASE
  process.env.CONTROL_OWNER_DATABASE_URL ??= DEV_OWNER_DATABASE
  if (!process.env.CONTROL_KEY_ENCRYPTION_KEY) {
    const key = randomBytes(32).toString('base64')
    mkdirSync(LOCAL, { recursive: true })
    appendFileSync(file, `\nCONTROL_KEY_ENCRYPTION_KEY=${key}\n`, { mode: 0o600 })
    process.env.CONTROL_KEY_ENCRYPTION_KEY = key
  }
}

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  // The image sets NODE_ENV=production. Development means made-up nodes and http cookies, so it can't be switched on there
  if (env.NODE_ENV === 'production' && env.CONTROL_DEV === '1') throw new Error('Settings are wrong. CONTROL_DEV: must not be 1 when NODE_ENV=production')
  // Hosts such as Cloud Run say the port as PORT
  const { data, error } = Env.safeParse({ ...env, CONTROL_PORT: env.CONTROL_PORT ?? env.PORT })
  // Names and messages only: a value may be a secret
  if (!data) throw new Error(`Settings are wrong. ${error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('. ')}`)
  return {
    dev: data.CONTROL_DEV, host: data.CONTROL_HOST, port: data.CONTROL_PORT, origin: data.CONTROL_ORIGIN, rpId: new URL(data.CONTROL_ORIGIN).hostname,
    databaseUrl: data.CONTROL_DATABASE_URL, intakeDatabaseUrl: data.CONTROL_INTAKE_DATABASE_URL, encryptionKey: data.CONTROL_KEY_ENCRYPTION_KEY, trustedProxies: data.CONTROL_TRUSTED_PROXIES ?? 0,
  }
}

/** Only for the command line. The app never needs the owner's address. */
export function ownerUrl() {
  const url = process.env.CONTROL_OWNER_DATABASE_URL
  if (!url) throw new Error('CONTROL_OWNER_DATABASE_URL is not set')
  if (process.env.CONTROL_DEV !== '1' && !verifiesTls(url)) throw new Error(`CONTROL_OWNER_DATABASE_URL ${TLS_WORDS}`)
  return url
}
