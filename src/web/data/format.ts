import { own } from '../../shared/checks.ts'

export function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? '1 day ago' : `${days} days ago`
}

export const exact = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })

export const usd = (value: number) => `$${value.toFixed(value !== 0 && value < 0.1 ? 4 : 2)}`

export const whole = (value: number) => value.toLocaleString('en-US')

export function duration(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
  return `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min`
}

export const chars = (what: string, count: number) => `${what}, ${whole(count)} ${count === 1 ? 'character' : 'characters'}`

export const sentence = (code: string) => {
  const text = code.replaceAll('_', ' ').replaceAll('.', ': ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export const REASONS: Record<string, string> = {
  cost_limit_run: 'Cost limit for one run', cost_limit_day: 'Cost limit for the day', cost_limit_company: 'Cost limit for the company',
  too_many_steps: 'Too many steps', model_unreachable: 'Model unreachable', model_error: 'Model error', tool_failed: 'A tool failed',
  tool_unsure: 'A change may or may not have been made', check_failed: 'A check failed', cut_off: 'Cut off', stopped_by_person: 'Stopped by a person', paused: 'The agent was paused',
  refused: 'Refused', other: 'Other',
}
export const reason = (code: string) => own(REASONS, code) ?? sentence(code)
