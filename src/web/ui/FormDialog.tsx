import { useState, type FormEvent, type ReactNode } from 'react'
import { Failure, plainWords } from '../data/api.ts'
import { Dialog } from './Dialog.tsx'

export interface Field {
  name: string
  label: string
  type?: 'text' | 'email' | 'url' | 'textarea' | 'select' | 'checkbox'
  options?: [value: string, words: string][] // For a select
  suggest?: string[]
  required?: boolean
  max?: number
  hint?: string
}
export type Values = Record<string, string | boolean>

/** A small form in a dialog. Stays open, with the words of the server, until it worked. */
export function FormDialog({ title, submit, fields, initial = {}, children, onSave, onClose }: {
  title: string; submit: string; fields: Field[]; initial?: Values; children?: ReactNode; onSave: (values: Values) => Promise<unknown>; onClose: () => void
}) {
  const [values, setValues] = useState<Values>(() => Object.fromEntries(fields.map((f) => [f.name, initial[f.name] ?? (f.type === 'checkbox' ? false : (f.options?.[0]?.[0] ?? ''))])))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const close = () => { if (!busy) onClose() }

  async function send(event: FormEvent) {
    event.preventDefault()
    const missing = fields.find((f) => f.required && !String(values[f.name]).trim())
    if (missing) return setProblem(`Fill in: ${missing.label.toLowerCase()}.`)
    setBusy(true)
    setProblem(null)
    try {
      await onSave(values)
      onClose()
    } catch (error) {
      const wrong = error instanceof Failure ? error.fields.map((name) => fields.find((f) => f.name === name)?.label.toLowerCase() ?? name) : []
      setProblem(wrong.length ? `${plainWords(error)} Check: ${wrong.join(', ')}.` : plainWords(error))
      setBusy(false)
    }
  }

  return (
    <Dialog title={title} onClose={close}>
      <form autoComplete="off" onSubmit={(event) => void send(event)} noValidate>
        {children}
        {fields.map((f) => {
          const value = String(values[f.name])
          const set = (next: string | boolean) => setValues({ ...values, [f.name]: next })
          if (f.type === 'checkbox') {
            return <label key={f.name} className="tick"><input type="checkbox" checked={values[f.name] === true} onChange={(e) => set(e.target.checked)} /> <span>{f.label}</span></label>
          }
          return (
            <label key={f.name} className="field">
              <span>{f.label}{f.hint ? <span className="quiet"> ({f.hint})</span> : null}</span>
              {f.type === 'textarea' ? <textarea rows={4} maxLength={f.max} value={value} onChange={(e) => set(e.target.value)} />
                : f.type === 'select' ? <select value={value} onChange={(e) => set(e.target.value)}>{f.options?.map(([v, words]) => <option key={v} value={v}>{words}</option>)}</select>
                : <input type={f.type ?? 'text'} maxLength={f.max} value={value} list={f.suggest ? `suggest-${f.name}` : undefined} onChange={(e) => set(e.target.value)} />}
              {f.suggest ? <datalist id={`suggest-${f.name}`}>{f.suggest.map((v) => <option key={v} value={v} />)}</datalist> : null}
            </label>
          )
        })}
        {problem ? <p className="problem" role="alert">{problem}</p> : null}
        <div className="buttons">
          <button type="button" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Working…' : submit}</button>
        </div>
      </form>
    </Dialog>
  )
}
