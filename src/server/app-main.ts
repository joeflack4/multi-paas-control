/** The app for people. In development it takes in signed messages too. */
import { createApp } from './app.ts'
import { ownerUrl, readConfig, readPart } from './config.ts'
import { openIntake } from './intake.ts'
import { createDatabase, migrate } from './migrate.ts'
import { cleanIntake } from './requests.ts'
import { keepSettling, openDatabase } from './start.ts'
import { serve } from './web.ts'

export async function start() {
  const config = readConfig()
  if (config.dev) {
    await createDatabase(ownerUrl())
    await migrate(ownerUrl())
  }
  const db = await openDatabase(config)
  const stopSettling = keepSettling(db)
  const intakeDb = config.intakeDatabaseUrl ? await openIntake(config.intakeDatabaseUrl) : undefined
  if (readPart() === 'both') {
    if (!intakeDb) console.log('CONTROL_INTAKE_DATABASE_URL is not set, so nothing is taken in from the site or from nodes')
    else if (!config.dev) console.log('This is both parts in one. Online they should be two: set CONTROL_PART to app here, and start another one with intake')
  }

  const clean = () => cleanIntake(db).catch((error: Error & { code?: string }) => console.error('cleaning failed', error.code ?? error.name))
  await clean()
  setInterval(clean, 24 * 3600_000).unref()

  await serve(createApp({ config, db, intake: intakeDb && { db: intakeDb } }), config, `for pages at ${config.origin}`, () => {
    stopSettling()
    return Promise.all([db.end(), intakeDb?.end()])
  })
}
