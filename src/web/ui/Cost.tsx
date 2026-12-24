import type { CSSProperties } from 'react'
import { usd } from '../data/format.ts'

/** Cost today against the day's limit, in words and as a bar. */
export function Cost({ used, limit }: { used: number; limit: number }) {
  const part = limit > 0 ? used / limit : used > 0 ? 1 : 0
  const tone = part >= 1 ? 'bad' : part >= 0.8 ? 'warn' : ''
  return (
    <span className={`cost ${tone}`}>
      <span>{usd(used)} <span className="quiet">of {usd(limit)}</span></span>
      <span className="bar" aria-hidden="true" style={{ '--part': Math.min(part, 1) } as CSSProperties}><span /></span>
      {part >= 0.8 ? <span className="flag">{part >= 1 ? 'Limit reached' : 'Near the limit'}</span> : null}
    </span>
  )
}
