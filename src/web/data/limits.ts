import { useQuery } from '@tanstack/react-query'
import type { Agents, Limits } from '../../shared/api.ts'
import { api } from './api.ts'
import { usd, whole } from './format.ts'

export const LIMITS: Record<string, [string, (n: number) => string]> = {
  model_calls_per_run: ['Model calls for one run', whole], usd_per_run: ['Cost of one run', usd], usd_per_day: ['Cost today, all companies', usd],
  usd_per_day_per_company: ['Cost today, the dearest company', usd], runs_per_minute: ['Runs in the last minute', whole],
}

export const useAgents = (node: string, enabled: boolean) =>
  useQuery({ queryKey: ['agents', node], queryFn: () => api<Agents>(`/nodes/${encodeURIComponent(node)}/agents`), enabled })
export const useLimits = (node: string, enabled: boolean) =>
  useQuery({ queryKey: ['limits', node], queryFn: () => api<Limits>(`/nodes/${encodeURIComponent(node)}/limits`), enabled })
