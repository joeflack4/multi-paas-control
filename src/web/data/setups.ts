import { useMutation, useQuery } from '@tanstack/react-query'
import type { ClientName, Setup, SetupFinding, SetupLine } from '../../shared/api.ts'
import { api } from './api.ts'
import { queryClient } from './client.ts'

export const useSetups = (enabled = true) => useQuery({ queryKey: ['setups'], queryFn: () => api<{ setups: SetupLine[]; clients: ClientName[] }>('/setups'), enabled })
export const useSetup = (id: string) => useQuery({ queryKey: ['setup', id], queryFn: () => api<Setup>(`/setups/${encodeURIComponent(id)}`) })

function keep(setup: Setup) {
  queryClient.setQueryData(['setup', setup.id], setup)
  for (const key of ['setups', 'request', 'record']) void queryClient.invalidateQueries({ queryKey: [key] })
}
export const useStartSetup = () =>
  useMutation({ mutationFn: (body: { client_id: string; request_id: string | null; connection: string; database: string }) => api<Setup>('/setups', body), onSuccess: keep })
/** `path` such as "agreed" or "steps/shared". */
export const useSaveSetup = (id: string) =>
  useMutation({ mutationFn: ({ path, body }: { path: string; body: object }) => api<Setup>(`/setups/${encodeURIComponent(id)}/${path}`, body), onSuccess: keep })
export const useCheckSetup = (id: string, step: 'contact' | 'last') =>
  useMutation({
    mutationFn: () => api<{ findings: SetupFinding[]; setup: Setup }>(`/setups/${encodeURIComponent(id)}/check`, { step }),
    onSuccess: ({ setup }) => { keep(setup); void queryClient.invalidateQueries({ queryKey: ['node', setup.node_id] }); void queryClient.invalidateQueries({ queryKey: ['nodes'] }) },
  })

export const CONNECTIONS = { full: 'Full', read: 'Look only', off: 'Off' }
export const DATABASES = { neon: 'Neon', cloudsql: 'Cloud SQL' }
