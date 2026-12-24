import { useEffect, useId, useRef, type ReactNode } from 'react'

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const close = useRef(onClose)
  close.current = onClose
  // Chrome closes a dialog on a second Escape whatever `cancel` says, so the key is taken first. Listened on the
  // window because a button that has just been disabled drops the focus out of the dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close.current() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    const dialog = ref.current
    const back = document.activeElement as HTMLElement | null
    if (dialog && !dialog.open) dialog.showModal()
    return () => { dialog?.close(); back?.focus() }
  }, [])
  return (
    <dialog ref={ref} aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); onClose() }}>
      <h2 id={heading}>{title}</h2>
      {children}
    </dialog>
  )
}
