/** What every part of Control's server has: headers of each answer, and short waits for slow senders. */
import { createServer, type Server } from 'node:http'
import type { Express, RequestHandler } from 'express'
import { CONNECTION } from './caps.ts'

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ')

export const securityHeaders = (dev: boolean): RequestHandler => (_req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Robots-Tag': 'noindex',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    ...(dev ? {} : { 'Strict-Transport-Security': 'max-age=31536000' }),
  })
  next()
}

/** Whoever sends slowly is cut off. Without this, a few of them could hold every place. */
export const webServer = (app: Express, wait = CONNECTION): Server =>
  createServer({ headersTimeout: wait.headersMs, requestTimeout: wait.requestMs, connectionsCheckingInterval: wait.lookEveryMs }, app)

export async function serve(app: Express, { host, port }: { host: string; port: number }, words: string, end: () => Promise<unknown>) {
  const server = webServer(app)
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, host, done) })
  console.log(`Control's server listens on http://${host}:${port}, ${words}`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      // An action at a node may take 20 seconds
      setTimeout(() => process.exit(1), 25_000).unref()
      server.close(() => void end().then(() => process.exit(0)))
      server.closeIdleConnections()
    })
  }
}
