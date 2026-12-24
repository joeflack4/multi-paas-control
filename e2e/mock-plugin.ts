// `MOCK=1 npx vite` serves the made-up answers, for looking at the pages without a server. Never part of a build.
import type { Plugin } from 'vite'
import { createMock } from './mock-api.ts'

export function mockApi(): Plugin {
  const mock = createMock()
  return {
    name: 'mock-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api', (req, res) => {
        let raw = ''
        req.on('data', (chunk) => (raw += chunk))
        req.on('end', () => {
          const url = new URL(`/api${req.url}`, `http://${req.headers.host}`)
          const reply = mock.handle(req.method ?? 'GET', url, raw ? JSON.parse(raw) : undefined)
          res.writeHead(reply.status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(reply.body))
        })
      })
    },
  }
}
