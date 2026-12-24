/** The part that strangers can reach, by itself. It has no pages, no sign-in, no key that opens a node, and a database user with a few functions. */
import express from 'express'
import type { IntakeConfig } from './config.ts'
import { intakeRoutes, type IntakeOptions } from './intake.ts'
import { securityHeaders } from './web.ts'

export function createIntakeApp({ dev, trustedProxies }: Pick<IntakeConfig, 'dev' | 'trustedProxies'>, intake: IntakeOptions) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', trustedProxies)
  app.set('query parser', 'simple')
  app.use(securityHeaders(dev))
  app.use('/intake', intakeRoutes(intake))
  app.get('/api/health', (_req, res, next) => {
    intake.db.query('SELECT 1').then(() => res.set('Cache-Control', 'no-store').json({ ok: true }), next)
  })
  app.use((_req, res) => { res.status(404).json({ error: 'There is nothing here.', code: 'not_found' }) })
  app.use(((error: { name?: string; code?: string }, _req, res, _next) => {
    console.error('intake failed', error.name ?? 'Error', error.code ?? '')
    if (res.headersSent) return void res.destroy()
    res.status(500).json({ error: 'Something went wrong in Control.', code: 'failed' })
  }) satisfies express.ErrorRequestHandler)
  return app
}
