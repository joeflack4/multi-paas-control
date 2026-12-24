import { useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { hasPasskeys, passkeyWords, register, signIn, useSession } from '../data/auth.ts'
import { Notice } from '../ui/basics.tsx'
import { DemoMark } from '../ui/Frame.tsx'

function usePasskey() {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function run(work: () => Promise<void>) {
    setBusy(true)
    setProblem(null)
    try {
      await work()
    } catch (error) {
      setProblem(passkeyWords(error))
    } finally {
      setBusy(false)
    }
  }
  return { busy, problem, run }
}

const NO_PASSKEYS = <Notice tone="bad">This browser has no passkeys. Use a current browser, over HTTPS or at localhost.</Notice>

function Card({ title, demo, children }: { title: string; demo: boolean; children: React.ReactNode }) {
  return (
    <main className="signin">
      <div className="card">
        <p className="brand">MultiPaaS Control {demo ? <DemoMark /> : null}</p>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  )
}

export function SignIn({ setup, demo }: { setup: boolean; demo: boolean }) {
  const { busy, problem, run } = usePasskey()
  return (
    <Card title="Sign in" demo={demo}>
      {setup ? <Notice>Nobody has an account yet. Open the one-time setup link that the server prints.</Notice> : null}
      {!hasPasskeys() ? NO_PASSKEYS : null}
      {problem ? <p className="problem" role="alert">{problem}</p> : null}
      {setup ? null : (
        <button type="button" className="primary wide" disabled={busy || !hasPasskeys()} onClick={() => void run(signIn)}>
          {busy ? 'Waiting for your passkey…' : 'Sign in with a passkey'}
        </button>
      )}
    </Card>
  )
}

export function Setup() {
  const [params] = useSearchParams()
  const token = params.get('token')
  const navigate = useNavigate()
  const demo = useSession().data?.demo ?? false
  const [name, setName] = useState('')
  const { busy, problem, run } = usePasskey()
  function submit(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      await register(token!, name.trim())
      await navigate('/nodes', { replace: true })
    })
  }
  return (
    <Card title="Make your passkey" demo={demo}>
      {!token ? <Notice tone="bad">This address has no setup token. Open the whole link that the server printed.</Notice> : null}
      {!hasPasskeys() ? NO_PASSKEYS : null}
      {token ? (
        <form onSubmit={submit}>
          <p>A passkey is how you sign in. There is no password. The setup link works once, for 30 minutes.</p>
          <label className="field">
            <span>Your name</span>
            <input value={name} autoComplete="name" maxLength={120} onChange={(e) => setName(e.target.value)} />
          </label>
          {problem ? <p className="problem" role="alert">{problem}</p> : null}
          <button type="submit" className="primary wide" disabled={busy || !hasPasskeys()}>
            {busy ? 'Waiting for your passkey…' : 'Make a passkey'}
          </button>
        </form>
      ) : null}
    </Card>
  )
}
