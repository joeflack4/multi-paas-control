import { useMutation, useQuery } from '@tanstack/react-query'
import type { Faults, Metrics, Overview, Summary } from '../../shared/api.ts'
import { api } from './api.ts'

const base = (node: string) => `/nodes/${encodeURIComponent(node)}`

export const useOverview = (node: string) => useQuery({ queryKey: ['overview', node], queryFn: () => api<Overview>(`${base(node)}/overview`) })
export const useFaults = (node: string) => useMutation({ mutationFn: () => api<Faults>(`${base(node)}/faults`, {}) })
export const useSummary = (node: string) => useMutation({ mutationFn: () => api<Summary>(`${base(node)}/summary`, {}) })

export type Range = '24h' | '7d' | '30d'
export const useMetrics = (node: string, range: Range, enabled: boolean) =>
  useQuery({ queryKey: ['metrics', node, range], queryFn: () => api<Metrics>(`${base(node)}/metrics?range=${range}`), enabled, placeholderData: (old) => old })
