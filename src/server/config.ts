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

/** What this process is. `app`: for people. `intake`: only takes in signed messages from strangers. `both`: for development. */
const Part = z.enum(['app', 'intake', 'both'])
export type Part = z.infer<typeof Part>

type Env = Record<string, string | undefined>
const notSet = z.string().optional()
/** For both parts. */
const base = {
  CONTROL_DEV: on,
  CONTROL_PART: Part.optional(),
  CONTROL_HOST: z.string().default('127.0.0.1'),
  CONTROL_PORT: z.coerce.number().int().min(0).max(65535).default(4301),
  CONTROL_TRUSTED_PROXIES: z.coerce.number().int().min(0).max(5).optional(),
  CONTROL_OWNER_DATABASE_URL: notSet,
  NODE_TLS_REJECT_UNAUTHORIZED: notSet,
}
type Refuse = (name: string, message: string) => void
/** What has to hold for every part outside development. */
function online(env: { CONTROL_TRUSTED_PROXIES?: number; NODE_TLS_REJECT_UNAUTHORIZED?: string }, refuse: Refuse) {
  // This server speaks plain http, so online a proxy always stands in front. Without the number, all strangers and the owner look like one
  if (!env.CONTROL_TRUSTED_PROXIES) refuse('CONTROL_TRUSTED_PROXIES', 'must say how many proxies stand in front of the server, 1 to 5')
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') refuse('NODE_TLS_REJECT_UNAUTHORIZED', 'must not be 0: that switches off all checks of certificates')
}

/** Whoever breaks into the part that strangers reach must find nothing that opens the rest, so it doesn't even start with it. */
const IntakeEnv = z.object({
  ...base, CONTROL_INTAKE_DATABASE_URL: z.string().min(1), CONTROL_DATABASE_URL: notSet, CONTROL_KEY_ENCRYPTION_KEY: notSet,
}).superRefine((env, ctx) => {
  const refuse: Refuse = (name, message) => ctx.addIssue({ code: 'custom', path: [name], message })
  for (const name of ['CONTROL_DATABASE_URL', 'CONTROL_KEY_ENCRYPTION_KEY', 'CONTROL_OWNER_DATABASE_URL'] as const) if (env[name]) refuse(name, 'must not be set for the intake')
  if (env.CONTROL_DEV) return
  online(env, refuse)
  if (!verifiesTls(env.CONTROL_INTAKE_DATABASE_URL)) refuse('CONTROL_INTAKE_DATABASE_URL', TLS_WORDS)
})

const AppEnv = z.object({
  ...base,
  CONTROL_ORIGIN: z.url(),
  CONTROL_DATABASE_URL: z.string().min(1),
  CONTROL_INTAKE_DATABASE_URL: z.string().default('').transform((url) => url || undefined),
  CONTROL_KEY_ENCRYPTION_KEY: Key,
}).superRefine((env, ctx) => {
  const refuse: Refuse = (name, message) => ctx.addIssue({ code: 'custom', path: [name], message })
  if (env.CONTROL_PART === 'app' && env.CONTROL_INTAKE_DATABASE_URL) refuse('CONTROL_INTAKE_DATABASE_URL', 'must not be set for the app. Only the intake needs it')
  if (env.CONTROL_PART === 'both' && !env.CONTROL_INTAKE_DATABASE_URL) refuse('CONTROL_INTAKE_DATABASE_URL', 'must be set, as this is the intake too')
  const { protocol, hostname, origin } = new URL(env.CONTROL_ORIGIN)
  const wrong = (message: string) => ctx.addIssue({ code: 'custom', path: ['CONTROL_ORIGIN'], message })
  if (origin !== env.CONTROL_ORIGIN) wrong('must be only scheme, host and port')
  if (env.CONTROL_DEV && hostname !== 'localhost') wrong('must be localhost when CONTROL_DEV=1')
  if (env.CONTROL_DEV) return
  if (protocol !== 'https:') wrong('must be https')
  online(env, refuse)
  // Left out, one server could quietly be both parts. The intake never gets here without saying so
  if (!env.CONTROL_PART) refuse('CONTROL_PART', 'must say which part this is: app, intake or both')
  if (env.CONTROL_OWNER_DATABASE_URL) refuse('CONTROL_OWNER_DATABASE_URL', 'must not be set for the app. Only the command line needs it')
  if (!verifiesTls(env.CONTROL_DATABASE_URL)) refuse('CONTROL_DATABASE_URL', TLS_WORDS)
  if (env.CONTROL_INTAKE_DATABASE_URL && !verifiesTls(env.CONTROL_INTAKE_DATABASE_URL)) refuse('CONTROL_INTAKE_DATABASE_URL', TLS_WORDS)
})

export interface IntakeConfig { dev: boolean; host: string; port: number; trustedProxies: number; intakeDatabaseUrl: string }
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
  if (process.env.CONTROL_PART !== 'app') process.env.CONTROL_INTAKE_DATABASE_URL ??= DEV_INTAKE_DATABASE
  if (process.env.CONTROL_PART === 'intake') return // The rest it must not have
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

function check<S extends z.ZodType>(schema: S, env: Env): z.output<S> {
  // The image sets NODE_ENV=production. Development means made-up nodes and http cookies, so it can't be switched on there
  if (env.NODE_ENV === 'production' && env.CONTROL_DEV === '1') throw new Error('Settings are wrong. CONTROL_DEV: must not be 1 when NODE_ENV=production')
  // Hosts such as Cloud Run say the port as PORT
  const { data, error } = schema.safeParse({ ...env, CONTROL_PORT: env.CONTROL_PORT ?? env.PORT, CONTROL_PART: env.CONTROL_PART || undefined })
  // Names and messages only: a value may be a secret
  if (error) throw new Error(`Settings are wrong. ${error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('. ')}`)
  return data
}

/** Not said: both in development. Online it's what the settings are for, and `both` only if the intake's database is given too. */
export function readPart(env: Env = process.env): Part {
  const said = check(z.object({ CONTROL_PART: Part.optional() }), env).CONTROL_PART
  return said ?? (env.CONTROL_DEV === '1' || env.CONTROL_INTAKE_DATABASE_URL ? 'both' : 'app')
}

export function readIntakeConfig(env: Env = process.env): IntakeConfig {
  const data = check(IntakeEnv, env)
  return { dev: data.CONTROL_DEV, host: data.CONTROL_HOST, port: data.CONTROL_PORT, trustedProxies: data.CONTROL_TRUSTED_PROXIES ?? 0, intakeDatabaseUrl: data.CONTROL_INTAKE_DATABASE_URL }
}

export function readConfig(env: Env = process.env): Config {
  const data = check(AppEnv, env)
  return {
    dev: data.CONTROL_DEV, host: data.CONTROL_HOST, port: data.CONTROL_PORT, origin: data.CONTROL_ORIGIN, rpId: new URL(data.CONTROL_ORIGIN).hostname,
    databaseUrl: data.CONTROL_DATABASE_URL, intakeDatabaseUrl: data.CONTROL_INTAKE_DATABASE_URL, encryptionKey: data.CONTROL_KEY_ENCRYPTION_KEY, trustedProxies: data.CONTROL_TRUSTED_PROXIES ?? 0,
  }
}

/** For a command that needs only this setting, and not all the app's. */
export function encryptionKey(env: Record<string, string | undefined> = process.env): Buffer {
  const { data } = Key.safeParse(env.CONTROL_KEY_ENCRYPTION_KEY ?? '')
  if (!data) throw new Error('CONTROL_KEY_ENCRYPTION_KEY is not set, or is not 32 bytes as base64 or hex')
  return data
}

/** Only for the command line. The app never needs the owner's address. */
export function ownerUrl() {
  const url = process.env.CONTROL_OWNER_DATABASE_URL
  if (!url) throw new Error('CONTROL_OWNER_DATABASE_URL is not set')
  if (process.env.CONTROL_DEV !== '1' && !verifiesTls(url)) throw new Error(`CONTROL_OWNER_DATABASE_URL ${TLS_WORDS}`)
  return url
}
