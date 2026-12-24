import type { NodeLine } from '../../shared/api.ts'
import { Time } from './Time.tsx'

/** What the node said by itself after its last answer. It stands beside the state, and isn't the state. */
export function Hint({ node }: { node: NodeLine }) {
  return node.hint ? <span className="sub">It said since then: {node.hint.what}, <Time at={node.hint.at} /></span> : null
}
