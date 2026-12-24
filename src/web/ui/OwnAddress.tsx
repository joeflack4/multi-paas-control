/**
 * In the call view, an address that isn't about the client is replaced at once, so that no other client's id stays in the address bar,
 * in a link or in a filter. Such an address comes from going back, a bookmark or the browser's own suggestions. The server refuses it anyway.
 */
import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import type { CallView } from '../../shared/api.ts'
import { useNodes } from '../data/nodes.ts'
import { fits } from '../data/own-address.ts'
import { ErrorBox, Notice, Skeleton } from './basics.tsx'

export function OwnAddress({ view, children }: { view: CallView; children: ReactNode }) {
  const { pathname, search, hash, state } = useLocation()
  const nodes = useNodes()
  const fit = fits(pathname, search, hash, view.client_id, nodes.data?.map((n) => n.id))
  if (fit === false) return <Navigate to="/" replace state={{ away: true }} />
  if (fit === null) return nodes.error ? <ErrorBox error={nodes.error} onRetry={() => void nodes.refetch()} /> : <Skeleton rows={6} />
  return (
    <>
      {(state as { away?: boolean } | null)?.away ? <Notice tone="warn">That address isn’t shown in the call view. This is the home page.</Notice> : null}
      {children}
    </>
  )
}
