import type { ReactNode } from 'react'
import { plainWords } from '../data/api.ts'

export function ErrorBox({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div className="notice bad" role="alert">
      <p>{title ? <strong>{title} </strong> : null}{plainWords(error)}</p>
      {onRetry ? <button type="button" onClick={onRetry}>Try again</button> : null}
    </div>
  )
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode }) {
  return <div className={`notice ${tone}`} role="status">{children}</div>
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <span key={i} />)}
    </div>
  )
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function More({ has, busy, onMore }: { has: boolean; busy: boolean; onMore: () => void }) {
  return has ? <button type="button" className="more" disabled={busy} onClick={onMore}>{busy ? 'Loading…' : 'More'}</button> : null
}
