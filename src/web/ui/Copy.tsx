import { useState } from 'react'

/** Text to take elsewhere, with a button that copies it. */
export function Copy({ label, text }: { label: string; text: string }) {
  const [state, setState] = useState<'' | 'done' | 'failed'>('')
  const copy = () => navigator.clipboard.writeText(text).then(() => setState('done'), () => setState('failed'))
  return (
    <div className="copy">
      <div className="sectionhead">
        <strong>{label}</strong>
        <button type="button" onClick={() => void copy()} aria-label={`Copy ${label}`}>{state === 'done' ? 'Copied' : 'Copy'}</button>
      </div>
      <pre tabIndex={0}>{text}</pre>
      {state === 'failed' ? <p className="problem" role="alert">The browser didn’t allow copying. Select the text instead.</p> : null}
    </div>
  )
}
