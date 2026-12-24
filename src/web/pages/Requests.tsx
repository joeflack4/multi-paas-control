import { Link, useSearchParams } from 'react-router'
import { useSession } from '../data/auth.ts'
import { KINDS, SENSITIVE, STATES, useRequests, useSiteKeys } from '../data/requests.ts'
import type { SiteRequestLine } from '../../shared/api.ts'
import { quote } from '../../shared/quote.ts'
import { ErrorBox, More, Notice, Skeleton } from '../ui/basics.tsx'
import { Boundary } from '../ui/Boundary.tsx'
import { Badge, type Icon, type Tone } from '../ui/Badge.tsx'
import { Payment } from '../ui/Payment.tsx'
import { PublicKeys } from '../ui/PublicKeys.tsx'
import { Time } from '../ui/Time.tsx'

const LOOKS: Record<SiteRequestLine['state'], [Tone, Icon]> = {
  received: ['info', 'dot'], in_review: ['info', 'dot'], needs_customer: ['warn', 'pause'], setting_up: ['info', 'dot'], ready: ['good', 'check'], declined: ['off', 'cross'], cancelled: ['off', 'cross'],
}
export function RequestState({ state }: { state: SiteRequestLine['state'] }) {
  const [tone, icon] = LOOKS[state]
  return <Badge tone={tone} icon={icon}>{STATES[state]}</Badge>
}

/** Never silently: a line that is missing here may be a customer who waits. */
export function Skipped({ count }: { count: number }) {
  return count ? <Notice tone="warn"><strong>{count === 1 ? '1 request' : `${count} requests`} can’t be shown.</strong> What is kept of {count === 1 ? 'it' : 'them'} makes no sense. Look at the site for new customers.</Notice> : null
}

function SiteKeys() {
  const keys = useSiteKeys()
  const owner = useSession().data?.person?.role === 'owner'
  return (
    <section>
      <h2>Keys of the site</h2>
      <p className="quiet">Control takes in only what is signed with one of these. Only the public half comes here.</p>
      {keys.error ? <ErrorBox error={keys.error} onRetry={() => void keys.refetch()} /> : null}
      {keys.data ? <PublicKeys keys={keys.data} may={owner} add={(key) => ({ type: 'site_key.add', ...key })} retire={(kid) => ({ type: 'site_key.retire', kid })} /> : null}
    </section>
  )
}

export function Requests() {
  const [params, setParams] = useSearchParams()
  const state = Object.keys(STATES).find((s) => s === params.get('state')) ?? ''
  const requests = useRequests(state)
  const lines = requests.data?.pages.flatMap((page) => page.requests)
  const skipped = requests.data?.pages.reduce((sum, page) => sum + page.skipped, 0) ?? 0
  return (
    <>
      <div className="head"><h1>Requests</h1><p className="quiet">From the public site, newest first. Nothing starts by itself.</p></div>
      <div className="filters">
        <label><span>State</span>
          <select value={state} onChange={(e) => setParams(e.target.value ? { state: e.target.value } : {}, { replace: true })}>
            <option value="">Any</option>{Object.entries(STATES).map(([id, words]) => <option key={id} value={id}>{words}</option>)}
          </select>
        </label>
      </div>
      {requests.error ? <ErrorBox error={requests.error} onRetry={() => void (lines ? requests.fetchNextPage() : requests.refetch())} /> : null}
      {requests.isPending ? <Skeleton rows={6} /> : null}
      {lines && !lines.length && !skipped ? <p className="empty">{state ? 'No request is in this state.' : 'No requests yet.'}</p> : null}
      <Skipped count={skipped} />
      {lines?.length ? (
        <table className="list record">
          <thead><tr><th>Who, as the customer wrote it</th><th>What</th><th>State</th><th>Payment</th><th>Sensitive data</th><th>Client</th><th>Came</th></tr></thead>
          <tbody>
            {lines.map((r) => (
              <Boundary key={r.request_id} row={7} what="This request" on={r}><tr>
                <td className="title">
                  <Link to={`/requests/${r.request_id}`} className="typed">{quote(r.company ?? r.contact_name ?? r.contact_email)}</Link>
                  <span className="sub typed">{r.contact_email}{r.contact_email_verified ? '' : ' (not verified)'}</span>
                </td>
                <td data-label="What">{KINDS[r.kind]}{r.plan ? <span className="sub typed">{r.plan}</span> : null}</td>
                <td data-label="State"><RequestState state={r.state} /></td>
                <td data-label="Payment"><Payment payment={r.payment} /></td>
                <td data-label="Sensitive data">{r.sensitive_data ? SENSITIVE[r.sensitive_data] : '—'}</td>
                <td data-label="Client">{r.client?.name ?? '—'}</td>
                <td data-label="Came"><Time at={r.received_at} /></td>
              </tr></Boundary>
            ))}
          </tbody>
        </table>
      ) : null}
      <More has={requests.hasNextPage} busy={requests.isFetchingNextPage} onMore={() => void requests.fetchNextPage()} />
      <SiteKeys />
    </>
  )
}
