import { Link, Route, Routes } from 'react-router'
import { useSession } from './data/auth.ts'
import { ClientPage } from './pages/Client.tsx'
import { Clients } from './pages/Clients.tsx'
import { Home } from './pages/Home.tsx'
import { Agents } from './pages/node/Agents.tsx'
import { Charts } from './pages/node/Charts.tsx'
import { Limits } from './pages/node/Limits.tsx'
import { NodePage } from './pages/node/Node.tsx'
import { Overview } from './pages/node/Overview.tsx'
import { Runs } from './pages/node/Runs.tsx'
import { Nodes } from './pages/Nodes.tsx'
import { NodeRecord, RecordPage } from './pages/Record.tsx'
import { RequestPage } from './pages/Request.tsx'
import { Requests } from './pages/Requests.tsx'
import { RunPage } from './pages/Run.tsx'
import { SetupPage } from './pages/Setup.tsx'
import { Setups } from './pages/Setups.tsx'
import { Setup, SignIn } from './pages/SignIn.tsx'
import { ErrorBox, Skeleton } from './ui/basics.tsx'
import { Frame } from './ui/Frame.tsx'

/** Signed out, any address shows sign-in, and is there again afterwards. */
function Signed() {
  const session = useSession()
  if (session.data?.person) return <Frame person={session.data.person} demo={session.data.demo} view={session.data.call_view ?? null} />
  if (session.data) return <SignIn setup={session.data.setup} demo={session.data.demo} />
  return (
    <main className="signin">
      <div className="card">
        {session.error ? <ErrorBox error={session.error} onRetry={() => void session.refetch()} /> : <Skeleton rows={3} />}
      </div>
    </main>
  )
}

export function App() {
  return (
    <Routes>
      <Route path="/setup" element={<Setup />} />
      <Route element={<Signed />}>
        <Route path="/" element={<Home />} />
        <Route path="/clients" element={<Clients />} />
        <Route path="/clients/:client" element={<ClientPage />} />
        <Route path="/nodes" element={<Nodes />} />
        <Route path="/nodes/:node" element={<NodePage />}>
          <Route index element={<Overview />} />
          <Route path="runs" element={<Runs />} />
          <Route path="charts" element={<Charts />} />
          <Route path="agents" element={<Agents />} />
          <Route path="limits" element={<Limits />} />
          <Route path="record" element={<NodeRecord />} />
        </Route>
        <Route path="/nodes/:node/runs/:run" element={<RunPage />} />
        <Route path="/requests" element={<Requests />} />
        <Route path="/requests/:request" element={<RequestPage />} />
        <Route path="/setups" element={<Setups />} />
        <Route path="/setups/:setup" element={<SetupPage />} />
        <Route path="/record" element={<RecordPage />} />
        <Route path="*" element={<><h1>No such page</h1><p><Link to="/">Go to the home page</Link></p></>} />
      </Route>
    </Routes>
  )
}
