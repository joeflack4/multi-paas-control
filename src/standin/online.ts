/** The demo nodes as a service of their own (demo-nodes.Dockerfile). Made-up data only. */
import { startStandin } from './server.ts'
import { onlineOptions } from './settings.ts'

const options = onlineOptions(process.env)
const { port, close } = await startStandin(options)
console.log(`Made-up nodes listen on port ${port}${options.events ? `, sending events to ${options.events.url}` : ''}`)
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void close().then(() => process.exit(0)))
