/** Each agent and its tools: pause, resume, make a tool stricter, and back to what the file says. */
import { useState } from 'react'
import type { ActionRequest, Agents as Data, NodeLine, Person } from '../../../shared/api.ts'
import { named } from '../../../shared/quote.ts'
import { useSession } from '../../data/auth.ts'
import { useAgents } from '../../data/limits.ts'
import { blocked } from '../../data/may.ts'
import { can } from '../../data/nodes.ts'
import { ActionDialog } from '../../ui/ActionDialog.tsx'
import { Badge } from '../../ui/Badge.tsx'
import { ErrorBox, Skeleton } from '../../ui/basics.tsx'
import { Says } from '../../ui/Says.tsx'
import { ClientTime, Time } from '../../ui/Time.tsx'
import { useNodeContext } from './Node.tsx'

type Agent = Data['agents'][number]
type Tool = Agent['tools'][number]
type Pauses = NonNullable<NodeLine['status']>['pauses']
const MODES = { on: 'On', ask: 'Asks a person first', off: 'Off' }
const LOOSE = { off: 0, ask: 1, on: 2 }

function Mode({ mode }: { mode: Tool['mode'] }) {
  return <Badge tone={mode === 'on' ? 'good' : mode === 'ask' ? 'warn' : 'off'} icon={mode === 'on' ? 'check' : mode === 'ask' ? 'question' : 'cross'}>{MODES[mode]}</Badge>
}

function PauseLine({ pause, zone }: { pause: Pauses[number]; zone: string | null }) {
  return (
    <p>
      {pause.agent ? 'Paused' : 'All agents are paused'} by {named(pause.by)}, {pause.via === 'client' ? 'at the client' : pause.via === 'control' ? 'from Control' : 'by the node itself'}, <Time at={pause.since} />.
      {pause.reason ? <> <Says words="The node says why">{pause.reason}</Says></> : null}
      <ClientTime at={pause.since} zone={zone} />
    </p>
  )
}

interface Rights { node: NodeLine; person: Person | null | undefined; ask: (action: ActionRequest) => void }

function ToolRow({ agent, tool, node, person, ask }: Rights & { agent: string; tool: Tool }) {
  const why = blocked(node, person, 'tools', 'helper')
  const owner = person?.role === 'owner'
  const set = (mode: 'ask' | 'off' | null) => ask({ type: 'tool.set', node_id: node.id, agent, tool: tool.name, mode })
  const offered: [string, 'ask' | 'off' | null, boolean][] = [] // Words, mode, would it loosen
  if (tool.mode !== 'ask' && tool.file_mode === 'on') offered.push(['Ask first', 'ask', LOOSE.ask > LOOSE[tool.mode]])
  if (tool.mode !== 'off') offered.push(['Turn off', 'off', false])
  if (tool.mode !== tool.file_mode) offered.push(['Back to the file', null, LOOSE[tool.file_mode] > LOOSE[tool.mode]])
  return (
    <tr>
      <td className="title"><strong>{named(tool.title)}</strong><span className="sub"><code>{tool.name}</code></span></td>
      <td data-label="Changes things">{tool.changes ? 'Yes' : 'No'}</td>
      <td data-label="The file says">{MODES[tool.file_mode]}</td>
      <td data-label="Holds now"><Mode mode={tool.mode} /></td>
      {can(node, 'tools') && node.state !== 'switched_off' ? (
        <td className="act">
          {offered.map(([words, mode, loosens]) => (
            <button key={words} type="button" disabled={!!why || (loosens && !owner)} title={why ?? (loosens && !owner ? 'Only the owner can loosen a tool' : undefined)}
              aria-label={`${words}: ${tool.name} of ${agent}`} onClick={() => set(mode)}>{words}</button>
          ))}
        </td>
      ) : null}
    </tr>
  )
}

function AgentCard({ agent, node, person, ask }: Rights & { agent: Agent }) {
  const pauses = node.status?.pauses.filter((p) => p.agent === null || p.agent === agent.name) ?? []
  const own = pauses.filter((p) => p.agent === agent.name && p.via === 'control')
  const all = pauses.some((p) => p.agent === null && p.via === 'control')
  const byClient = pauses.some((p) => p.via !== 'control')
  const whyPause = blocked(node, person, 'pause', 'helper')
  const whyResume = blocked(node, person, 'pause', 'owner')
  const id = `why-${agent.name}`
  const offers = can(node, 'pause') && node.state !== 'switched_off'
  return (
    <section className="agent" aria-label={`Agent ${agent.name}`}>
      <div className="statusline">
        <h2>{agent.name}</h2>
        <span className="quiet">version {agent.version}</span>
        {agent.paused ? <Badge tone="warn" icon="pause">Paused</Badge> : <Badge tone="good" icon="check">Working</Badge>}
      </div>
      {pauses.map((pause, i) => <PauseLine key={i} pause={pause} zone={node.time_zone} />)}
      {agent.paused && !pauses.length ? <p>Press “Check now” to see who paused it.</p> : null}
      {byClient ? <p>Only the client can resume what the client paused.</p> : null}
      {all && !own.length ? <p>All agents are paused from Control. Resume all of them.</p> : null}
      {offers ? (
        <div className="actions">
          {!own.length ? (
            <button type="button" disabled={!!whyPause} aria-describedby={whyPause ? id : undefined}
              onClick={() => ask({ type: 'agent.pause', node_id: node.id, agent: agent.name })}>Pause {agent.name}</button>
          ) : (
            <button type="button" disabled={!!whyResume} aria-describedby={whyResume ? id : undefined}
              onClick={() => ask({ type: 'agent.resume', node_id: node.id, agent: agent.name })}>Resume {agent.name}</button>
          )}
          {(own.length ? whyResume : whyPause) ? <span id={id} className="quiet">{own.length ? whyResume : whyPause}</span> : null}
        </div>
      ) : null}
      {agent.tools.length ? (
        <table className="list runs tools" aria-label={`Tools of ${agent.name}`}>
          <thead><tr><th>Tool</th><th>Changes things</th><th>The file says</th><th>Holds now</th>{can(node, 'tools') ? <th><span className="hidden">Actions</span></th> : null}</tr></thead>
          <tbody>{agent.tools.map((tool) => <ToolRow key={tool.name} agent={agent.name} tool={tool} node={node} person={person} ask={ask} />)}</tbody>
        </table>
      ) : <p className="empty">This agent has no tools.</p>}
    </section>
  )
}

export function Agents() {
  const node = useNodeContext()
  const person = useSession().data?.person
  const [action, setAction] = useState<ActionRequest | null>(null)
  const off = node.state === 'switched_off'
  const agents = useAgents(node.id, !off && can(node, 'agents'))
  if (off) return <p className="empty">The client switched this node off, so its agents can’t be read or changed.</p>
  if (!can(node, 'agents')) return <p className="empty">This node’s version can’t list its agents, so nothing can be paused or changed here.</p>
  const pauses = node.status?.pauses ?? []
  const whyPause = blocked(node, person, 'pause', 'helper')
  const whyResume = blocked(node, person, 'pause', 'owner')
  const all = pauses.some((p) => p.agent === null && p.via === 'control')
  const ours = pauses.some((p) => p.via === 'control')
  return (
    <>
      {agents.error ? <ErrorBox error={agents.error} onRetry={() => void agents.refetch()} /> : null}
      {agents.isPending ? <Skeleton rows={4} /> : null}
      {!can(node, 'pause') ? <p className="quiet">This node’s version can’t pause agents.</p> : null}
      {!can(node, 'tools') ? <p className="quiet">This node’s version can’t change tools.</p> : null}
      {agents.data && can(node, 'pause') ? (
        <div className="actions">
          {!all ? <button type="button" className="danger" disabled={!!whyPause} onClick={() => setAction({ type: 'agent.pause', node_id: node.id, agent: null })}>Pause all agents</button> : null}
          {ours ? <button type="button" disabled={!!whyResume} onClick={() => setAction({ type: 'agent.resume', node_id: node.id, agent: null })}>Resume all agents</button> : null}
          {whyPause ? <span className="quiet">{whyPause}</span> : ours && whyResume ? <span className="quiet">Resume: {whyResume}</span> : null}
        </div>
      ) : null}
      {agents.data && !agents.data.agents.length ? <p className="empty">This node has no agents.</p> : null}
      {agents.data?.agents.map((agent) => <AgentCard key={agent.name} agent={agent} node={node} person={person} ask={setAction} />)}
      {action ? <ActionDialog action={action} onClose={() => setAction(null)} /> : null}
    </>
  )
}
