import { useMutation, useMutationState, useQuery } from '@tanstack/react-query'
import type { NodeLine, NodeState } from '../../shared/api.ts'
import { api } from './api.ts'
import { queryClient } from './client.ts'

export const useNodes = () =>
  useQuery({ queryKey: ['nodes'], queryFn: async () => (await api<{ nodes: NodeLine[] }>('/nodes')).nodes, refetchInterval: 60_000 })

export const useNode = (id: string) =>
  useQuery({ queryKey: ['node', id], queryFn: () => api<NodeLine>(`/nodes/${encodeURIComponent(id)}`), refetchInterval: 60_000 })

/** "Check now". The state is shared, so every place showing the node knows that it's being asked. */
export function useRefresh(id: string) {
  const key = ['refresh', id]
  const mutation = useMutation({
    mutationKey: key,
    mutationFn: () => api<NodeLine>(`/nodes/${encodeURIComponent(id)}/refresh`, {}),
    onSuccess: (line) => {
      queryClient.setQueryData(['node', id], line)
      queryClient.setQueryData<NodeLine[]>(['nodes'], (lines) => lines?.map((old) => (old.id === id ? line : old)))
      void queryClient.invalidateQueries({ queryKey: ['runs', id] })
      void queryClient.invalidateQueries({ queryKey: ['alerts'] })
      for (const key of ['overview', 'metrics']) void queryClient.invalidateQueries({ queryKey: [key, id] })
    },
  })
  const states = useMutationState({ filters: { mutationKey: key, exact: true }, select: (m) => m.state })
  const last = states.at(-1)
  return { check: () => mutation.mutate(), asking: last?.status === 'pending', error: last?.status === 'error' ? last.error : null }
}

const RANK: Record<NodeState, number> = { unhealthy: 0, unreachable: 1, attention: 2, unknown: 3, switched_off: 4, healthy: 5 }

export const worstFirst = (a: NodeLine, b: NodeLine) =>
  RANK[a.state] - RANK[b.state]
  || (b.status?.counts.failed_24h ?? 0) - (a.status?.counts.failed_24h ?? 0)
  || a.client_name.localeCompare(b.client_name)
  || a.label.localeCompare(b.label)

export const can = (node: NodeLine, what: string) => node.status?.can.includes(what) ?? true
