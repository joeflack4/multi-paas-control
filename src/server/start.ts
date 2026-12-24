import { settleActions } from './actions.ts'
import type { Config } from './config.ts'
import { connect, type Db } from './db.ts'

/** The database for the app, once it's sure that this user can't change the record. */
export async function openDatabase(config: Config): Promise<Db> {
  const db = connect(config.databaseUrl)
  try {
    const { rows: [may] } = await db.query<{ change: boolean }>(
      `SELECT has_table_privilege('record', 'UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege('record', 'UPDATE') AS change`)
    if (may?.change) throw new Error('CONTROL_DATABASE_URL is a user that can change the record. Use control_app')
    await settleActions(db)
    return db
  } catch (error) {
    await db.end()
    throw error
  }
}
