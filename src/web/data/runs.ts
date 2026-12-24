import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { Run, RunLine } from '../../shared/api.ts'
import { api, query } from './api.ts'

export interface RunFilters { status?: string; agent?: string; org?: string; reason_code?: string; user?: string; request_id?: string; since?: string; until?: string }
type Page = { runs: RunLine[]; next: string | null }
const base = (node: string) => `/nodes/${encodeURIComponent(node)}/runs`

export const useRuns = (node: string, filters: RunFilters, limit: number, enabled = true) =>
  useInfiniteQuery({
    queryKey: ['runs', node, filters, limit],
    queryFn: ({ pageParam }) => api<Page>(base(node) + query({ ...filters, limit, cursor: pageParam })),
    initialPageParam: '',
    getNextPageParam: (page) => page.next ?? undefined,
    enabled,
  })

export const useRun = (node: string, run: string, enabled = true) =>
  useQuery({ queryKey: ['run', node, run], queryFn: () => api<Run>(`${base(node)}/${encodeURIComponent(run)}`), enabled })
