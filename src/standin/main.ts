/** `npm run dev` starts this. By itself: `npx tsx src/standin/main.ts`. */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startStandin } from './server.ts'

const local = fileURLToPath(new URL('../../.local', import.meta.url))
// Events are off unless asked for, as Control can't take them in yet
const events = process.env.STANDIN_EVENTS === '1' ? { url: process.env.CONTROL_URL ?? 'http://127.0.0.1:4301' } : undefined
const { url } = await startStandin({ port: Number(process.env.CONTROL_STANDIN_PORT ?? 4310), keys: join(local, 'standin-keys.json'), events, eventKeyDir: local })
console.log(`Made-up nodes at ${url}${events ? `, sending events to ${events.url}` : ''}`)
