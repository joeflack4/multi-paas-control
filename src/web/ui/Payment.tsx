import { useState } from 'react'
import type { SitePayments, SiteRequestLine } from '../../shared/api.ts'
import { api } from '../data/api.ts'
import { useClientPayments } from '../data/requests.ts'
import { ErrorBox, More } from './basics.tsx'
import { Badge } from './Badge.tsx'
import { Time } from './Time.tsx'

const STATUS = { none: 'No payment', trial: 'Trial', paid: 'Paid', failed: 'Failed' }

/** Only `live` is real money. Anything else says so, loudly. */
export function Payment({ payment }: { payment: SiteRequestLine['payment'] }) {
  if (!payment) return <>No payment yet</>
  const { status, mode, ends_at } = payment
  return (
    <span className="payment">
      <Badge tone={status === 'failed' ? 'bad' : status === 'paid' && mode === 'live' ? 'good' : 'off'} icon={status === 'failed' ? 'cross' : status === 'paid' ? 'check' : 'dot'}>{STATUS[status]}</Badge>
      {mode === 'live' ? <span>Real money</span> : <Badge tone="warn" icon="alert">{mode === 'test' ? 'TEST' : 'STAND-IN'}: not real money</Badge>}
      {ends_at ? <span className="sub">Ends <Time at={ends_at} full /></span> : null}
    </span>
  )
}

/** Newest first. The older ones come from `path`, when they are asked for. */
export function Payments({ first, path }: { first: SitePayments; path: string }) {
  const [older, setOlder] = useState<SitePayments | null>(null)
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false })
  const next = (older ?? first).next
  // One that came in between moves the others down, so the same line may come twice
  const known = new Set(first.payments.map((p) => p.event_id))
  const payments = [...first.payments, ...(older?.payments ?? []).filter((p) => p.event_id === null || !known.has(p.event_id))]
  const more = () => {
    setState({ busy: true })
    api<SitePayments>(`${path}?skip=${next}`).then((page) => { setOlder({ payments: [...(older?.payments ?? []), ...page.payments], next: page.next }); setState({ busy: false }) }, (error: unknown) => setState({ busy: false, error }))
  }
  if (!payments.length) return <p className="empty">The site said nothing about payments yet.</p>
  return (
    <>
    <table className="list record">
      <thead><tr><th>Payment</th><th>Plan</th><th>From</th><th>When</th></tr></thead>
      <tbody>
        {payments.map((line, i) => (
          <tr key={line.event_id ?? i}>
            <td className="title"><Payment payment={line.payment} />{i === 0 ? <span className="sub">How it stands now</span> : null}</td>
            <td data-label="Plan"><span className="typed">{line.plan ?? '—'}</span></td>
            <td data-label="From">{line.event_id ? 'News from the site' : 'With a request'}</td>
            <td data-label="When"><Time at={line.at} /></td>
          </tr>
        ))}
      </tbody>
    </table>
    {state.error ? <ErrorBox error={state.error} onRetry={more} /> : null}
    <More has={next !== null} busy={state.busy} onMore={more} />
    </>
  )
}

/** On a client's page. Nothing for a client who didn't come from the site. */
export function ClientPayments({ client }: { client: string }) {
  const { data, error, refetch } = useClientPayments(client)
  if (error) return <ErrorBox error={error} onRetry={() => void refetch()} title="Payments can’t be shown." />
  if (!data?.payments.length) return null
  return (
    <section>
      <h2>Payments on the site</h2>
      <p className="quiet">Only shown. A payment never changes a node.</p>
      <Payments key={client} first={data} path={`/clients/${encodeURIComponent(client)}/payments`} />
    </section>
  )
}
