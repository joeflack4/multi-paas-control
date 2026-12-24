import type { View } from '../../shared/api.ts'

/**
 * Whether the client can't see the dollar amount of a limit in their own dashboard. As the real node does it:
 * a run's limit and a company's are never shown, whatever the parts say. The `limit` part means only the day's limit of all
 * companies, and its amount is hidden also when the cost in total is (the client then sees a rounded share only).
 * Without the node's parts nothing is known, so nothing is marked.
 */
export function limitHidden(parts: View['parts'] | undefined, name: string): boolean {
  if (!parts) return false
  if (name === 'usd_per_run' || name === 'usd_per_day_per_company') return true
  return name === 'usd_per_day' && parts.some((p) => (p.id === 'limit' || p.id === 'cost_total') && !p.shown)
}
