import { existsSync } from 'node:fs'
import { join } from 'node:path'
import express from 'express'
import { z } from 'zod'
import { actionRoutes } from './actions.ts'
import { callRoutes } from './call.ts'
import { authRoutes } from './auth.ts'
import { callHistoryRoutes } from './calls.ts'
import { clientRoutes } from './clients.ts'
import { ROOT, type Config } from './config.ts'
import type { Db } from './db.ts'
import { eventRoutes } from './events.ts'
import { mount, onError, Refused, route, sameSite } from './http.ts'
import { intakeRoutes, type IntakeOptions } from './intake.ts'
import { nodeClient, type NodeClientOptions } from './node-client.ts'
import { nodeRoutes } from './nodes.ts'
import { checkRecord, readLines } from './record.ts'
import { requestRoutes } from './requests.ts'
import { setupRoutes } from './setups.ts'

export interface AppOptions { config: Config; db: Db; webDir?: string; signInsPerMinute?: number; client?: Partial<NodeClientOptions>; intake?: IntakeOptions }

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ')

const text = z.string().min(1).max(120)
const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)

const baseRoutes = [
  route('get', '/api/health', 'anyone', z.object({}), async ({ db }) => {
    await db.query('SELECT 1')
    return { ok: true }
  }),
  route('get', '/api/record', { role: 'viewer' }, z.strictObject({
    node: text.optional(), client: text.optional(), person: text.optional(), kind: text.optional(), before: id.optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
  }), ({ db, only }, filter) => {
    if (only && filter.client && filter.client !== only) throw new Refused(404, 'not_found', 'There is no such client')
    return readLines(db, only ? { ...filter, client: only } : filter)
  }),
  route('get', '/api/record/check', { role: 'viewer' }, z.strictObject({}), ({ db }) => checkRecord(db)),
]

export function allRoutes({ config, db, signInsPerMinute = config.dev ? 300 : 20, client }: AppOptions) {
  const ask = nodeClient({ db, encryptionKey: config.encryptionKey, dev: config.dev, ...client })
  return [...baseRoutes, ...authRoutes(signInsPerMinute), ...nodeRoutes(ask), ...actionRoutes(ask), ...callRoutes(ask), ...clientRoutes(), ...callHistoryRoutes(), ...eventRoutes(), ...requestRoutes(), ...setupRoutes(ask)]
}

export function createApp(options: AppOptions) {
  const { config, db, webDir = join(ROOT, 'dist', 'web') } = options
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustedProxies)
  app.set('query parser', 'simple')

  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Robots-Tag': 'noindex',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      ...(config.dev ? {} : { 'Strict-Transport-Security': 'max-age=31536000' }),
    })
    next()
  })

  // For signed messages only: no session, no person, and a database user of its own
  if (options.intake) app.use('/intake', intakeRoutes(options.intake))
  app.use('/intake', (_req, res) => { res.status(404).json({ error: 'There is nothing here.', code: 'not_found' }) })

  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() }, sameSite(config), express.json({ limit: '64kb' }))
  mount(app, allRoutes(options), config, db)
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'There is nothing here.', code: 'not_found' }) })
  app.use('/robots.txt', (_req, res) => { res.type('text/plain').send('User-agent: *\nDisallow: /\n') })

  const page = join(webDir, 'index.html')
  if (existsSync(page)) {
    // Vite puts a hash in the name of what it builds, so those files never change
    app.use('/assets', express.static(join(webDir, 'assets'), { immutable: true, maxAge: '1y', index: false, fallthrough: false }))
    app.use(express.static(webDir, { index: false, setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache') } }))
    app.get('/{*path}', (_req, res) => { res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: webDir }) })
  }
  app.use(onError(config))
  return app
}
