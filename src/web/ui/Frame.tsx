import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import type { CallView, Person } from '../../shared/api.ts'
import { signOut } from '../data/auth.ts'
import { sentence } from '../data/format.ts'
import { ErrorBox } from './basics.tsx'
import { Boundary } from './Boundary.tsx'
import { CallBar, ViewBanner } from './Calls.tsx'
import { ThemeSwitch } from './ThemeSwitch.tsx'

// Alerts and Settings join this list when their pages exist.
// `inView`: it shows nothing of other clients, so it stays in the menu during the call view.
const MENU = [
  { to: '/', label: 'Home', inView: true },
  { to: '/clients', label: 'Clients', inView: true },
  { to: '/nodes', label: 'Nodes', inView: true },
  { to: '/requests', label: 'Requests', inView: false },
  { to: '/setups', label: 'Setups', inView: false },
  { to: '/record', label: 'Record', inView: true },
]

export function DemoMark() {
  return <span className="demo">Made-up data</span>
}

export function Frame({ person, demo, view }: { person: Person; demo: boolean; view: CallView | null }) {
  const { key } = useLocation()
  const [error, setError] = useState<unknown>(null)
  const leave = () => { setError(null); signOut().catch(setError) }
  // Never a client's name in a title: titles are kept in the browser's history and suggested in its address bar
  useEffect(() => { document.title = view ? 'Call view · MultiPaaS Control' : 'MultiPaaS Control' }, [!!view])
  return (
    <div className="frame">
      <a className="skip" href="#main">Skip to the page</a>
      <header className="side">
        <div className="brand">
          <Link to="/">MultiPaaS Control</Link>
          {demo ? <DemoMark /> : null}
        </div>
        <nav aria-label="Menu">
          {MENU.filter((item) => !view || item.inView).map((item) => <NavLink key={item.to} to={item.to} end={item.to === '/'}>{item.label}</NavLink>)}
        </nav>
        <div className="who">
          <span><strong>{person.name}</strong> <span className="quiet">{sentence(person.role)}</span></span>
          <ThemeSwitch />
          <button type="button" onClick={leave}>Sign out</button>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {error ? <ErrorBox error={error} onRetry={leave} title="Sign out failed." /> : null}
        {/* A new key when the view changes, so that nothing that was on screen stays */}
        <div key={view?.client_id ?? ''}>
          {view ? <ViewBanner view={view} /> : null}
          <Boundary what="Your call" on={key}><CallBar person={person} /></Boundary>
          <Boundary what="This page" on={key}><Outlet /></Boundary>
        </div>
      </main>
    </div>
  )
}
