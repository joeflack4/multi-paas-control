import { useQuery } from '@tanstack/react-query'
import type { Call, ClientDetail, ClientLine, ClientState, Home, ProblemState, Session } from '../../shared/api.ts'
import { api } from './api.ts'
import { queryClient } from './client.ts'

export const useHome = () => useQuery({ queryKey: ['home'], queryFn: () => api<Home>('/home'), staleTime: 0, refetchInterval: 60_000 })
export const useClients = () => useQuery({ queryKey: ['clients'], queryFn: async () => (await api<{ clients: ClientLine[] }>('/clients')).clients, staleTime: 0 })
export const useClient = (id: string) => useQuery({ queryKey: ['client', id], queryFn: () => api<ClientDetail>(`/clients/${encodeURIComponent(id)}`), staleTime: 0 })
export const useCurrentCall = () =>
  useQuery({ queryKey: ['call'], queryFn: async () => (await api<{ call: Call | null }>('/calls/current')).call, staleTime: 0, refetchInterval: 30_000 })

/** A write, and then what may have changed is read again. */
export async function save<T>(path: string, body: unknown): Promise<T> {
  const answer = await api<T>(path, body)
  for (const key of ['home', 'clients', 'client', 'call', 'record']) void queryClient.invalidateQueries({ queryKey: [key] })
  return answer
}

// ---- The call view ----

const SIGNAL = 'call-view-changed'

/** Nothing that was read before stays: the server now answers for other clients, or for one only. */
async function viewChanged() {
  const session = await api<Session>('/session')
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' })
  queryClient.getMutationCache().clear()
  queryClient.setQueryData(['session'], session)
  try { localStorage.setItem(SIGNAL, String(Date.now())) } catch {}
}
// Other tabs of this browser still show what they read before, so they start over
window.addEventListener('storage', (event) => { if (event.key === SIGNAL) window.location.reload() })

export async function turnViewOn(client: string) {
  await api(`/clients/${encodeURIComponent(client)}/call-view`, {})
  await viewChanged()
}
export async function leaveView() {
  await api('/call-view/leave', {})
  await viewChanged()
}
export async function startCall(client: string, node_id: string | null, call_view: boolean) {
  await save(`/clients/${encodeURIComponent(client)}/calls`, { node_id, call_view })
  if (call_view) await viewChanged()
}

export const CLIENT_STATES: Record<ClientState, string> = { trial: 'Trial', active: 'Active', paused: 'Paused', ended: 'Ended' }
export const PROBLEM_STATES: Record<ProblemState, string> = { open: 'Open', waiting: 'Waiting for the client', solved: 'Solved' }

export function localTime(zone: string, now: number): string | null {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(now)
  } catch {
    return null // A browser that doesn't know this zone
  }
}
