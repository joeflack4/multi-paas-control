import { useInfiniteQuery, useMutation } from '@tanstack/react-query'
import type { RecordCheck, RecordLine } from '../../shared/api.ts'
import { api, query } from './api.ts'

export interface RecordFilters { node?: string; client?: string; person?: string; kind?: string }
type Page = { lines: RecordLine[]; next: number | null }

export const useRecord = (filters: RecordFilters) =>
  useInfiniteQuery({
    queryKey: ['record', filters],
    queryFn: ({ pageParam }) => api<Page>('/record' + query({ ...filters, before: pageParam, limit: 50 })),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 0,
  })

export const useRecordCheck = () => useMutation({ mutationFn: () => api<RecordCheck>('/record/check') })
