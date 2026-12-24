import { beforeAll, expect, test } from 'vitest'
import { migrate } from '../../src/server/migrate.ts'
import { addLine, checkRecord, readLines } from '../../src/server/record.ts'
import { openDatabase } from '../../src/server/start.ts'
import { database, testConfig } from './helpers.ts'

let d: Awaited<ReturnType<typeof database>>
beforeAll(async () => { d = await database() })
const add = (what: string, reason?: string) => addLine(d.db, { person: { id: 'p', name: 'Zoë "Z" \\ Test' }, kind: 'test.line', what, reason, outcome: 'ok' })

test('lines added at the same time still form one chain', async () => {
  await Promise.all(Array.from({ length: 40 }, (_, i) => add(`line ${i}`)))
  await add('odd: é 😀 \t \u007f \u2028 / <b>', 'a\nb')
  expect(await checkRecord(d.db)).toEqual({ ok: true, lines: 41, broken_at: null })
  const { lines, next } = await readLines(d.db, { limit: 10, kind: 'test' })
  expect(lines.map((l) => l.n)).toEqual([41, 40, 39, 38, 37, 36, 35, 34, 33, 32])
  expect((await readLines(d.db, { limit: 50, before: next! })).lines).toHaveLength(31)
  expect((await readLines(d.db, { limit: 50, kind: 'tes' })).lines).toHaveLength(0)
})

test('the app can only read and add, and the database decides the number, time and hash', async () => {
  for (const sql of [`UPDATE record SET what = 'x'`, 'DELETE FROM record', 'TRUNCATE record', 'ALTER TABLE record DISABLE TRIGGER ALL', 'DROP TABLE record', 'SET session_replication_role = replica', 'CREATE TABLE x (a int)']) {
    await expect(d.db.query(sql), sql).rejects.toMatchObject({ code: '42501' })
  }
  await d.db.query(`INSERT INTO record (n, at, person, kind, what, outcome, before_hash, hash) VALUES (1000, '2020-01-01', 'x', 'test.forged', 'x', 'ok', 'x', 'x')`)
  const { rows: [last] } = await d.db.query('SELECT n, at FROM record ORDER BY n DESC LIMIT 1')
  expect(last.n).toBe(42)
  expect(Date.now() - last.at).toBeLessThan(10_000)
  expect((await checkRecord(d.db)).ok).toBe(true)
})

test('the owner is refused too, and is found out after going around that', async () => {
  for (const sql of [`UPDATE record SET what = 'x' WHERE n = 5`, 'DELETE FROM record WHERE n = 5', 'TRUNCATE record']) await expect(d.owner.query(sql), sql).rejects.toThrow('only be added to')
  const change = async (sql: string) => {
    const client = await d.owner.connect()
    try {
      await client.query('BEGIN; ALTER TABLE record DISABLE TRIGGER ALL')
      await client.query(sql)
      const found = await checkRecord(client as never)
      await client.query('ROLLBACK')
      return found.broken_at
    } finally { client.release() }
  }
  expect(await change(`UPDATE record SET what = 'x' WHERE n = 5`)).toBe(5)
  expect(await change(`UPDATE record SET at = at + interval '1 hour' WHERE n = 7`)).toBe(7)
  expect(await change(`UPDATE record SET hash = repeat('a', 64) WHERE n = 6`)).toBe(6)
  expect(await change('DELETE FROM record WHERE n = 1')).toBe(1)
  expect(await change('DELETE FROM record WHERE n = 20')).toBe(20)
  expect(await change(`INSERT INTO record SELECT 0, at, person_id, person, kind, node_id, node_label, client_id, action_id, what, reason, outcome, before_hash, hash FROM record WHERE n = 1`)).toBe(1)
  expect(await change('SELECT 1')).toBeNull()
})

test('the server refuses to start as a user that can change the record', async () => {
  await expect(openDatabase({ ...testConfig(), databaseUrl: d.ownerUrl })).rejects.toThrow('can change the record')
  await (await openDatabase({ ...testConfig(), databaseUrl: d.appUrl })).end()
})

test('migrations run once', async () => {
  expect(await migrate(d.ownerUrl)).toEqual([])
})

test('settings: wrong ones are named without their value', () => {
  expect(() => testConfig({ CONTROL_KEY_ENCRYPTION_KEY: 'too-short-secret' })).toThrow(/^(?!.*too-short-secret).*CONTROL_KEY_ENCRYPTION_KEY/)
  expect(() => testConfig({ CONTROL_DEV: '0' })).toThrow('must be https')
  expect(() => testConfig({ CONTROL_ORIGIN: 'https://control.example.com' })).toThrow('must be localhost')
})
