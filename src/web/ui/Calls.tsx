/** Starting and ending a call, the bar of the running call, and the call view. */
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Call, CallView, Person } from '../../shared/api.ts'
import { plainWords } from '../data/api.ts'
import { useSession } from '../data/auth.ts'
import { leaveView, save, startCall, turnViewOn, useCurrentCall } from '../data/clients.ts'
import { ErrorBox } from './basics.tsx'
import { Badge } from './Badge.tsx'
import { Dialog } from './Dialog.tsx'
import { FormDialog } from './FormDialog.tsx'
import { Time } from './Time.tsx'

function LeaveDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const [problem, setProblem] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const leave = () => {
    setBusy(true)
    leaveView().then(onClose, (error: unknown) => { setProblem(error); setBusy(false) })
  }
  return (
    <Dialog title="Leave the call view?" onClose={() => { if (!busy) onClose() }}>
      <p>Other clients’ names, nodes and record lines will show again.</p>
      <p><strong>Stop sharing your screen first</strong> if {name} can see it.</p>
      {problem ? <ErrorBox error={problem} /> : null}
      <div className="buttons">
        <button type="button" className="primary" onClick={onClose} disabled={busy} autoFocus>Stay in the call view</button>
        <button type="button" onClick={leave} disabled={busy}>Leave the call view</button>
      </div>
    </Dialog>
  )
}

export function ViewBanner({ view }: { view: CallView }) {
  const [leaving, setLeaving] = useState(false)
  return (
    <section className="viewbar" aria-label="Call view">
      <p><Badge tone="info" icon="check">Call view is on</Badge> <span>Only <strong>{view.client_name}</strong> is shown. What you wrote here that names another client is left out.</span></p>
      <button type="button" onClick={() => setLeaving(true)}>Leave the call view</button>
      {leaving ? <LeaveDialog name={view.client_name} onClose={() => setLeaving(false)} /> : null}
    </section>
  )
}

/** On a client's page and a node's page. */
export function CallControls({ clientId, clientName, nodeId = null }: { clientId: string; clientName: string; nodeId?: string | null }) {
  const session = useSession().data
  const call = useCurrentCall()
  const [open, setOpen] = useState<null | 'call' | 'leave'>(null)
  const [problem, setProblem] = useState<unknown>(null)
  const inView = session?.call_view?.client_id === clientId
  const toggle = () => {
    setProblem(null)
    if (inView) setOpen('leave')
    else turnViewOn(clientId).catch(setProblem)
  }
  return (
    <div className="actions">
      {session?.person?.role !== 'viewer' && !call.data ? <button type="button" onClick={() => setOpen('call')}>Start a call</button> : null}
      <button type="button" role="switch" aria-checked={inView} className="switch" onClick={toggle}>
        <span className="knob" aria-hidden="true" /> Call view: {inView ? 'on' : 'off'}
      </button>
      <span className="quiet">For sharing your screen: hides every other client.</span>
      {problem ? <p className="problem" role="alert">{plainWords(problem)}</p> : null}
      {open === 'call' ? (
        <FormDialog title={`Start a call with ${clientName}`} submit="Start the call" onClose={() => setOpen(null)}
          fields={inView ? [] : [{ name: 'view', label: `I’m sharing my screen: turn on the call view (only ${clientName} is shown)`, type: 'checkbox' }]}
          onSave={(v) => startCall(clientId, nodeId, v.view === true)}>
          <p>What you do for {clientName} during the call is added to its history by itself.</p>
        </FormDialog>
      ) : null}
      {open === 'leave' ? <LeaveDialog name={clientName} onClose={() => setOpen(null)} /> : null}
    </div>
  )
}

function Running({ call, mayWrite }: { call: Call; mayWrite: boolean }) {
  const [notes, setNotes] = useState(call.notes)
  const saved = useRef(call.notes)
  const [state, setState] = useState<'' | 'Saving…' | 'Saved'>('')
  const [problem, setProblem] = useState<unknown>(null)
  const [ending, setEnding] = useState(false)

  async function keep() {
    if (notes === saved.current) return
    setState('Saving…')
    setProblem(null)
    try {
      await save('/calls/current/notes', { call_id: call.id, notes })
      saved.current = notes.trim()
      setState('Saved')
    } catch (error) {
      setState('')
      setProblem(error)
    }
  }

  return (
    <section className="callbar" aria-label="Call">
      <div className="line">
        <p><Badge tone="info" icon="dot">On a call</Badge> <Link to={`/clients/${call.client_id}`}>{call.client_name}</Link> <span className="quiet">started <Time at={call.started_at} /></span></p>
        {mayWrite ? <button type="button" className="primary" onClick={() => setEnding(true)}>End the call</button> : null}
      </div>
      <label className="field">
        <span>Notes for this call <span className="quiet" role="status">{state}</span></span>
        <textarea rows={2} autoComplete="off" maxLength={4000} value={notes} readOnly={!mayWrite} onChange={(e) => { setNotes(e.target.value); setState('') }} onBlur={() => void keep()} />
      </label>
      {problem ? <p className="problem" role="alert">The notes weren’t saved. {plainWords(problem)}</p> : null}
      {ending ? (
        <FormDialog title={`End the call with ${call.client_name}`} submit="End the call" onClose={() => setEnding(false)}
          fields={[
            { name: 'outcome', label: 'Outcome, in one line', required: true, max: 200 },
            { name: 'left_to_do', label: 'What’s left to do', max: 200, hint: 'may be empty' },
            { name: 'add_problem', label: 'Make what’s left an open problem', type: 'checkbox' },
          ]}
          onSave={(v) => save('/calls/current/end', { call_id: call.id, notes, outcome: v.outcome, left_to_do: v.left_to_do, add_problem: v.add_problem })} />
      ) : null}
    </section>
  )
}

export function CallBar({ person }: { person: Person }) {
  const call = useCurrentCall()
  return call.data ? <Running key={call.data.id} call={call.data} mayWrite={person.role !== 'viewer'} /> : null
}
