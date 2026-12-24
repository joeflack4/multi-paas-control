/**
 * One look at a run's text: a reason and the passkey, each time. The text lives only in the state of the run's page:
 * never in the query cache or storage, and it is gone when the page is left.
 */
import { useState, type FormEvent } from 'react'
import type { NodeLine, Run, RunText } from '../../shared/api.ts'
import { api, Failure, plainWords } from '../data/api.ts'
import { passkeyAgain, passkeyWords, useSession } from '../data/auth.ts'
import { can, useRefresh } from '../data/nodes.ts'
import { Notice } from '../ui/basics.tsx'
import { AskClient, switchedOn } from './node/AskClient.tsx'

export function TextLook({ node, run, text, onText }: { node: NodeLine; run: Run; text: RunText | null; onText: (text: RunText | null) => void }) {
  const person = useSession().data?.person
  const refresh = useRefresh(node.id)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<null | 'passkey' | 'node'>(null)
  const [problem, setProblem] = useState<string | null>(null)

  if (node.state === 'switched_off' || !node.status || !person) return null
  if (!can(node, 'text')) return <p className="quiet">This node’s version can’t show text.</p>
  if (!person.may_read_text) return <p className="quiet">You haven’t been allowed to read text.</p>
  if (node.state === 'unreachable') return <p className="quiet">Text can’t be read while the node is unreachable.</p>

  async function look(event: FormEvent) {
    event.preventDefault()
    const why = reason.trim()
    if (why.length < 3) return setProblem('Give a reason of 3 to 300 characters.')
    setProblem(null)
    setBusy('passkey')
    try {
      await passkeyAgain({ text: { node_id: node.id, run_id: run.id } })
    } catch (error) {
      setProblem(`${passkeyWords(error)} Nothing was read.`)
      return setBusy(null)
    }
    setBusy('node')
    try {
      onText(await api<RunText>(`/nodes/${encodeURIComponent(node.id)}/runs/${run.id}/text`, { reason: why }))
      setOpen(false)
      setReason('')
    } catch (error) {
      setProblem(plainWords(error))
      // The client switched something since the page asked
      if (error instanceof Failure && ['text_off', 'switched_off'].includes(error.code)) refresh.check()
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <AskClient node={node} what="text" />
      {!switchedOn(node, 'text') ? null : text ? (
        <Notice tone="warn">
          <p><strong>The client’s users’ text is shown below.</strong> Control doesn’t keep it: it’s gone when you leave or reload this page.</p>
          <button type="button" onClick={() => onText(null)}>Hide the text</button>
        </Notice>
      ) : !open ? (
        <div className="actions"><button type="button" onClick={() => setOpen(true)}>Look at the text</button></div>
      ) : (
        <form autoComplete="off" className="box" onSubmit={(event) => void look(event)} noValidate aria-label="Look at the text">
          <p>This is the text of the client’s users. The look is written in the record here and at the node, with your name and reason.</p>
          <label className="field">
            <span>Reason <span className="quiet">(3 to 300 characters)</span></span>
            <textarea rows={2} maxLength={300} value={reason} autoFocus onChange={(e) => setReason(e.target.value)} />
          </label>
          {problem ? <p className="problem" role="alert">{problem}</p> : null}
          <div className="buttons">
            <button type="button" disabled={!!busy} onClick={() => { setOpen(false); setProblem(null) }}>Cancel</button>
            <button type="submit" className="primary" disabled={!!busy}>{busy === 'passkey' ? 'Waiting for your passkey…' : busy === 'node' ? 'Asking the node…' : 'Use passkey and show'}</button>
          </div>
        </form>
      )}
    </>
  )
}

/** One piece of the client's users' text, marked as such. Always shown as text, never as markup. */
export function UsersText({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null
  return (
    <figure className="userstext">
      <figcaption>{label} <span className="quiet">· client’s users’ text</span></figcaption>
      <pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
    </figure>
  )
}
