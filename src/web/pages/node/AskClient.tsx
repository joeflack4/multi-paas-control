/** Text and approvals are off at the node: what to say to the client, where their switch is, and whether it changed. */
import { useState } from 'react'
import type { NodeLine } from '../../../shared/api.ts'
import { useRefresh } from '../../data/nodes.ts'
import { ErrorBox, Notice } from '../../ui/basics.tsx'
import { Time } from '../../ui/Time.tsx'

const WORDS = {
  text: {
    title: 'The client doesn’t allow Control to see text',
    say: 'To see what your assistant said, I need you to allow it. I can then read one conversation at a time, each with a reason that you can see in your record. Could an owner on your side switch on looking at text?',
    on: 'The client allows looking at text now.',
  },
  decisions: {
    title: 'The client doesn’t allow Control to approve or refuse for them',
    say: 'For me to approve or refuse this for you, you need to allow it. It stays your decision: tell me what you want, and it goes in your record with my name. Could an owner on your side switch on approving and refusing?',
    on: 'The client allows approving and refusing now.',
  },
}

export function switchedOn(node: NodeLine, what: keyof typeof WORDS) {
  const connection = node.status?.connection
  return what === 'text' ? connection?.text === true : connection?.decisions === true
}

export function AskClient({ node, what }: { node: NodeLine; what: keyof typeof WORDS }) {
  const refresh = useRefresh(node.id)
  const on = switchedOn(node, what)
  const [wasOff] = useState(!on)
  const [asked, setAsked] = useState(false)
  const words = WORDS[what]
  if (on) {
    const until = what === 'text' ? node.status?.connection.text_until : null
    return wasOff ? <Notice tone="good"><strong>{words.on}</strong>{until ? <> Until <Time at={until} full />.</> : null}</Notice> : null
  }
  return (
    <section className="box" aria-label="Ask the client">
      <h2>{words.title}</h2>
      <p>Read this to them:</p>
      <blockquote>{words.say}</blockquote>
      <p>Where their switch is: in their node’s own dashboard, in the settings for MultiPaaS Control. Only an owner at the client can change it, and they can switch it off again after the call.</p>
      <div className="actions">
        <button type="button" disabled={refresh.asking} onClick={() => { setAsked(true); refresh.check() }}>{refresh.asking ? 'Asking the node…' : 'Check again'}</button>
        {asked && !refresh.asking && !refresh.error ? <span role="status">Still off.</span> : null}
      </div>
      {refresh.error ? <ErrorBox error={refresh.error} title="Check failed." /> : null}
    </section>
  )
}
