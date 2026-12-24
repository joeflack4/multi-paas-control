import { useState, type FormEvent } from 'react'
import type { AnyAction, PublicKeyLine } from '../../shared/api.ts'
import { ActionDialog } from './ActionDialog.tsx'
import { Badge } from './Badge.tsx'
import { Time } from './Time.tsx'

/** Public halves that Control believes. Adding and ending one takes the two steps. */
export function PublicKeys({ keys, may, add, retire }: {
  keys: PublicKeyLine[]; may: boolean
  add: (key: { kid: string; public_key: string }) => AnyAction; retire: (kid: string) => AnyAction
}) {
  const [action, setAction] = useState<AnyAction | null>(null)
  const [kid, setKid] = useState('')
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!/^[\w.-]{1,64}$/.test(kid.trim())) return setProblem('The key id has up to 64 letters, digits, dots, _ or -.')
    if (!/^[\w-]{43}$/.test(text.trim())) return setProblem('A public key has 43 letters, digits, _ or -. Never paste a private key here.')
    setProblem('')
    setAction(add({ kid: kid.trim(), public_key: text.trim() }))
  }
  return (
    <>
      {keys.length ? (
        <ul className="keys">
          {keys.map((key) => (
            <li key={key.kid}>
              <span><strong><code>{key.kid}</code></strong> {key.retired_at ? <Badge tone="off" icon="cross">Ended</Badge> : <Badge tone="good" icon="check">In use</Badge>}
                <span className="sub"><code>{key.public_key}</code></span>
                <span className="sub">{key.retired_at ? <>Ended <Time at={key.retired_at} /></> : <>Added <Time at={key.created_at} /></>}</span>
              </span>
              {may && !key.retired_at ? <button type="button" onClick={() => setAction(retire(key.kid))} aria-label={`End the key ${key.kid}`}>End</button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="empty">No key yet, so nothing is believed.</p>}
      {may ? (
        <form autoComplete="off" className="filters" onSubmit={submit} noValidate>
          <label><span>Key id (kid)</span><input value={kid} onChange={(e) => setKid(e.target.value)} autoComplete="off" /></label>
          <label className="grow"><span>Public key</span><input value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" /></label>
          <button type="submit">Add this key</button>
        </form>
      ) : null}
      {problem ? <p className="problem" role="alert">{problem}</p> : null}
      {action ? <ActionDialog action={action} onClose={() => setAction(null)} /> : null}
    </>
  )
}
