import type { ApiError } from '../../shared/api.ts'
import { own } from '../../shared/checks.ts'

export class Failure extends Error {
  status: number
  code: string
  fields: string[]
  constructor(status: number, code: string, message: string, fields: string[] = []) {
    super(message)
    this.status = status
    this.code = code
    this.fields = fields
  }
}

// Only what somebody does here keeps the session open. A page that is left alone still asks for news, and says so.
let touched = true
for (const event of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(event, () => { touched = true }, { capture: true, passive: true })
function byItself() {
  const auto = !touched
  touched = false
  return auto
}

/** A GET without `body`, a POST with one. */
export async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, body === undefined
      ? { headers: { Accept: 'application/json', ...(byItself() ? { 'X-Control-Auto': '1' } : {}) } }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control': '1' }, body: JSON.stringify(body) })
  } catch {
    throw new Failure(0, 'network', 'No answer from Control.')
  }
  const data: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const error = data as Partial<ApiError> | null
    throw new Failure(res.status, error?.code ?? 'error', error?.error ?? 'Something went wrong in Control.', error?.fields)
  }
  if (data === null) throw new Failure(res.status, 'bad_answer', 'Control gave an answer this page can’t read.')
  return data as T
}

export function query(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== '') search.set(key, String(value))
  const text = search.toString()
  return text ? `?${text}` : ''
}

const WORDS: Record<string, string> = {
  network: 'Control can’t be reached. Check your connection and that Control is running.',
  unreachable: 'The node didn’t answer. It may be down, or still waking up.',
  switched_off: 'The client switched this node off. Only the client can switch it on.',
  changes_off: 'The client turned changes off at the node.',
  unsupported: 'This node’s version can’t do that.',
  not_found: 'That doesn’t exist, or not any more.',
}

export const plainWords = (error: unknown): string =>
  error instanceof Failure ? (own(WORDS, error.code) ?? error.message) : 'Something went wrong on this page.'
