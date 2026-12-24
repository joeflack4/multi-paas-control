/** The real server with a database of its own and the made-up nodes, for one test file. It listens where the file's `baseURL` says. */
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/app.ts'
import { readConfig } from '../src/server/config.ts'
import { connect, type Db } from '../src/server/db.ts'
import { createDatabase, migrate } from '../src/server/migrate.ts'
import { openIntake } from '../src/server/intake.ts'
import { seed, seedIntake } from '../src/server/seed.ts'
import { openDatabase } from '../src/server/start.ts'
import { startStandin } from '../src/standin/server.ts'
import { newSiteKey, sitePublicKey } from '../src/standin/site.ts'
import { test } from './helpers.ts'

export function stack() {
  let server: Server, owner: Db, db: Db, intakeDb: Db, standin: Awaited<ReturnType<typeof startStandin>>
  const siteKey = newSiteKey()
  const name = `test_${randomBytes(6).toString('hex')}`

  test.beforeAll(async ({ baseURL }) => {
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.pathname = `/${name}`
    await createDatabase(url.href)
    await migrate(url.href)
    owner = connect(url.href)
    url.username = 'control_app'
    const config = readConfig({ CONTROL_DEV: '1', CONTROL_ORIGIN: baseURL, CONTROL_DATABASE_URL: url.href, CONTROL_KEY_ENCRYPTION_KEY: randomBytes(32).toString('hex') })
    let keys = {}
    standin = await startStandin({ port: 0, keys: () => keys, wakeMs: 200 })
    keys = await seed(owner, config.encryptionKey, standin.url)
    await seedIntake(owner, standin.eventKeys, sitePublicKey(siteKey))
    db = await openDatabase(config)
    url.username = 'control_intake'
    intakeDb = await openIntake(url.href)
    server = createApp({ config, db, intake: { db: intakeDb }, webDir: fileURLToPath(new URL('../dist/e2e-real', import.meta.url)) }).listen(Number(new URL(baseURL!).port), 'localhost')
    await new Promise((done) => server.once('listening', done))
  })
  test.afterAll(async () => {
    server?.closeAllConnections()
    await new Promise((done) => (server ? server.close(done) : done(null)))
    await standin?.close()
    await db?.end()
    await intakeDb?.end()
    await owner?.end()
    const admin = connect(process.env.TEST_DATABASE_URL!)
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end()
  })
  return { siteKey, get owner() { return owner } }
}
