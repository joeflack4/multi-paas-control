import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import type { SiteRequestFull, SiteRequestGone } from '../../shared/api.ts'
import { quote } from '../../shared/quote.ts'
import { useSession } from '../data/auth.ts'
import { EXPECTED, KINDS, REGIONS, SENSITIVE, STATES, useRequest, useSaveRequest, WORDINGS } from '../data/requests.ts'
import { useSetups } from '../data/setups.ts'
import { ErrorBox, Facts, Notice, Skeleton } from '../ui/basics.tsx'
import { Badge } from '../ui/Badge.tsx'
import { Boundary } from '../ui/Boundary.tsx'
import { Payment, Payments } from '../ui/Payment.tsx'
import { Time } from '../ui/Time.tsx'
import { RequestState } from './Requests.tsx'
import { StartSetup } from './Setups.tsx'

type State = SiteRequestFull['state']

function Answer({ request }: { request: SiteRequestFull }) {
  const save = useSaveRequest(request.request_id, 'answer')
  const [state, setState] = useState<State>(request.state)
  const [message, setMessage] = useState(request.message)
  const [url, setUrl] = useState(request.node_url ?? '')
  const choose = (next: State) => {
    // Words that a person wrote stay. Ready-made ones follow the state
    if (message === request.message || Object.values(WORDINGS).includes(message)) setMessage(next === request.state ? request.message : WORDINGS[next])
    setState(next)
  }
  const same = state === request.state && message.trim() === request.message && (state === 'ready' ? url.trim() : '') === (request.node_url ?? '')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate({ state, message, node_url: state === 'ready' && url.trim() ? url.trim() : null })
  }
  return (
    <form autoComplete="off" className="panel" onSubmit={submit}>
      <h2>What the customer sees</h2>
      <p className="quiet">The site shows these, and nothing else from here. Control sends no email.</p>
      <label className="field"><span>State</span>
        <select value={state} onChange={(e) => choose(e.target.value as State)}>{Object.entries(STATES).map(([id, words]) => <option key={id} value={id}>{words}</option>)}</select>
      </label>
      <label className="field"><span>Message <span className="quiet">({message.length} of 500)</span></span>
        <textarea rows={3} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      {state === 'ready' ? (
        <label className="field"><span>Address of the node <span className="quiet">(https, can stay empty)</span></span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" inputMode="url" /></label>
      ) : null}
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="buttons">
        {message !== WORDINGS[state] ? <button type="button" onClick={() => setMessage(WORDINGS[state])}>Use the ready-made words</button> : null}
        <button type="submit" className="primary" disabled={same || !message.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save for the customer'}</button>
      </div>
      {save.isSuccess && same ? <Notice tone="good">Saved. The customer sees it when they open the site.</Notice> : null}
    </form>
  )
}

function MakeClient({ request }: { request: SiteRequestFull }) {
  const save = useSaveRequest(request.request_id, 'client')
  const clients = useSetups().data?.clients ?? []
  const [known, setKnown] = useState(false)
  const [id, setId] = useState('')
  const [name, setName] = useState(request.company ?? '')
  const [problem, setProblem] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!known && !/^[a-z0-9][a-z0-9-]{1,59}$/.test(id)) return setProblem('The id has 2 to 60 small letters, digits and hyphens, such as harbor-books.')
    if (known ? !id : !name.trim()) return setProblem(known ? 'Choose a client.' : 'Give the client a name.')
    setProblem('')
    save.mutate({ client_id: id, name: known ? null : name.trim() })
  }
  const swap = (next: boolean) => { setKnown(next); setId(''); setProblem('') }
  return (
    <form autoComplete="off" className="panel" onSubmit={submit} noValidate>
      <h2>Make this a client</h2>
      <p className="quiet">Later requests and payments of this customer go to the same client.</p>
      <fieldset className="choice"><legend className="hidden">New or known client</legend>
        <label><input type="radio" name="known" checked={!known} onChange={() => swap(false)} /> A new client</label>
        <label><input type="radio" name="known" checked={known} onChange={() => swap(true)} /> One that is here already</label>
      </fieldset>
      {known ? (
        <label className="field"><span>Client</span>
          <select value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose…</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
      ) : (
        <>
          <label className="field"><span>Name</span><input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Id, which you choose <span className="quiet">(can’t be changed. A code name, if the name must stay private)</span></span>
            <input value={id} maxLength={60} onChange={(e) => setId(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} /></label>
        </>
      )}
      {problem ? <p className="problem" role="alert">{problem}</p> : null}
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="buttons"><button type="submit" className="primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : known ? 'Link to this client' : 'Make the client'}</button></div>
    </form>
  )
}

function Next({ request, owner }: { request: SiteRequestFull; owner: boolean }) {
  if (!request.client) return owner ? <MakeClient request={request} /> : null
  return (
    <section className="panel">
      <h2>Client</h2>
      <p>This customer is the client <Link to={`/clients/${request.client.id}`}>{request.client.name}</Link>.</p>
      {request.setup_id ? <p><Link to={`/setups/${request.setup_id}`}>Open the setup of this request</Link></p>
        : owner && request.contents.node ? <StartSetup clientId={request.client.id} requestId={request.request_id} /> : null}
    </section>
  )
}

/** Deleted: only its id and state are left. */
function Gone({ request }: { request: SiteRequestGone }) {
  return (
    <>
      <div className="head"><h1>A deleted request</h1><p className="quiet"><code>{request.request_id}</code></p></div>
      <div className="statusline"><RequestState state={request.state} /></div>
      <Notice>What the customer sent was deleted <Time at={request.deleted_at} />. The site asks for that, or it was too old. It can’t be brought back.</Notice>
      {request.client ? <p>The customer is the client <Link to={`/clients/${request.client.id}`}>{request.client.name}</Link>. The client and its nodes stay as they are.</p> : null}
      {request.setup_id ? <p><Link to={`/setups/${request.setup_id}`}>Open the setup of this request</Link></p> : null}
    </>
  )
}

export function RequestPage() {
  const { request: id = '' } = useParams()
  const { data, error, isPending, refetch } = useRequest(id)
  const request = data?.deleted_at === null ? data : null
  const owner = useSession().data?.person?.role === 'owner'
  const sent = request?.contents
  const special = sent?.node && !['none', 'personal'].includes(sent.node.sensitive_data)
  return (
    <>
      <p className="crumbs"><Link to="/requests">Requests</Link> /</p>
      {isPending ? <Skeleton rows={6} /> : null}
      {error ? <ErrorBox error={error} onRetry={() => void refetch()} /> : null}
      {data && data.deleted_at !== null ? <Gone request={data} /> : null}
      {request && sent ? (
        <>
          <div className="head"><h1 className="typed">{quote(sent.company ?? sent.contact_name ?? sent.contact_email)}</h1><p className="quiet">So the customer calls themselves · {KINDS[sent.kind]} · came <Time at={request.received_at} /></p></div>
          <div className="statusline"><RequestState state={request.state} /><Payment payment={request.payment} /></div>
          {special ? <Notice tone="warn"><strong>Sensitive data: {SENSITIVE[sent.node!.sensitive_data]}.</strong> Settle the agreements and the kind of database before anything is set up.</Notice> : null}
          <h2>Who</h2>
          <p className="quiet">As the customer wrote it. “Verified” is the site’s word: Control hasn’t checked anything itself.</p>
          <Facts items={[
            ['Company', <span className="typed">{sent.company ?? '—'}</span>],
            ['Name', <span className="typed">{sent.contact_name ?? '—'}</span>],
            ['Email', <><span className="typed">{sent.contact_email}</span> {sent.contact_email_verified ? <Badge tone="good" icon="check">Verified</Badge> : <Badge tone="warn" icon="alert">Not verified</Badge>}</>],
            ['Plan', <span className="typed">{sent.plan ?? '—'}</span>],
            ['Accepted terms', <span className="typed">{sent.terms_version ?? 'None'}</span>],
            ['Id on the site', <code>{sent.customer_id}</code>],
          ]} />
          {sent.node ? (
            <>
              <h2>The node they ask for</h2>
              <Facts items={[
                ['Their name for it', <span className="typed">{sent.node.name}</span>],
                ['Region', sent.node.region ? REGIONS[sent.node.region] : 'Not said'],
                ['Expected use', EXPECTED[sent.node.expected_use]],
                ['Sensitive data', SENSITIVE[sent.node.sensitive_data]],
              ]} />
              <h2>What they want to use it for</h2>
              {sent.node.use.trim() ? <><p className="quiet">The customer wrote:</p><blockquote className="typed">{sent.node.use}</blockquote></> : <p className="empty">They wrote nothing.</p>}
            </>
          ) : null}
          <div className="panels">
            <Next request={request} owner={owner} />
            {owner ? <Answer request={request} /> : (
              <section className="panel"><h2>What the customer sees</h2><p>{STATES[request.state]}</p><p className="typed">{request.message}</p></section>
            )}
          </div>
          <h2>Payments of this customer</h2>
          <p className="quiet">Only shown. A payment never changes a node.</p>
          <Boundary what="Payments" on={request}><Payments key={request.request_id} first={{ payments: request.payments, next: request.payments_next }} path={`/requests/${request.request_id}/payments`} /></Boundary>
          <p className="quiet">The site says when this is deleted.{request.delete_after ? <> If it says nothing more about this customer, Control deletes it on <Time at={request.delete_after} full />.</> : null}</p>
        </>
      ) : null}
    </>
  )
}
