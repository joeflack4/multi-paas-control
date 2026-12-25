/**
 * Alerts across clients (docs/alerts.md). The database works them out and holds one for each problem (migrations/007_alerts.sql):
 * as events and payments arrive, and here when a node's state is kept or somebody looks. Nothing here asks a node.
 */
import { z } from 'zod'
import type { Alert, AlertKind } from '../shared/api.ts'
import { tx, type Client, type Db } from './db.ts'
import { Refused, route } from './http.ts'
import { addLine } from './record.ts'
import { dollars, plural } from './words.ts'

const failedOf = (what: string) => (error: Error & { code?: string }) => console.error(`${what} failed`, error.code ?? error.name)

/** One node, after what is kept of it changed. It never breaks what was being done: the next look works them out again. */
export const checkNodeAlerts = (db: Db, nodeId: string) => db.query('SELECT alerts_check_node($1)', [nodeId]).then(() => {}, failedOf('alerts'))

/**
 * Every alert, worked out again from what Control has. Asks no node. Some things become a problem only by waiting, such as an approval,
 * so this runs when somebody looks. It's the one function for a timer to call, once Control has one (issue 65).
 */
export async function checkAlerts(db: Db): Promise<void> {
  const nodes = await db.query<{ id: string }>('SELECT id FROM nodes ORDER BY id')
  for (const { id } of nodes.rows) await db.query('SELECT alerts_check_node($1)', [id])
  const clients = await db.query<{ id: string }>('SELECT client_id AS id FROM site_customers UNION SELECT client_id FROM alerts WHERE node_id IS NULL AND closed_at IS NULL ORDER BY id')
  for (const { id } of clients.rows) await db.query('SELECT alerts_check_client($1)', [id])
}

interface Row {
  id: number; kind: AlertKind; what: string; level: Alert['level']; sure: keyof typeof SURE; facts: Record<string, unknown>
  client_id: string; client_name: string; node_id: string | null; node_label: string | null
  since: Date; known_at: Date; came_back: number; closed_at: Date | null; closed_why: keyof typeof WHY | null
  seen_at: Date | null; seen_by: string | null; problem: string | null; off: boolean | null
}

const SURE = {
  answered: 'Sure, as of the node’s last answer',
  reported: 'The node reported it itself. Control hasn’t asked it since',
  no_answer: 'Likely: one try got no answer. It may be a network fault, or a node that is still waking up',
  site: 'The public site said so',
}
const WHY = {
  healthy: 'The node is healthy again, as it last said', switched_off: 'The client switched the connection off, so it isn’t counted as down. How the node is isn’t known',
  client_paused: 'The client is paused', client_ended: 'The client has ended', fewer_failures: 'Few runs fail now: under 3, or under one in ten', below_limit: 'Below 80% of the limit now',
  new_day: 'A new day (UTC) began, so the count started again', not_waiting: 'No run has waited for an hour or more', paid: 'The site says that payment works again', no_plan: 'The site says there is no payment due any more',
}
const LIMITS: Record<string, string> = { usd_per_day: 'Today’s cost limit', usd_per_day_per_company: 'Today’s cost limit for one company' }

/** What is wrong, from numbers and known words only. */
function words({ kind, what, facts, node_id, client_id }: Row): Pick<Alert, 'title' | 'detail' | 'to'> {
  const n = (name: string) => (typeof facts[name] === 'number' ? facts[name] : null)
  const node = `/nodes/${node_id}`
  if (kind === 'down') {
    if (facts.cause === 'no_answer') return { title: 'The node doesn’t answer', detail: 'Control’s last try got no answer', to: node }
    if (facts.cause === 'fault') return { title: 'The node has a fault', detail: 'It answers, but says it has a fault, such as no database', to: node }
    const services = n('services') ?? 1
    return { title: 'Part of the node is down', detail: `${plural(services, 'service is', 'services are')} not healthy`, to: node }
  }
  if (kind === 'failures') {
    const failed = n('failed') ?? 0, runs = n('runs')
    return { title: 'Many runs fail', detail: runs === null ? `${plural(failed, 'run')} failed within an hour` : `${failed} of ${plural(runs, 'run')} failed in 24 hours`, to: `${node}/runs?status=failed` }
  }
  if (kind === 'limit') {
    const used = n('used'), top = n('limit')
    return {
      title: `${LIMITS[what] ?? 'A limit'} is ${facts.state === 'reached' ? 'reached' : 'near'}`,
      detail: used === null || top === null ? 'The node didn’t say how much' : `${dollars(used)} of ${dollars(top)} used`,
      to: `${node}/limits`,
    }
  }
  if (kind === 'approval') {
    const waiting = n('waiting') ?? 1
    return { title: 'An approval waits long', detail: `${plural(waiting, 'run waits', 'runs wait')} for a person, the oldest for an hour or more`, to: `${node}/runs?status=waiting_for_approval` }
  }
  return { title: 'A payment failed', detail: facts.real === true ? 'For real money' : 'Test or stand-in mode: no real money', to: `/clients/${client_id}` }
}

/** Why nothing newer can be known now, so an open one stays. */
function cantCheck(row: Row) {
  if (!row.node_id || row.closed_at) return null
  if (row.off) return 'The connection is switched off, so this can’t be checked. It stays open until an answer says otherwise'
  if (row.problem && row.kind !== 'down') return 'The last try to ask the node failed, so this can’t be checked. It stays open until an answer says otherwise'
  return null
}

const toAlert = (row: Row): Alert => ({
  id: row.id, kind: row.kind, level: row.level, client_id: row.client_id, client_name: row.client_name, node_id: row.node_id, node_label: row.node_label,
  ...words(row), sure: SURE[row.sure], since: row.since.toISOString(), known_at: row.known_at.toISOString(), cant_check: cantCheck(row), came_back: row.came_back,
  seen: row.seen_at ? { at: row.seen_at.toISOString(), by: row.seen_by! } : null,
  closed: row.closed_at ? { at: row.closed_at.toISOString(), why: WHY[row.closed_why!] } : null,
})

/** `where` and `order` are written here and never come from outside. $1 is the only client, or null; `values` follow. */
async function alertsWhere(db: Client, where: string, order: string, only: string | null, values: unknown[] = []): Promise<Alert[]> {
  const { rows } = await db.query<Row>(
    `SELECT a.n AS id, a.kind, a.what, a.level, a.sure, a.facts, a.client_id, c.name AS client_name, a.node_id, n.label AS node_label,
       a.since, a.known_at, a.came_back, a.closed_at, a.closed_why, a.seen_at, a.seen_by, s.problem,
       coalesce(s.problem = 'switched_off', false) OR coalesce(o.off AND o.at > coalesce(s.tried_at, '-infinity'), false) AS off
     FROM alerts a JOIN clients c ON c.id = a.client_id LEFT JOIN nodes n ON n.id = a.node_id
       LEFT JOIN node_snapshots s ON s.node_id = a.node_id LEFT JOIN node_said_off o ON o.node_id = a.node_id
     WHERE ${where} AND ($1::text IS NULL OR a.client_id = $1) ORDER BY ${order} LIMIT 100`, [only, ...values])
  return rows.map(toAlert)
}

export async function readAlerts(db: Client, only: string | null): Promise<{ open: Alert[]; closed: Alert[] }> {
  return {
    open: await alertsWhere(db, 'a.closed_at IS NULL', `(a.level = 'bad') DESC, a.since, a.n`, only),
    closed: await alertsWhere(db, `a.closed_at > now() - interval '7 days'`, 'a.closed_at DESC, a.n DESC', only),
  }
}

export const alertRoutes = () => [
  route('get', '/api/alerts', { role: 'viewer' }, z.strictObject({}), async ({ db, only }) => {
    await checkAlerts(db)
    return readAlerts(db, only)
  }),
  // The address names the client, so that the call view refuses another's (call-view.ts)
  route('post', '/api/clients/:client/alerts/:alert/seen', { role: 'helper' }, z.strictObject({ client: z.string().min(1).max(80), alert: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }),
    async ({ db, person }, { client, alert }) => tx(db, async (sql) => {
      const [found] = await alertsWhere(sql, 'a.closed_at IS NULL AND a.n = $2', 'a.n', client, [alert])
      if (!found) throw new Refused(404, 'not_found', 'There is no such open alert')
      const { rowCount } = await sql.query('UPDATE alerts SET seen_at = now(), seen_by = $2 WHERE n = $1 AND seen_at IS NULL', [alert, person.name])
      // Only the first time: it's seen already, and the record has who saw it
      if (rowCount) await addLine(sql, { person, kind: 'alert.seen', what: `${found.client_name}: marked an alert as seen: ${found.title}`, client_id: client, outcome: 'ok' })
      return { ok: true }
    })),
]
