import type { ReactNode } from 'react'
import type { NodeState, RecordLine, Run } from '../../shared/api.ts'

export type Tone = 'good' | 'warn' | 'bad' | 'off' | 'info'
export type Icon = 'check' | 'alert' | 'cross' | 'pause' | 'question' | 'dot' | 'plug'

const PATHS: Record<Icon, string> = {
  check: 'M3 8.5l3.2 3.2L13 4.8',
  alert: 'M8 2.5l6 11H2zM8 6.8v3M8 11.6v.1',
  cross: 'M4 4l8 8M12 4l-8 8',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  question: 'M5.8 5.8a2.3 2.3 0 114 1.6c-1 .9-1.8 1.2-1.8 2.3M8 12.4v.1',
  dot: 'M8 5a3 3 0 100 6 3 3 0 100-6z',
  plug: 'M5 2v4M11 2v4M3.5 6h9v2a4.5 4.5 0 01-9 0zM8 12.5V15',
}

/** State is a word and a shape, never only a colour. */
export function Badge({ tone, icon, children }: { tone: Tone; icon: Icon; children: ReactNode }) {
  return (
    <span className={`badge ${tone}`}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d={PATHS[icon]} /></svg>
      {children}
    </span>
  )
}

const STATES: Record<NodeState, [Tone, Icon, string]> = {
  healthy: ['good', 'check', 'Healthy'],
  attention: ['warn', 'alert', 'Needs a look'],
  unhealthy: ['bad', 'cross', 'Unhealthy'],
  unreachable: ['bad', 'plug', 'Unreachable'],
  switched_off: ['off', 'pause', 'Switched off'],
  unknown: ['off', 'question', 'Not asked yet'],
}
export function StateBadge({ state }: { state: NodeState }) {
  const [tone, icon, word] = STATES[state]
  return <Badge tone={tone} icon={icon}>{word}</Badge>
}

const RUNS: Record<Run['status'], [Tone, Icon, string]> = {
  running: ['info', 'dot', 'Running'],
  waiting_for_approval: ['warn', 'pause', 'Waiting'],
  done: ['good', 'check', 'Done'],
  failed: ['bad', 'cross', 'Failed'],
  stopped: ['off', 'pause', 'Stopped'],
}
export function RunBadge({ status, stopping }: { status: Run['status']; stopping: boolean }) {
  const [tone, icon, word] = stopping ? (['warn', 'pause', 'Stopping'] as const) : RUNS[status]
  return <Badge tone={tone} icon={icon}>{word}</Badge>
}

const OUTCOMES: Record<RecordLine['outcome'], [Tone, Icon, string]> = {
  ok: ['good', 'check', 'OK'],
  started: ['info', 'dot', 'Started'],
  refused: ['warn', 'alert', 'Refused'],
  failed: ['bad', 'cross', 'Failed'],
  unsure: ['warn', 'question', 'Unsure'],
}
export function OutcomeBadge({ outcome }: { outcome: RecordLine['outcome'] }) {
  const [tone, icon, word] = OUTCOMES[outcome]
  return <Badge tone={tone} icon={icon}>{word}</Badge>
}
