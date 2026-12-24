/** `npm run dev` starts this. By itself: `npx tsx src/standin/main.ts`. */
import { fileURLToPath } from 'node:url'
import { startStandin } from './server.ts'

const keys = fileURLToPath(new URL('../../.local/standin-keys.json', import.meta.url))
const { url } = await startStandin({ port: Number(process.env.CONTROL_STANDIN_PORT ?? 4310), keys })
console.log(`Made-up nodes at ${url}`)
