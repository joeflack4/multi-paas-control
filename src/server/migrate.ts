import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { sha256 } from '../shared/pass.ts'
import { KEPT } from './caps.ts'
import { ROOT } from './config.ts'

/** Applies the numbered files that weren't applied yet, and writes the limits of caps.ts into the database. Run by the owner user. Returns the names it applied. */
export async function migrate(ownerUrl: string, folder = join(ROOT, 'migrations')): Promise<string[]> {
  const client = new pg.Client({ connectionString: ownerUrl })
  await client.connect()
  try {
    await client.query('SELECT pg_advisory_lock(4300, 0)')
    await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, sha256 text NOT NULL, at timestamptz NOT NULL DEFAULT now())')
    const { rows } = await client.query<{ name: string; sha256: string }>('SELECT name, sha256 FROM migrations')
    const applied = new Map(rows.map((r) => [r.name, r.sha256]))
    const done: string[] = []
    for (const name of readdirSync(folder).filter((f) => /^\d{3}_\w+\.sql$/.test(f)).sort()) {
      const sql = readFileSync(join(folder, name), 'utf8')
      const hash = sha256(sql)
      if (applied.has(name)) {
        if (applied.get(name) !== hash) throw new Error(`${name} was changed after it was applied. Write a new file instead`)
        continue
      }
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO migrations (name, sha256) VALUES ($1, $2)', [name, hash])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
      done.push(name)
    }
    if ((await client.query(`SELECT to_regclass('public.caps') IS NOT NULL AS there`)).rows[0].there) {
      await client.query('INSERT INTO caps (name, value) SELECT * FROM unnest($1::text[], $2::int[]) ON CONFLICT (name) DO UPDATE SET value = excluded.value', [Object.keys(KEPT), Object.values(KEPT)])
    }
    return done
  } finally {
    await client.end()
  }
}

/** Development only: makes the database if it isn't there. */
export async function createDatabase(ownerUrl: string) {
  const url = new URL(ownerUrl)
  const name = url.pathname.slice(1)
  if (!/^[a-z][a-z0-9_]{0,60}$/.test(name)) throw new Error('The database name must be plain lower case')
  url.pathname = '/postgres'
  const client = new pg.Client({ connectionString: url.href })
  await client.connect()
  try {
    await client.query(`CREATE DATABASE ${name}`)
  } catch (error) {
    if (!['42P04', '23505'].includes((error as { code?: string }).code ?? '')) throw error
  } finally {
    await client.end()
  }
}
