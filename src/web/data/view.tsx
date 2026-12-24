/** What the client sees in their own dashboard. Joe sees everything in Control, so numbers that the client can't see are marked. */
import { useQuery } from '@tanstack/react-query'
import type { NodeLine, View } from '../../shared/api.ts'
import { api } from './api.ts'

/** Only asked of a node that has said it can, and can be reached: a mark is no reason to wake or to fail. */
export const hasView = (node: NodeLine) => !!node.status?.can.includes('view') && node.state !== 'switched_off' && node.state !== 'unreachable'

export const useView = (node: NodeLine) =>
  useQuery({ queryKey: ['view', node.id], queryFn: () => api<View>(`/nodes/${encodeURIComponent(node.id)}/view`), enabled: hasView(node) })

/** Says of a part whether it's hidden from the client. Not known is not marked. */
export function useHidden(node: NodeLine) {
  const view = useView(node)
  return (part: string) => view.data?.parts.some((p) => p.id === part && !p.shown) ?? false
}

export function Mark({ show, words = 'hidden from the client' }: { show: boolean; words?: string }) {
  return show ? <span className="hiddenmark">{words}</span> : null
}

/** For a limit, by its name. Those of runs have nothing to do with cost. */
export const limitHidden = (hidden: (part: string) => boolean, name: string) =>
  name.startsWith('usd') && (hidden('limit') || (name === 'usd_per_day' && hidden('cost_total')))
