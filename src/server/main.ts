import { createApp } from './app.ts'
import { loadFiles, ownerUrl, readConfig } from './config.ts'
import { createDatabase, migrate } from './migrate.ts'
import { keepSettling, openDatabase } from './start.ts'

loadFiles()
const config = readConfig()
if (config.dev) {
  await createDatabase(ownerUrl())
  await migrate(ownerUrl())
}
const db = await openDatabase(config)
const stopSettling = keepSettling(db)
const server = createApp({ config, db }).listen(config.port, config.host, (error) => {
  if (error) throw error
  console.log(`Control's server listens on http://${config.host}:${config.port}, for pages at ${config.origin}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopSettling()
    // An action at a node may take 20 seconds
    setTimeout(() => process.exit(1), 25_000).unref()
    server.close(() => void db.end().then(() => process.exit(0)))
    server.closeIdleConnections()
  })
}
