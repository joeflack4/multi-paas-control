import { useQuery } from '@tanstack/react-query'
import type { Call, ClientDetail, ClientLine, ClientState, Home, ProblemState } from '../../shared/api.ts'
import { api } from './api.ts'
import { queryClient } from './client.ts'

export const useHome = () => useQuery({ queryKey: ['home'], queryFn: () => api<Home>('/home'), staleTime: 0, refetchInterval: 60_000 })
export const useClients = () => useQuery({ queryKey: ['clients'], queryFn: async () => (await api<{ clients: ClientLine[] }>('/clients')).clients, staleTime: 0 })
export const useClient = (id: string) => useQuery({ queryKey: ['client', id], queryFn: () => api<ClientDetail>(`/clients/${encodeURIComponent(id)}`), staleTime: 0 })
export const useCurrentCall = () =>
  useQuery({ queryKey: ['call'], queryFn: async () => (await api<{ call: Call | null }>('/calls/current')).call, staleTime: 0 })

/** A write, and then what may have changed is read again. */
export async function save<T>(path: string, body: unknown): Promise<T> {
  const answer = await api<T>(path, body)
  for (const key of ['home', 'clients', 'client', 'call', 'record', 'alerts']) void queryClient.invalidateQueries({ queryKey: [key] })
  return answer
}

// ---- The call view ----

const SIGNAL = 'call-view-changed'

/**
 * The server now answers for one client only, or for all again. The page is loaded anew, so that nothing stays of what was read, typed, or is still
 * being asked at a node. Never ends: whoever waits for it would draw the old page once more.
 */
function startOver() {
  try { localStorage.setItem(SIGNAL, String(Date.now())) } catch {}
  window.location.reload()
  return new Promise<never>(() => {})
}
// Other tabs of this browser still show what they read before, so they start over too
window.addEventListener('storage', (event) => { if (event.key === SIGNAL) window.location.reload() })
// Going back to a page that the browser kept whole would show it as it was then. It's hidden when it's left, and loaded anew
window.addEventListener('pagehide', (event) => { if (event.persisted) document.documentElement.hidden = true })
window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload() })

export async function turnViewOn(client: string) {
  await api(`/clients/${encodeURIComponent(client)}/call-view`, {})
  await startOver()
}
export async function leaveView() {
  await api('/call-view/leave', {})
  await startOver()
}
export async function startCall(client: string, node_id: string | null, call_view: boolean) {
  await (call_view ? api : save)(`/clients/${encodeURIComponent(client)}/calls`, { node_id, call_view })
  if (call_view) await startOver()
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
