/** The list of who did what. It can only grow. The database fills in the number, the time and the hashes (migrations/001_base.sql). */
import type { RecordCheck, RecordLine } from '../shared/api.ts'
import { sha256 } from '../shared/pass.ts'
import { ownLines, ownWords } from './call-view.ts'
import type { Client, Db } from './db.ts'

export interface NewLine {
  person: { id: string | null; name: string }
  kind: string; what: string; outcome: RecordLine['outcome']
  node?: { id: string; label: string; client_id: string }
  reason?: string; action_id?: string
  client_id?: string // For a line about a client and no node
}
/** Returns the number of the line. */
export async function addLine(db: Client, line: NewLine): Promise<number> {
  const { rows: [row] } = await db.query<{ n: number }>(
    `INSERT INTO record (person_id, person, kind, node_id, node_label, client_id, action_id, what, reason, outcome) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING n`,
    [line.person.id, line.person.name, line.kind, line.node?.id, line.node?.label, line.node?.client_id ?? line.client_id, line.action_id, line.what, line.reason, line.outcome],
  )
  return row!.n
}

export interface RecordFilter { node?: string; client?: string; person?: string; kind?: string; before?: number; limit: number }
/** `kind` may be the first part, such as "auth". `person` is an id or a name. `only`: the client of the call view, and then a page may be shorter. */
export async function readLines(db: Db, f: RecordFilter, only: string | null = null): Promise<{ lines: RecordLine[]; next: number | null }> {
  const { rows } = await db.query<RecordLine>(
    `SELECT n, at, person, kind, node_id, node_label, client_id, what, reason, outcome FROM record
     WHERE ($1::text IS NULL OR node_id = $1) AND ($2::text IS NULL OR client_id = $2) AND ($3::text IS NULL OR person_id = $3 OR person = $3)
       AND ($4::text IS NULL OR kind = $4 OR starts_with(kind, $4 || '.')) AND ($5::bigint IS NULL OR n < $5)
     ORDER BY n DESC LIMIT $6`,
    [f.node, only ?? f.client, f.person, f.kind, f.before, f.limit + 1],
  )
  const lines = rows.slice(0, f.limit)
  return { lines: ownLines(await ownWords(db, only), lines), next: rows.length > f.limit ? lines.at(-1)!.n : null }
}

interface Row { n: number; at: Date; before_hash: string; hash: string; [column: string]: unknown }
const COLUMNS = ['person_id', 'person', 'kind', 'node_id', 'node_label', 'client_id', 'action_id', 'what', 'reason', 'outcome']

/** As Postgres writes a jsonb list of text and numbers. */
export const lineHash = (row: Row) =>
  sha256(`[${[row.before_hash, row.n, row.at.toISOString(), ...COLUMNS.map((c) => row[c])].map((v) => JSON.stringify(v ?? null)).join(', ')}]`)

/**
 * Works out every hash again, here and not in the database. Finds a line that was changed, added in between or taken out.
 * It can't see that the newest lines were cut off: that needs a copy elsewhere (issue 30).
 */
export async function checkRecord(db: Db): Promise<RecordCheck> {
  let n = 0
  let after = Number.MIN_SAFE_INTEGER // Also finds a line put in front
  let before = '0'.repeat(64)
  for (;;) {
    const { rows } = await db.query<Row>(`SELECT n, at, before_hash, hash, ${COLUMNS.join(', ')} FROM record WHERE n > $1 ORDER BY n LIMIT 2000`, [after])
    for (const row of rows) {
      if (row.n !== n + 1 || row.before_hash !== before || row.hash !== lineHash(row)) return { ok: false, lines: n, broken_at: n + 1 }
      n = row.n
      before = row.hash
      after = n
    }
    if (rows.length < 2000) return { ok: true, lines: n, broken_at: null }
  }
}
