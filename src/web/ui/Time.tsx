import { useState, useSyncExternalStore } from 'react'
import { ago, exact } from '../data/format.ts'

// One clock for every age on the page.
let now = Date.now()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined
function subscribe(listener: () => void) {
  if (!listeners.size) now = Date.now()
  listeners.add(listener)
  timer ??= setInterval(() => { now = Date.now(); listeners.forEach((l) => l()) }, 15_000)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) { clearInterval(timer); timer = undefined }
  }
}
export function useNow() {
  return useSyncExternalStore(subscribe, () => now)
}

/** "5 min ago", with the exact time on hover, or after a tap. */
export function Time({ at, full = false }: { at: string; full?: boolean }) {
  const clock = useNow()
  const [open, setOpen] = useState(false)
  if (full) return <time dateTime={at}>{exact(at)}</time>
  return (
    <button type="button" className="time" title={exact(at)} aria-expanded={open} onClick={() => setOpen(!open)}>
      <time dateTime={at}>{open ? exact(at) : ago(at, Math.max(clock, Date.parse(at)))}</time>
    </button>
  )
}
