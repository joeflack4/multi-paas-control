/** The checklist for bringing a node to life: "Setting up the first client" in docs/hosting.md, in the order of work. */
import type { SetupStep, StepWho } from '../shared/api.ts'

interface Step { step: string; title: string; about: string; who: StepWho; after: string[]; may_skip?: boolean }

const WORK: Step[] = [
  { step: 'shared', who: 'you', after: [], title: 'The shared part is ready',
    about: 'Once, before the first client: the business Google organization and billing account, the paid Neon organization, the shared project for GitHub and the image, and the new-client script, rehearsed with a fake client.' },
  { step: 'agreements', who: 'you', after: [], title: 'Contract and data agreements are signed',
    about: 'For health data, also the health agreements with Google and Neon. Neon needs Scale for that, in its own organization.' },
  { step: 'choices', who: 'you', after: [], title: 'Database, connection and code name are chosen',
    about: 'Set the database and the connection above. If the client\'s name must stay private, use a code name for ids, files and projects.' },
  { step: 'node', who: 'control', after: ['choices'], title: 'Make the node and its key', about: 'You choose the node\'s id. Control makes a key pair and shows only the public half.' },
  { step: 'file', who: 'later', after: ['choices'], title: 'Put the client\'s file into MultiPaaS', about: 'Copy the text below into clients/ in a pull request, and merge it yourself.' },
  { step: 'project', who: 'later', after: ['shared', 'agreements'], title: 'Make the Google project',
    about: 'Billing link, services, accounts, places for secrets, deploy trust for this repo only, alerts and a spend cap for Cloud Run.' },
  { step: 'database', who: 'later', after: ['shared', 'agreements', 'choices'], title: 'Make the database', about: 'A project of its own, 7 days of restore, scheduled backups, and a nightly copy somewhere else.' },
  { step: 'model_key', who: 'you', after: ['project'], title: 'Make the model key, with its own limit', about: 'Put it straight into the client\'s secrets. Never paste it here.' },
  { step: 'event_key', who: 'control', after: ['node'], may_skip: true, title: 'Take in the node\'s event key',
    about: 'The node signs its events with a key pair of its own. Its private half goes into the node\'s secrets as AGENTS_CONTROL_EVENT_KEY. Only the public half comes here.' },
  { step: 'settings', who: 'later', after: ['node', 'project'], title: 'Give the node its settings', about: 'The settings for Control are shown below. Nothing in them is secret.' },
  { step: 'deploy', who: 'you', after: ['file', 'database', 'model_key', 'event_key', 'settings'], title: 'Approve the first deploy', about: 'Start it on GitHub. If the node got another address than planned, change it at the command line: npm run control -- node-address.' },
  { step: 'contact', who: 'control', after: ['deploy'], title: 'First contact', about: 'Control asks the node for the first time.' },
  { step: 'restore', who: 'later', after: ['deploy'], title: 'Test a restore', about: 'Bring a backup back into an empty database, and look at it.' },
]
export const STEPS: Step[] = [...WORK, {
  step: 'last', who: 'control', after: WORK.map((s) => s.step), title: 'Last check', about: 'Is it healthy, and is the connection what was agreed? This finishes the setup.',
}]

export interface StepRow { step: string; state: SetupStep['state']; note: string; done_at: Date | null; done_by: string | null }

export function withState(rows: StepRow[]): SetupStep[] {
  const state = new Map(rows.map((r) => [r.step, r]))
  const open = (step: string) => (state.get(step)?.state ?? 'open') === 'open'
  return STEPS.map(({ step, title, about, who, after, may_skip = who !== 'control' }) => {
    const row = state.get(step)
    return {
      step, title, about, who, may_skip, waits_for: after.filter(open).map((a) => STEPS.find((s) => s.step === a)!.title),
      state: row?.state ?? 'open', note: row?.note ?? '', done_at: row?.done_at?.toISOString() ?? null, done_by: row?.done_by ?? null,
    }
  })
}
