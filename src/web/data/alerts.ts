import { useMutation, useQuery } from '@tanstack/react-query'
import type { Alert } from '../../shared/api.ts'
import { api } from './api.ts'
import { queryClient } from './client.ts'

/** Asks Control, never a node. In the call view the answer holds one client only. */
export const useAlerts = () => useQuery({ queryKey: ['alerts'], queryFn: () => api<{ open: Alert[]; closed: Alert[] }>('/alerts'), staleTime: 0, refetchInterval: 60_000 })

export const useMarkSeen = () => useMutation({
  mutationFn: (alert: Alert) => api<{ ok: true }>(`/clients/${encodeURIComponent(alert.client_id)}/alerts/${alert.id}/seen`, {}),
  onSettled: () => { for (const key of ['alerts', 'record']) void queryClient.invalidateQueries({ queryKey: [key] }) },
})
