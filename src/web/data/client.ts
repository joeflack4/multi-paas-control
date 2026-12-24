import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { Failure } from './api.ts'

// A session that ended shows the sign-in page, wherever it was noticed.
function onError(error: Error) {
  if (error instanceof Failure && (error.status === 401 || error.code === 'call_view')) void queryClient.invalidateQueries({ queryKey: ['session'] })
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    // Reading a node's runs wakes it, so nothing is asked again by itself.
    queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false, refetchOnReconnect: false },
  },
})
