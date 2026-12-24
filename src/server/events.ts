/** Reading what nodes said by themselves. Never asks a node, and never makes Control do anything at one. */
import { z } from 'zod'
import type { NodeEventLine, NodeHint } from '../shared/api.ts'
import { EventType } from '../shared/node-protocol.ts'
import type { Client } from './db.ts'
import { eventWords, type EventData, type EventName } from './event-words.ts'
import { route } from './http.ts'
import { getNode } from './nodes.ts'

interface Row { n: number; id: string; happened_at: Date; received_at: Date; type: EventName; data: EventData }
export interface EventFilter { type?: EventName; since?: string; limit: number; before?: number }

export async function readEvents(db: Client, nodeId: string, f: EventFilter): Promise<{ events: NodeEventLine[]; next: number | null }> {
  const { rows } = await db.query<Row>(
    `SELECT n, id, happened_at, received_at, type, data FROM node_events e
     WHERE node_id = $1 AND ($2::text IS NULL OR type = $2) AND ($3::timestamptz IS NULL OR happened_at >= $3)
       AND ($4::bigint IS NULL OR (happened_at, n) < (SELECT b.happened_at, b.n FROM node_events b WHERE b.node_id = $1 AND b.n = $4))
     ORDER BY happened_at DESC, n DESC LIMIT $5`, [nodeId, f.type, f.since, f.before, f.limit + 1])
  const events = rows.slice(0, f.limit).map((r) => ({
    n: r.n, id: r.id, at: r.happened_at.toISOString(), received_at: r.received_at.toISOString(), type: r.type, what: eventWords(r.type, r.data), data: r.data,
  }))
  return { events, next: rows.length > f.limit ? events.at(-1)!.n : null }
}

/**
 * For each node, the newest thing it said after its last answer. Its state stays what the last answer said: this stands beside it.
 * A try that got no answer isn't an answer. A clear no is one.
 */
export async function hints(db: Client, nodeId?: string): Promise<Map<string, NodeHint>> {
  const { rows } = await db.query<{ node_id: string; happened_at: Date; type: EventName; data: EventData }>(
    `SELECT n.id AS node_id, e.happened_at, e.type, e.data FROM nodes n LEFT JOIN node_snapshots s ON s.node_id = n.id
     CROSS JOIN LATERAL (SELECT * FROM node_events e WHERE e.node_id = n.id
       AND e.happened_at > coalesce(CASE WHEN s.problem IN ('switched_off', 'node_fault') THEN s.tried_at ELSE s.seen_at END, '-infinity')
       ORDER BY e.happened_at DESC, e.n DESC LIMIT 1) e
     WHERE $1::text IS NULL OR n.id = $1`, [nodeId])
  return new Map(rows.map((r) => [r.node_id, { at: r.happened_at.toISOString(), type: r.type, what: eventWords(r.type, r.data) }]))
}

export const eventRoutes = () => [
  route('get', '/api/nodes/:node/events', { role: 'viewer' }, z.strictObject({
    node: z.string().min(1).max(80), type: EventType.optional(), since: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  }), async ({ db }, { node, ...filter }) => {
    const { id } = await getNode(db, node)
    return { ...await readEvents(db, id, filter), hint: (await hints(db, id)).get(id) ?? null }
  }),
]
