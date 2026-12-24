/** `npm run dev`: the database, then the made-up nodes (4310), the server (4301) and the pages (4300). Ctrl-C stops them. */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import concurrently from 'concurrently'
import { PORT, start } from './db.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
process.chdir(root)
const has = (file) => existsSync(join(root, file))
const tool = (name) => `"${join(root, 'node_modules', '.bin', name)}"`
const say = (words) => console.log(`[dev] ${words}`)

// Development secrets. What is already set wins
const file = join(root, '.local', 'dev.env')
mkdirSync(join(root, '.local'), { recursive: true })
if (existsSync(file)) process.loadEnvFile(file)
if (!process.env.CONTROL_KEY_ENCRYPTION_KEY) {
  const key = randomBytes(32).toString('base64')
  appendFileSync(file, `\nCONTROL_KEY_ENCRYPTION_KEY=${key}\n`, { mode: 0o600 })
  process.env.CONTROL_KEY_ENCRYPTION_KEY = key
  say('Made a new CONTROL_KEY_ENCRYPTION_KEY in .local/dev.env')
}
process.env.CONTROL_DEV = '1'

// The database is shared between worktrees, so it is only stopped if it is started here
const listening = await new Promise((resolve) => {
  const socket = connect(PORT, '127.0.0.1', () => { socket.end(); resolve(true) })
  socket.on('error', () => resolve(false))
})
let ours = false
try {
  start()
  ours = !listening
} catch (error) {
  say(`The database did not start: ${error.message}`)
}
const stopDatabase = () => { if (ours) spawnSync(process.execPath, [join(root, 'scripts', 'db.mjs'), 'stop'], { stdio: 'inherit' }) }

for (const [needs, args] of [['src/server/cli.ts', ['migrate']], ['src/server/seed.ts', []]]) {
  if (!has(needs)) { say(`${needs} isn't there yet, so it is skipped`); continue }
  const { status } = spawnSync(join(root, 'node_modules', '.bin', 'tsx'), [needs, ...args], { stdio: 'inherit' })
  if (status !== 0) {
    say(`${needs} failed`)
    stopDatabase()
    process.exit(1)
  }
}

const parts = [
  { name: 'nodes', needs: 'src/standin/main.ts', command: `${tool('tsx')} src/standin/main.ts` },
  { name: 'server', needs: 'src/server/main.ts', command: `${tool('tsx')} watch src/server/main.ts`, env: { CONTROL_PORT: '4301' } },
  { name: 'web', needs: 'src/web/index.html', command: tool('vite') },
].filter(({ needs }) => has(needs) || (say(`${needs} isn't there yet, so it is skipped`), false))

const { result } = concurrently(parts.map(({ needs: _, ...part }) => part), { prefix: 'name', killOthersOn: ['success', 'failure'] })
await result.catch(() => { process.exitCode = 1 })
stopDatabase()
