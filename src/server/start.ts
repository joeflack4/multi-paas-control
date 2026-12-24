import { settleActions } from './actions.ts'
import type { Config } from './config.ts'
import { connect, type Db } from './db.ts'

/** The database for the app, once it's sure that this user can't change the record, or make a person or a passkey. */
export async function openDatabase(config: Config): Promise<Db> {
  const db = connect(config.databaseUrl)
  try {
    const { rows: [may] } = await db.query<{ change: boolean; make: boolean }>(
      `SELECT has_table_privilege('record', 'UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege('record', 'UPDATE') AS change,
        has_any_column_privilege('people', 'INSERT') OR has_any_column_privilege('passkeys', 'INSERT') AS make`)
    if (may?.change) throw new Error('CONTROL_DATABASE_URL is a user that can change the record. Use control_app')
    if (may?.make) throw new Error('CONTROL_DATABASE_URL is a user that can make people or passkeys. Run: npm run control -- migrate')
    await settleActions(db)
    return db
  } catch (error) {
    await db.end()
    throw error
  }
}

/** While the app runs too: an action whose end couldn't be written down doesn't stay open. Returns what ends it. */
export function keepSettling(db: Db, everyMs = 60_000) {
  const timer = setInterval(() => {
    settleActions(db).catch((error: Error & { code?: string }) => console.error('settling actions failed', error.code ?? error.name))
  }, everyMs)
  timer.unref()
  return () => clearInterval(timer)
}
