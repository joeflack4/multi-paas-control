/**
 * Alerts across clients (docs/alerts.md). The database works them out and holds one for each problem (migrations/007_alerts.sql):
 * as events and payments arrive, and here when a node's state is kept or somebody looks. Nothing here asks a node.
 */
import { z } from 'zod'
import type { Alert, AlertKind, Alerts, Unchecked } from '../shared/api.ts'
import { tx, type Client, type Db } from './db.ts'
import { Refused, route } from './http.ts'
import { addLine } from './record.ts'
import { dollars, plural } from './words.ts'

const failed = (error: Error & { code?: string }) => { console.error('alerts failed', error.code ?? error.name) }

type Subject = { node: string } | { client: string }
/** One node or client, in a transaction of its own. A turn that somebody holds is waited for only shortly, so that no look hangs on it. */
const checkOne = (db: Db, subject: Subject) => tx(db, async (sql) => {
  await sql.query(`SET LOCAL lock_timeout = '500ms'`)
  await ('node' in subject ? sql.query('SELECT alerts_check_node($1)', [subject.node]) : sql.query('SELECT alerts_check_client($1)', [subject.client]))
})

/** One node, after what is kept of it changed. It never breaks what was being done: the next look works them out again. */
export const checkNodeAlerts = (db: Db, node: string) => checkOne(db, { node }).catch(failed)

async function checkEach(db: Db, only: string | null): Promise<Subject[]> {
  const nodes = await db.query<{ id: string }>('SELECT id FROM nodes WHERE $1::text IS NULL OR client_id = $1 ORDER BY id', [only])
  const clients = await db.query<{ id: string }>(
    `SELECT id FROM (SELECT client_id AS id FROM site_customers UNION SELECT client_id FROM alerts WHERE node_id IS NULL AND closed_at IS NULL) c
     WHERE $1::text IS NULL OR id = $1 ORDER BY id`, [only])
  const unchecked: Subject[] = []
  for (const subject of [...nodes.rows.map((r) => ({ node: r.id })), ...clients.rows.map((r) => ({ client: r.id }))]) {
    await checkOne(db, subject).catch((error) => { failed(error); unchecked.push(subject) })
  }
  return unchecked
}

interface Look { now?: Promise<Subject[]>; next?: Promise<Subject[]> }
/** For each database, and in it for all clients (null) or for one: the look that runs, and the one that waits for it. */
const looks = new WeakMap<Db, Map<string | null, Look>>()
/**
 * Every alert, worked out again from what Control has. Asks no node. Some things become a problem only by waiting, such as an approval,
 * so this runs when somebody looks. It's the one function for a timer to call, once Control has one (issue 65). Returns what couldn't be checked.
 * One look at a time: all who ask while one runs share the next one, which sees what they had written.
 * `only`: the client of the call view. Then no other is looked at: nothing about others changes, and none of them makes the answer slower.
 */
export function checkAlerts(db: Db, only: string | null = null): Promise<Subject[]> {
  const ofDb = looks.get(db) ?? new Map<string | null, Look>()
  looks.set(db, ofDb)
  const look = ofDb.get(only) ?? {}
  ofDb.set(only, look)
  if (!look.now) return (look.now = checkEach(db, only).finally(() => { look.now = undefined }))
  return (look.next ??= look.now.catch(() => {}).then(() => { look.next = undefined; return checkAlerts(db, only) }))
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
  may_wait: 'May still wait: it began waiting then, and nothing newer is known',
  site: 'The public site said so',
}
const WHY = {
  healthy: 'The node is healthy again, as it last said', switched_off: 'The client switched the connection off, so it isn’t counted as down. How the node is isn’t known',
  client_paused: 'The client is paused', client_ended: 'The client has ended', fewer_failures: 'Few runs fail now: under 3, or under one in ten', below_limit: 'Below 80% of the limit now',
  new_day: 'A new day (UTC) began, so the count started again', not_waiting: 'No run has waited for an hour or more', paid: 'The site says that payment works again', no_plan: 'The site says there is no payment due any more',
  answered: 'The node answers again. How all its services are isn’t known', heard: 'The node sent word after the try that got no answer, so it runs. Control hasn’t asked it since',
  unlinked: 'The customer it was about isn’t linked to this client any more', deleted: 'What the site had sent about it was deleted',
  none_unhealthy: 'No service is unhealthy now, as it last said, and no more are unknown than before',
}
const LIMITS: Record<string, string> = { usd_per_day: 'Today’s cost limit', usd_per_day_per_company: 'Today’s cost limit for one company' }

/** What is wrong, from numbers and known words only. */
function words({ kind, what, facts, node_id, client_id, sure, closed_why }: Row): Pick<Alert, 'title' | 'detail' | 'to'> {
  const n = (name: string) => (typeof facts[name] === 'number' ? facts[name] : null)
  const node = `/nodes/${node_id}`
  if (kind === 'down') {
    if (facts.cause === 'no_answer') return { title: 'The node doesn’t answer', detail: 'Control’s last try got no answer', to: node }
    if (facts.cause === 'fault') return { title: 'The node has a fault', detail: 'It answers, but says it has a fault, such as no database', to: node }
    const unread = facts.cause === 'wrong_pass' ? 'It refused Control’s key' : facts.cause === 'bad_answer' ? 'Its last answer made no sense' : facts.cause === 'not_found' ? 'It isn’t set up for Control' : null
    if (unread) return { title: 'Control can’t read the node', detail: unread, to: node }
    if (facts.cause === 'unsure') {
      const unknown = n('services') ?? 1
      return { title: 'Part of the node may be down', detail: `No service is said to be unhealthy now, but ${plural(unknown, 'service isn’t', 'services aren’t')} known`, to: node }
    }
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
    if (sure === 'may_wait') return { title: 'An approval may be waiting long', detail: `${plural(waiting, 'run', 'runs')} began to wait for a person, the oldest an hour or more ago`, to: `${node}/runs?status=waiting_for_approval` }
    return { title: 'An approval waits long', detail: `${plural(waiting, 'run waits', 'runs wait')} for a person, the oldest for an hour or more`, to: `${node}/runs?status=waiting_for_approval` }
  }
  if (closed_why === 'deleted') return { title: 'A payment failed', detail: 'What it came from is deleted', to: `/clients/${client_id}` }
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

/** What was asked for: $1 the only client of the call view, $2 a client, $3 a node, each or null. `a` is the alert or what has its ids. */
const ASKED = '($1::text IS NULL OR a.client_id = $1) AND ($2::text IS NULL OR a.client_id = $2) AND ($3::text IS NULL OR a.node_id IS NULL OR a.node_id = $3)'
interface Asked { client?: string; node?: string }

/** `where` and `order` are written here and never come from outside. `values` follow the three of `ASKED`. */
async function alertsWhere(db: Client, where: string, order: string, only: string | null, { client, node }: Asked = {}, values: unknown[] = []): Promise<Alert[]> {
  const { rows } = await db.query<Row>(
    `SELECT a.n AS id, a.kind, a.what, a.level, a.sure, a.facts, a.client_id, c.name AS client_name, a.node_id, n.label AS node_label,
       a.since, a.known_at, a.came_back, a.closed_at, a.closed_why, a.seen_at, a.seen_by, s.problem,
       coalesce(s.problem = 'switched_off', false) OR coalesce(o.off AND o.at > coalesce(s.tried_at, '-infinity'), false) AS off
     FROM alerts a JOIN clients c ON c.id = a.client_id LEFT JOIN nodes n ON n.id = a.node_id
       LEFT JOIN node_snapshots s ON s.node_id = a.node_id LEFT JOIN node_said_off o ON o.node_id = a.node_id
     WHERE ${where} AND ${ASKED} ORDER BY ${order} LIMIT 100`, [only, client, node, ...values])
  return rows.map(toAlert)
}

async function uncheckedOf(db: Client, subjects: Subject[], only: string | null, { client, node }: Asked): Promise<Unchecked[]> {
  if (!subjects.length) return []
  const { rows } = await db.query<Unchecked>(
    `SELECT a.client_id, c.name AS client_name, a.node_id, a.node_label FROM (
       SELECT client_id, id AS node_id, label AS node_label FROM nodes WHERE id = ANY($4)
       UNION ALL SELECT id, NULL, NULL FROM clients WHERE id = ANY($5)
     ) a JOIN clients c ON c.id = a.client_id WHERE ${ASKED} ORDER BY c.name, a.node_label LIMIT 100`,
    [only, client, node, subjects.flatMap((s) => ('node' in s ? [s.node] : [])), subjects.flatMap((s) => ('client' in s ? [s.client] : []))])
  return rows
}

export async function readAlerts(db: Client, only: string | null, asked: Asked = {}, unchecked: Subject[] = []): Promise<Alerts> {
  const { rows: [count] } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM alerts a WHERE a.closed_at IS NULL AND ${ASKED}`, [only, asked.client, asked.node])
  return {
    open: await alertsWhere(db, 'a.closed_at IS NULL', `(a.level = 'bad') DESC, a.since, a.n`, only, asked),
    closed: await alertsWhere(db, `a.closed_at > now() - interval '7 days'`, 'a.closed_at DESC, a.n DESC', only, asked),
    open_total: count!.n,
    unchecked: await uncheckedOf(db, unchecked, only, asked),
  }
}

const name = z.string().min(1).max(80)

export const alertRoutes = () => [
  route('get', '/api/alerts', { role: 'viewer' }, z.strictObject({ client: name.optional(), node: name.optional() }), async ({ db, only }, asked) =>
    readAlerts(db, only, asked, await checkAlerts(db, only))),
  // The address names the client, so that the call view refuses another's (call-view.ts)
  route('post', '/api/clients/:client/alerts/:alert/seen', { role: 'helper' }, z.strictObject({ client: name, alert: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }),
    async ({ db, person }, { client, alert }) => tx(db, async (sql) => {
      const [found] = await alertsWhere(sql, 'a.closed_at IS NULL AND a.n = $4', 'a.n', client, {}, [alert])
      if (!found) throw new Refused(404, 'not_found', 'There is no such open alert')
      const { rowCount } = await sql.query('UPDATE alerts SET seen_at = now(), seen_by = $2 WHERE n = $1 AND seen_at IS NULL', [alert, person.name])
      // Only the first time: it's seen already, and the record has who saw it
      if (rowCount) await addLine(sql, { person, kind: 'alert.seen', what: `${found.client_name}: marked an alert as seen: ${found.title}`, client_id: client, outcome: 'ok' })
      return { ok: true }
    })),
]
