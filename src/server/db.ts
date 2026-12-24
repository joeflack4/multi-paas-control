import pg from 'pg'

pg.types.setTypeParser(pg.types.builtins.INT8, Number)

export type Db = pg.Pool
export type Client = pg.Pool | pg.PoolClient

export function connect(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 })
  // An idle connection that breaks is replaced. Without this it would stop the process
  pool.on('error', (error: Error & { code?: string }) => console.error('database connection lost', error.code ?? error.name))
  return pool
}

export async function tx<T>(db: Db, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  let broken = false
  try {
    await client.query('BEGIN')
    const value = await work(client)
    await client.query('COMMIT')
    return value
  } catch (error) {
    await client.query('ROLLBACK').catch(() => { broken = true })
    throw error
  } finally {
    client.release(broken)
  }
}
