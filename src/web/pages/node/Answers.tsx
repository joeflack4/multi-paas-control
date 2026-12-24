/** "What is unusual": the node's answers against its own past, never against another client's node. */
import type { AnswerMetric, AnswerRow, Answers as Data, AnswerSpan, AnswerWord } from '../../../shared/api.ts'
import { own } from '../../../shared/checks.ts'
import { Badge, type Icon, type Tone } from '../../ui/Badge.tsx'
import { Says } from '../../ui/Says.tsx'
import { ClientTime, Time } from '../../ui/Time.tsx'

const seconds = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} s`
const dollars = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`
const rate = (n: number) => (n < 10 && n % 1 ? n.toFixed(1) : String(Math.round(n)))

const METRICS: Record<AnswerMetric, [string, (n: number) => string, string]> = {
  refusals: ['Refusals', rate, 'per 100 finished runs'],
  unconfirmed: ['Not confirmed by the app’s check', rate, 'per 100 finished runs'],
  handovers: ['Handed over to a person', rate, 'per 100 finished runs'],
  refused_claims: ['The check disagreed at least once', rate, 'per 100 finished runs'],
  failures: ['Failed', rate, 'per 100 ended runs'],
  p50: ['Usual time (median)', seconds, 'for one run'],
  p95: ['Slow runs (95th percentile)', seconds, 'for one run'],
  cost: ['Cost', dollars, 'for one run'],
}

const WORDS: Record<Exclude<AnswerWord, 'not_counted' | 'left_out'>, [Tone, Icon, string]> = {
  much_higher: ['warn', 'alert', 'Much higher'], higher: ['warn', 'alert', 'Higher'], same: ['off', 'check', 'About the same'],
  lower: ['info', 'dot', 'Lower'], much_lower: ['info', 'dot', 'Much lower'], too_few: ['off', 'question', 'Too few runs to say'],
}

/** `only`: there is nothing to compare with, so just the newer side. */
function Row({ row, only }: { row: AnswerRow; only: boolean }) {
  const [label, format, unit] = METRICS[row.metric]
  const name = <td className="title"><strong>{label}</strong><span className="sub">{unit}</span></td>
  const value = (n: number | null) => (n === null ? '—' : format(n))
  if (row.word === 'not_counted') return <tr>{name}<td className="uncounted" colSpan={only ? 1 : 4}>The node doesn’t count this</td></tr>
  if (only || row.word === 'left_out') return <tr>{name}<td data-label="Now" className="number">{value(row.now)}</td></tr>
  const [tone, icon, word] = WORDS[row.word]
  const more = row.now === null || row.before === null ? null : row.now - row.before
  return (
    <tr>
      {name}
      <td data-label="Now" className="number">{value(row.now)}</td>
      <td data-label="Before" className="number">{value(row.before)}</td>
      <td data-label="Difference" className="number">{more === null ? '—' : format(Math.abs(more)) === format(0) ? 'None' : `${format(Math.abs(more))} ${more > 0 ? 'more' : 'less'}`}</td>
      <td data-label="So"><Badge tone={tone} icon={icon}>{word}</Badge></td>
    </tr>
  )
}

function Table({ label, span, now, before }: { label: string; span: AnswerSpan; now: string; before: string }) {
  const only = span.left_out === 'before'
  const cut = span.left_out ? <p className="empty">The node left out its oldest runs, so this time can’t be compared.</p> : null
  if (span.left_out === 'both') return cut
  return (
    <>
      {cut}
      <p className="quiet">{now}: {span.runs.now} ended runs, {span.done.now} of them finished.{only ? '' : ` ${before}: ${span.runs.before} and ${span.done.before}.`}</p>
      <table className="list answers" aria-label={label}>
        <thead><tr><th>What</th><th>Now</th>{only ? null : <><th>Before</th><th>Difference</th><th>So</th></>}</tr></thead>
        <tbody>{span.rows.map((row) => <Row key={row.metric} row={row} only={only} />)}</tbody>
      </table>
    </>
  )
}

const KINDS: Record<string, string> = { version: 'An update', tool: 'A tool change', limit: 'A limit change' }
const UNKNOWN: Record<string, string> = {
  unsupported: 'This node’s version doesn’t list its changes, so there is nothing to compare since one.',
  unreachable: 'The node didn’t answer about its changes. Press “Check now” to try again.',
}

function Since({ change, zone }: { change: Data['change']; zone: string | null }) {
  if (change.state === 'unknown') return <p className="empty">{own(UNKNOWN, change.why) ?? 'The node’s changes couldn’t be read.'}</p>
  if (change.state === 'none') return <p className="empty">No change to the version, a tool or a limit is known.</p>
  return (
    <>
      <p>{own(KINDS, change.kind) ?? 'A change'} <Time at={change.at} /><ClientTime at={change.at} zone={zone} />. <Says>{change.what}</Says></p>
      {change.state === 'too_old'
        ? <p className="empty">It was more than 7 days ago. The node’s numbers don’t reach far enough to compare, so see the weeks above.</p>
        : <Table label="Since the last change" span={change.span} now="Since it" before="The same time before" />}
    </>
  )
}

export function Answers({ data, zone }: { data: Data; zone: string | null }) {
  return (
    <>
      <h3>Last 7 days against the 7 days before</h3>
      <Table label="Week against week" span={data.week} now="Last 7 days" before="The 7 days before" />
      <h3>Since the last change</h3>
      <Since change={data.change} zone={zone} />
      <p className="quiet">This node against its own past. Times are worked out from hourly numbers, so they are close, not exact.</p>
    </>
  )
}
