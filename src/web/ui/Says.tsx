import { quote } from '../../shared/quote.ts'

const WHO = { node: 'The node says', customer: 'The customer wrote' }
/** Words that a node or a customer wrote. Always as a quotation, and with whose it is, so that nobody takes them for Control's own. */
export function Says({ who = 'node', words, children }: { who?: keyof typeof WHO; /** Instead of "The node says" */ words?: string; children: string }) {
  return <span className="says">{words ?? WHO[who]}: <span className="said">{quote(children)}</span></span>
}
