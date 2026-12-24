import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type { PublicKeyLine, SitePayments, SiteRequestFull, SiteRequestGone, SiteRequestLine, SiteRequests } from '../../shared/api.ts'
import { api, query } from './api.ts'
import { queryClient } from './client.ts'

export const useRequests = (state: string) =>
  useInfiniteQuery({
    queryKey: ['requests', state],
    queryFn: ({ pageParam }) => api<SiteRequests>(`/requests${query({ state, before: pageParam })}`),
    initialPageParam: '',
    getNextPageParam: (page) => page.next ?? undefined,
    refetchInterval: 60_000,
  })
export const useRequest = (id: string) => useQuery({ queryKey: ['request', id], queryFn: () => api<SiteRequestFull | SiteRequestGone>(`/requests/${encodeURIComponent(id)}`) })
export const useClientPayments = (client: string) =>
  useQuery({ queryKey: ['client', client, 'payments'], queryFn: () => api<SitePayments>(`/clients/${encodeURIComponent(client)}/payments`) })
export const useSiteKeys = () => useQuery({ queryKey: ['site-keys'], queryFn: async () => (await api<{ keys: PublicKeyLine[] }>('/site-keys')).keys })

export const useSeen = () =>
  useMutation({ mutationFn: (deletion: string) => api(`/site-deletions/${encodeURIComponent(deletion)}/seen`, {}), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['home'] }) })

/** Saved at once: what the customer sees, or which client this is. */
export const useSaveRequest = (id: string, what: 'answer' | 'client') =>
  useMutation({
    mutationFn: (body: object) => api<SiteRequestFull>(`/requests/${encodeURIComponent(id)}/${what}`, body),
    onSuccess: (request) => {
      queryClient.setQueryData(['request', id], request)
      for (const key of ['requests', 'setups', 'record', 'home', 'clients', 'client']) void queryClient.invalidateQueries({ queryKey: [key] })
    },
  })

export const KINDS: Record<SiteRequestLine['kind'], string> = { new_customer: 'New customer', new_node: 'Wants a node', change_plan: 'Change of plan', cancel: 'Wants to cancel' }
export const STATES: Record<SiteRequestLine['state'], string> = {
  received: 'Received', in_review: 'In review', needs_customer: 'Waits for the customer', setting_up: 'Setting up', ready: 'Ready', declined: 'Declined', cancelled: 'Cancelled',
}
/** Ready-made words for the customer. They can be changed before saving. */
export const WORDINGS: Record<SiteRequestLine['state'], string> = {
  received: 'We got your request, and will look at it soon.',
  in_review: 'We’re looking at your request, and will write to you by email.',
  needs_customer: 'We have a question about your request. Please look at the email we sent you.',
  setting_up: 'We’re setting up your node. You’ll see here when it’s ready.',
  ready: 'Your node is ready. The email we sent you says how to start.',
  declined: 'We can’t take this on right now. The email we sent you says why.',
  cancelled: 'This request is cancelled.',
}
export const SENSITIVE = { none: 'None', personal: 'Personal', financial: 'Financial', health: 'Health', unsure: 'Not sure' }
export const EXPECTED = { trying: 'Only trying it', small: 'Up to 1,000 runs a month', medium: 'Up to 20,000 runs a month', large: 'More than 20,000 runs a month', unsure: 'Not sure' }
export const REGIONS = { any: 'Anywhere', us: 'United States', eu: 'European Union', uk: 'United Kingdom', other: 'Somewhere else' }
