/** `npm run dev` starts this. By itself: `npx tsx src/standin/main.ts`. */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startStandin } from './server.ts'

const local = fileURLToPath(new URL('../../.local', import.meta.url))
const events = process.env.STANDIN_EVENTS !== '0' ? { url: process.env.CONTROL_URL ?? 'http://127.0.0.1:4301' } : undefined
const { url } = await startStandin({ port: Number(process.env.CONTROL_STANDIN_PORT ?? 4310), keys: join(local, 'standin-keys.json'), events, eventKeyDir: local, testHelpers: process.env.STANDIN_TEST_HELPERS === '1' })
console.log(`Made-up nodes at ${url}${events ? `, sending events to ${events.url}` : ''}`)
