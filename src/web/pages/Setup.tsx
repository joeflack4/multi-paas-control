import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import type { AnyAction, Setup, SetupStep } from '../../shared/api.ts'
import { useSession } from '../data/auth.ts'
import { CONNECTIONS, DATABASES, useCheckSetup, useSaveSetup, useSetup } from '../data/setups.ts'
import { ActionDialog } from '../ui/ActionDialog.tsx'
import { ErrorBox, Notice, Skeleton } from '../ui/basics.tsx'
import { Badge } from '../ui/Badge.tsx'
import { Copy } from '../ui/Copy.tsx'
import { PublicKeys } from '../ui/PublicKeys.tsx'
import { Time } from '../ui/Time.tsx'
import { Choices } from './Setups.tsx'

const WHO = { you: 'You', control: 'Control', later: 'You, by hand for now. Can be automated' }

function MakeNode({ setup, act }: { setup: Setup; act: (action: AnyAction) => void }) {
  const [id, setId] = useState('')
  const [label, setLabel] = useState('main')
  const [environment, setEnvironment] = useState<'production' | 'test'>('production')
  const [address, setAddress] = useState('')
  const [region, setRegion] = useState('')
  const [problem, setProblem] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(id)) return setProblem('The id has 2 to 60 small letters, digits and hyphens.')
    if (!address.trim() || !label.trim()) return setProblem('Fill in the label and the address.')
    setProblem('')
    act({ type: 'node.create', setup_id: setup.id, node_id: id, label: label.trim(), environment, base_url: address.trim(), region: region.trim() || null })
  }
  return (
    <>
      <form autoComplete="off" className="filters" onSubmit={submit} noValidate aria-label="Make the node">
        <label><span>Node id, which you choose</span><input value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={`${setup.client.id}-main`} /></label>
        <label><span>Label</span><input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} /></label>
        <label><span>For</span><select value={environment} onChange={(e) => setEnvironment(e.target.value as 'production')}><Choices of={{ production: 'Real work', test: 'Tests' }} /></select></label>
        <label><span>Region (can stay empty)</span><input value={region} maxLength={60} onChange={(e) => setRegion(e.target.value)} /></label>
        <label className="grow"><span>Address where it will run</span><input value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} placeholder="https://" inputMode="url" /></label>
        <button type="submit">Make the node</button>
      </form>
      <p className="quiet">Cloud Run’s address is known before the deploy: <code>https://SERVICE-PROJECTNUMBER.REGION.run.app</code></p>
      {problem ? <p className="problem" role="alert">{problem}</p> : null}
    </>
  )
}

function CheckNow({ setup, step }: { setup: Setup; step: 'contact' | 'last' }) {
  const check = useCheckSetup(setup.id, step)
  return (
    <>
      <button type="button" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? 'Asking the node… it may be waking up' : step === 'contact' ? 'Check now' : 'Run the last check'}</button>
      {check.error ? <ErrorBox error={check.error} /> : null}
      {check.data ? (
        <ul className="findings" aria-label="What was found">
          {check.data.findings.map((f) => <li key={f.words}><Badge tone={f.ok ? 'good' : 'bad'} icon={f.ok ? 'check' : 'cross'}>{f.ok ? 'Fine' : 'Not yet'}</Badge> {f.words}</li>)}
        </ul>
      ) : null}
    </>
  )
}

function Note({ step, save, may }: { step: SetupStep; save: (body: object) => Promise<unknown>; may: boolean }) {
  const [text, setText] = useState<string | null>(null)
  if (text === null) {
    return (
      <>
        {step.note ? <p className="note typed">{step.note}</p> : null}
        {may ? <button type="button" className="link" onClick={() => setText(step.note)} aria-label={`${step.note ? 'Change the note' : 'Add a note'}: ${step.title}`}>{step.note ? 'Change the note' : 'Add a note'}</button> : null}
      </>
    )
  }
  return (
    <form autoComplete="off" onSubmit={(event) => { event.preventDefault(); save({ note: text }).then(() => setText(null), () => {}) }}>
      <label className="field"><span>Note <span className="quiet">(no passwords or keys)</span></span><textarea rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} autoFocus /></label>
      <div className="buttons"><button type="button" onClick={() => setText(null)}>Cancel</button><button type="submit" className="primary">Save the note</button></div>
    </form>
  )
}

function Step({ step, setup, may, children }: { step: SetupStep; setup: Setup; may: boolean; children?: ReactNode }) {
  const save = useSaveSetup(setup.id)
  const send = (body: object) => save.mutateAsync({ path: `steps/${step.step}`, body })
  const set = (state: SetupStep['state']) => void send({ state }).catch(() => {})
  const waits = step.state === 'open' && step.waits_for.length > 0
  const button = (state: SetupStep['state'], words: string) => <button type="button" disabled={save.isPending} onClick={() => set(state)} aria-label={`${words}: ${step.title}`}>{words}</button>
  return (
    <li>
      <span className="n">{setup.steps.indexOf(step) + 1}</span>
      <div>
        <p className="what">
          <strong>{step.title}</strong>
          {step.state === 'done' ? <Badge tone="good" icon="check">Done</Badge> : step.state === 'skipped' ? <Badge tone="off" icon="cross">Not needed</Badge>
            : waits ? <Badge tone="off" icon="pause">Waits</Badge> : <Badge tone="info" icon="dot">Can be done now</Badge>}
          {step.done_at ? <span className="when quiet">{step.done_by}, <Time at={step.done_at} /></span> : null}
        </p>
        <p>{step.about}</p>
        <p className="quiet">Who: {WHO[step.who]}{waits ? <> · Waits for: {step.waits_for.length > 5 ? `${step.waits_for.length} other steps` : step.waits_for.join(', ')}</> : null}</p>
        {children}
        {may ? (
          <div className="actions">
            {step.state === 'open' && step.who !== 'control' && !waits ? button('done', 'Done') : null}
            {step.state === 'open' && step.may_skip ? button('skipped', 'Not needed') : null}
            {step.state !== 'open' && (step.who !== 'control' || step.state === 'skipped') ? button('open', 'Open again') : null}
          </div>
        ) : null}
        {save.error ? <ErrorBox error={save.error} /> : null}
        <Note step={step} save={send} may={may} />
      </div>
    </li>
  )
}

/** What Control shows or does in some of the steps. */
function Inside({ step, setup, may }: { step: SetupStep; setup: Setup; may: boolean }) {
  const [action, setAction] = useState<AnyAction | null>(null)
  const ready = step.state === 'open' && !step.waits_for.length
  switch (step.step) {
    case 'node':
      return (
        <>
          {setup.node_id ? <p><Link to={`/nodes/${setup.node_id}`}>{setup.node_id}</Link> at <code>{setup.node?.base_url}</code></p>
            : ready && may ? <MakeNode setup={setup} act={setAction} /> : null}
          {/* Not in the form: that goes away once the node is there, and the dialog still has to say so */}
          {action ? <ActionDialog action={action} onClose={() => setAction(null)} /> : null}
        </>
      )
    case 'file': return <Copy label="The client’s file" text={setup.file} />
    case 'settings': return setup.settings ? <>{setup.settings.map((s) => <Copy key={s.name} label={s.name} text={s.value} />)}</> : null
    case 'event_key': return setup.node_id ? (
      <PublicKeys keys={setup.event_keys} may={may} add={(key) => ({ type: 'event_key.add', node_id: setup.node_id!, ...key })} retire={(kid) => ({ type: 'event_key.retire', node_id: setup.node_id!, kid })} />
    ) : null
    case 'contact': case 'last': return may && !step.waits_for.length ? <CheckNow setup={setup} step={step.step} /> : null
    default: return null
  }
}

function AgreedForm({ setup, may }: { setup: Setup; may: boolean }) {
  const save = useSaveSetup(setup.id)
  const set = (change: object) => save.mutate({ path: 'agreed', body: { connection: setup.connection, database: setup.database, ...change } })
  return (
    <div className="filters">
      <label><span>Connection, as agreed</span><select value={setup.connection} disabled={!may || save.isPending} onChange={(e) => set({ connection: e.target.value })}><Choices of={CONNECTIONS} /></select></label>
      <label><span>Database</span><select value={setup.database} disabled={!may || !!setup.node_id || save.isPending} onChange={(e) => set({ database: e.target.value })}><Choices of={DATABASES} /></select></label>
      {save.error ? <ErrorBox error={save.error} /> : null}
    </div>
  )
}

export function SetupPage() {
  const { setup: id = '' } = useParams()
  const { data: setup, error, isPending, refetch } = useSetup(id)
  const may = useSession().data?.person?.role === 'owner' && !setup?.finished_at
  return (
    <>
      <p className="crumbs"><Link to="/setups">Setups</Link> /</p>
      {isPending ? <Skeleton rows={8} /> : null}
      {error ? <ErrorBox error={error} onRetry={() => void refetch()} /> : null}
      {setup ? (
        <>
          <div className="head">
            <h1>Setup for {setup.client.name}</h1>
            <p className="quiet">{setup.done} of {setup.steps_total} steps · started by {setup.created_by}, <Time at={setup.created_at} />{setup.request_id ? <> · <Link to={`/requests/${setup.request_id}`}>its request</Link></> : null}</p>
          </div>
          {setup.finished_at ? (
            <Notice tone="good"><strong>Finished.</strong> The node is up.{setup.request_id ? <> Tell the customer: set <Link to={`/requests/${setup.request_id}`}>their request</Link> to “Ready”.</> : null}</Notice>
          ) : setup.next ? <p>Next: <strong>{setup.next}</strong></p> : null}
          <AgreedForm setup={setup} may={may} />
          <ol className="steps">
            {setup.steps.map((step) => <Step key={step.step} step={step} setup={setup} may={may}><Inside step={step} setup={setup} may={may} /></Step>)}
          </ol>
        </>
      ) : null}
    </>
  )
}
