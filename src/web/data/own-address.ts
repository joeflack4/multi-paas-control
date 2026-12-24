/** Which addresses are about the client of the call view. Used by ui/OwnAddress.tsx. */

const part = (text: string | undefined) => { try { return decodeURIComponent(text ?? '') } catch { return '' } }

/** `null`: the client's nodes aren't known yet, and the address names one. Closed by default: what isn't known here doesn't fit. */
export function fits(path: string, search: string, hash: string, client: string, nodes: string[] | undefined): boolean | null {
  if (hash && hash !== '#main') return false
  const [, page, id, ...rest] = path.replace(/\/$/, '').split('/')
  const query = new URLSearchParams(search)
  if (page === 'nodes' && id) return nodes ? nodes.includes(part(id)) : null
  if (page === 'record' && id === undefined) {
    const node = query.get('node')
    if ((query.get('client') ?? client) !== client || [...query.keys()].some((key) => !['node', 'client', 'person', 'kind'].includes(key))) return false
    return node === null ? true : nodes ? nodes.includes(node) : null
  }
  if (search || rest.length) return false
  if (page === undefined) return true
  return page === 'clients' ? id === undefined || part(id) === client : page === 'nodes'
}
