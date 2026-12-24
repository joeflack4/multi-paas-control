import { createApp } from './app.ts'
import { loadFiles, ownerUrl, readConfig } from './config.ts'
import { openIntake } from './intake.ts'
import { createDatabase, migrate } from './migrate.ts'
import { cleanIntake } from './requests.ts'
import { keepSettling, openDatabase } from './start.ts'

loadFiles()
const config = readConfig()
if (config.dev) {
  await createDatabase(ownerUrl())
  await migrate(ownerUrl())
}
const db = await openDatabase(config)
const stopSettling = keepSettling(db)
const intakeDb = config.intakeDatabaseUrl ? await openIntake(config.intakeDatabaseUrl) : undefined
if (!intakeDb) console.log('CONTROL_INTAKE_DATABASE_URL is not set, so nothing is taken in from the site or from nodes')

const clean = () => cleanIntake(db).catch((error: Error & { code?: string }) => console.error('cleaning failed', error.code ?? error.name))
await clean()
setInterval(clean, 24 * 3600_000).unref()

const server = createApp({ config, db, intake: intakeDb && { db: intakeDb } }).listen(config.port, config.host, (error) => {
  if (error) throw error
  console.log(`Control's server listens on http://${config.host}:${config.port}, for pages at ${config.origin}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopSettling()
    // An action at a node may take 20 seconds
    setTimeout(() => process.exit(1), 25_000).unref()
    server.close(() => void Promise.all([db.end(), intakeDb?.end()]).then(() => process.exit(0)))
    server.closeIdleConnections()
  })
}
