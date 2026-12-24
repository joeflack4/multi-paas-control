import type { NodeLine } from '../../../shared/api.ts'
import { named, quote } from '../../../shared/quote.ts'
import { can } from '../../data/nodes.ts'
import { Notice } from '../../ui/basics.tsx'
import { Says } from '../../ui/Says.tsx'
import { Time } from '../../ui/Time.tsx'

const PARTS: [string, string][] = [
  ['metrics', 'charts'], ['limits', 'limits'], ['set_limits', 'changing limits'], ['retry', 'retrying a run'], ['stop', 'stopping a run'],
  ['text', 'reading text'], ['check', 'self-check'], ['runs', 'runs'],
]

/** What is special about this node, in words. */
export function NodeBanners({ node }: { node: NodeLine }) {
  if (node.state === 'switched_off') {
    return (
      <Notice tone="warn">
        <p><strong>Switched off by the client</strong>{node.switched_off_since ? <> since <Time at={node.switched_off_since} full /></> : null}.</p>
        <p>Only the client can switch it on.</p>
      </Notice>
    )
  }
  const status = node.status
  const missing = status ? PARTS.filter(([key]) => !can(node, key)).map(([, words]) => words) : []
  return (
    <>
      {node.state === 'unreachable' ? (
        <Notice tone="bad">
          <p><strong>Unreachable.</strong> The last try{node.tried_at ? <>, <Time at={node.tried_at} />,</> : null} got no answer.</p>
          <p>{node.seen_at ? <>What you see below is the last answer, from <Time at={node.seen_at} full />.</> : 'It has never answered.'}</p>
        </Notice>
      ) : null}
      {node.state === 'unknown' ? <Notice>Control has never asked this node. Press “Check now”.</Notice> : null}
      {status?.connection.mode === 'read' ? (
        <Notice tone="warn"><strong>Changes are off.</strong> The client turned changes off at the node. You can look, but not change anything.</Notice>
      ) : null}
      {status?.pauses.map((pause) => (
        <Notice key={pause.agent ?? 'all'} tone="warn">
          <strong>{pause.agent ? `Agent ${quote(pause.agent)} is paused` : 'All agents are paused'}</strong> by {named(pause.by)}{pause.via === 'client' ? ' at the client' : ''}, <Time at={pause.since} />.
          {pause.reason ? <> <Says words="The node says why">{pause.reason}</Says></> : null}
        </Notice>
      ))}
      {missing.length ? <Notice>This node runs version {status?.version}, which doesn’t support: {missing.join(', ')}.</Notice> : null}
    </>
  )
}
