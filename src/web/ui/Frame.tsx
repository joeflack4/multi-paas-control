import { useState } from 'react'
import { Link, NavLink, Outlet } from 'react-router'
import type { Person } from '../../shared/api.ts'
import { signOut } from '../data/auth.ts'
import { sentence } from '../data/format.ts'
import { ErrorBox } from './basics.tsx'
import { ThemeSwitch } from './ThemeSwitch.tsx'

// Home, Clients, Alerts, Requests, Setups and Settings join this list when their pages exist.
const MENU = [
  { to: '/nodes', label: 'Nodes' },
  { to: '/record', label: 'Record' },
]

export function DemoMark() {
  return <span className="demo">Made-up data</span>
}

export function Frame({ person, demo }: { person: Person; demo: boolean }) {
  const [error, setError] = useState<unknown>(null)
  const leave = () => { setError(null); signOut().catch(setError) }
  return (
    <div className="frame">
      <a className="skip" href="#main">Skip to the page</a>
      <header className="side">
        <div className="brand">
          <Link to="/nodes">MultiPaaS Control</Link>
          {demo ? <DemoMark /> : null}
        </div>
        <nav aria-label="Menu">
          {MENU.map((item) => <NavLink key={item.to} to={item.to}>{item.label}</NavLink>)}
        </nav>
        <div className="who">
          <span><strong>{person.name}</strong> <span className="quiet">{sentence(person.role)}</span></span>
          <ThemeSwitch />
          <button type="button" onClick={leave}>Sign out</button>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {error ? <ErrorBox error={error} onRetry={leave} title="Sign out failed." /> : null}
        <Outlet />
      </main>
    </div>
  )
}
