import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ActionPreview, ActionResult, AnyAction } from '../../shared/api.ts'
import { api, Failure, plainWords } from '../data/api.ts'
import { passkeyAgain, passkeyWords } from '../data/auth.ts'
import { queryClient } from '../data/client.ts'
import { ErrorBox, Notice, Skeleton } from './basics.tsx'
import { Dialog } from './Dialog.tsx'

type View =
  | { name: 'loading' }
  | { name: 'ready'; preview: ActionPreview }
  | { name: 'broken'; error: unknown } // No preview
  | { name: 'over'; title: string; words: string } // This preview can't be confirmed any more
  | { name: 'result'; title: string; result: Pick<ActionResult, 'state' | 'message'> }

// The client switched something since the page asked
const SWITCHED = ['switched_off', 'changes_off', 'decisions_off']
const UNSURE = 'Nobody knows whether this happened. Check the node before trying again.'

function invalidate() {
  for (const key of ['node', 'nodes', 'runs', 'run', 'record', 'overview', 'setup', 'setups', 'site-keys', 'agents', 'limits', 'view', 'home', 'client', 'call']) void queryClient.invalidateQueries({ queryKey: [key] })
}
/** Control's copy of a node's state is from before the change, such as its pauses, so a node that was asked is asked again. */
function reread(action: AnyAction) {
  invalidate()
  if (/^(run|agent|tool|limit)\./.test(action.type) && 'node_id' in action) void api(`/nodes/${encodeURIComponent(String(action.node_id))}/refresh`, {}).then(invalidate, () => {})
}

/** The two steps, for every action: show what will happen, then confirm. */
export function ActionDialog({ action, onClose }: { action: AnyAction; onClose: () => void }) {
  const here = /^(node|event_key|site_key)\./.test(action.type) // Done in Control itself
  const [view, setView] = useState<View>({ name: 'loading' })
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<null | 'passkey' | 'confirm'>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)
  const [passkeyWhy, setPasskeyWhy] = useState<string | null>(null) // Known only since the confirm
  const field = useRef<HTMLTextAreaElement>(null)
  const asked = useRef(false)

  async function look() {
    setView({ name: 'loading' })
    setProblem(null)
    try {
      setView({ name: 'ready', preview: await api<ActionPreview>('/actions/preview', { action }) })
    } catch (error) {
      if (error instanceof Failure && SWITCHED.includes(error.code)) reread(action)
      setView({ name: 'broken', error })
    }
  }
  useEffect(() => {
    if (!asked.current) { asked.current = true; void look() }
  }, [])
  useEffect(() => {
    if (view.name === 'ready') field.current?.focus()
  }, [view.name])

  async function confirm(event: FormEvent, preview: ActionPreview) {
    event.preventDefault()
    const why = reason.trim()
    if (why.length < 3 || why.length > 300) {
      setProblem('Give a reason of 3 to 300 characters.')
      field.current?.focus()
      return
    }
    setProblem(null)
    if (preview.passkey || passkeyWhy) {
      setBusy('passkey')
      try {
        await passkeyAgain({ action: preview.id })
      } catch (error) {
        setProblem(`${passkeyWords(error)} Nothing was done.`)
        setBusy(null)
        return
      }
    }
    setBusy('confirm')
    try {
      const result = await api<ActionResult>(`/actions/${encodeURIComponent(preview.id)}/confirm`, { reason: why })
      setView({ name: 'result', title: preview.title, result })
      reread(action)
    } catch (error) {
      const failure = error instanceof Failure ? error : null
      if (failure?.code === 'changed') {
        setChanged(true)
        reread(action)
        await look()
      } else if (failure?.code === 'passkey_needed') {
        setPasskeyWhy(plainWords(error))
        setProblem('Nothing was done yet. Press the button again to use your passkey.')
      } else if (failure?.code === 'expired') {
        setView({ name: 'over', title: preview.title, words: 'This offer expired after 5 minutes. Nothing was done.' })
      } else if (!failure || failure.status === 0 || (failure.status >= 500 && failure.code !== 'unreachable') || failure.code === 'bad_answer') {
        // The request may have arrived.
        setView({ name: 'result', title: preview.title, result: { state: 'unsure', message: plainWords(error) } })
        reread(action)
      } else {
        setView({ name: 'over', title: preview.title, words: `${plainWords(error)} Nothing was done.` })
        if (SWITCHED.includes(failure.code)) reread(action)
      }
    } finally {
      setBusy(null)
    }
  }

  const why = passkeyWhy ?? (view.name === 'ready' && view.preview.passkey ? `${view.preview.passkey_why ?? 'This needs your passkey'}.` : null)
  const close = () => { if (!busy) onClose() }
  const title = view.name === 'ready' ? view.preview.title : view.name === 'over' || view.name === 'result' ? view.title : 'What will happen'

  return (
    <Dialog title={title} onClose={close}>
      {view.name === 'loading' ? <><p role="status">{here ? 'Looking' : 'Asking the node'} what would happen…</p><Skeleton rows={3} /></> : null}

      {view.name === 'broken' ? (
        <>
          <ErrorBox error={view.error} onRetry={() => void look()} />
          <div className="buttons"><button type="button" onClick={close}>Close</button></div>
        </>
      ) : null}

      {view.name === 'ready' ? (
        <form autoComplete="off" onSubmit={(event) => void confirm(event, view.preview)} noValidate>
          {changed ? <Notice tone="warn">{here ? 'Something' : 'The node'} changed since you looked. Read this again before you confirm.</Notice> : null}
          <ul className="effects">{view.preview.effects.map((effect) => <li key={effect}>{effect}</li>)}</ul>
          {view.preview.before !== null || view.preview.after !== null ? (
            <dl className="change">
              <div><dt>Now</dt><dd>{view.preview.before ?? '—'}</dd></div>
              <div><dt>After</dt><dd>{view.preview.after ?? '—'}</dd></div>
            </dl>
          ) : null}
          {view.preview.warnings.map((warning) => <Notice key={warning} tone="warn"><strong>Warning:</strong> {warning}</Notice>)}
          <label className="field">
            <span>Reason <span className="quiet">(3 to 300 characters, goes in the record)</span></span>
            <textarea ref={field} rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {why ? <Notice>{why}</Notice> : null}
          {problem ? <p className="problem" role="alert">{problem}</p> : null}
          <div className="buttons">
            <button type="button" onClick={close} disabled={!!busy}>Cancel</button>
            <button type="submit" className="primary" disabled={!!busy}>
              {busy === 'passkey' ? 'Waiting for your passkey…' : busy === 'confirm' ? 'Working…' : view.preview.title}
            </button>
          </div>
        </form>
      ) : null}

      {view.name === 'over' ? (
        <>
          <Notice tone="warn">{view.words}</Notice>
          <div className="buttons">
            <button type="button" onClick={close}>Close</button>
            <button type="button" className="primary" onClick={() => void look()}>Look again</button>
          </div>
        </>
      ) : null}

      {view.name === 'result' ? (
        <>
          <Notice tone={view.result.state === 'done' ? 'good' : view.result.state === 'refused' ? 'bad' : 'warn'}>
            <p><strong>{view.result.state === 'done' ? 'Done.' : view.result.state === 'refused' ? 'Refused. Nothing was done.' : UNSURE}</strong></p>
            <p>{view.result.message}</p>
          </Notice>
          <div className="buttons"><button type="button" className="primary" onClick={close} autoFocus>Close</button></div>
        </>
      ) : null}
    </Dialog>
  )
}
