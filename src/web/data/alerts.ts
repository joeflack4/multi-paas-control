import { useMutation, useQuery } from '@tanstack/react-query'
import type { Alert, Alerts } from '../../shared/api.ts'
import { api, query } from './api.ts'
import { queryClient } from './client.ts'

/** Asks Control, never a node. Of all, or of one client or node. In the call view the answer holds one client only. */
export const useAlerts = (client?: string, node?: string) =>
  useQuery({ queryKey: ['alerts', client ?? null, node ?? null], queryFn: () => api<Alerts>(`/alerts${query({ client, node })}`), staleTime: 0, refetchInterval: 60_000 })

export const useMarkSeen = () => useMutation({
  mutationFn: (alert: Alert) => api<{ ok: true }>(`/clients/${encodeURIComponent(alert.client_id)}/alerts/${alert.id}/seen`, {}),
  onSettled: () => { for (const key of ['alerts', 'record']) void queryClient.invalidateQueries({ queryKey: [key] }) },
})
