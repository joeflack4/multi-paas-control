/** If one part of a page can't be shown, only that part is missing, and says so. */
import { Component, type ReactNode } from 'react'

interface Props { children: ReactNode; what?: string; /** In a table: how many columns it has */ row?: number; /** When this changes, it's tried again */ on?: unknown }
export class Boundary extends Component<Props, { broken: boolean }> {
  override state = { broken: false }
  static getDerivedStateFromError() { return { broken: true } }
  override componentDidUpdate(before: Props) { if (this.state.broken && before.on !== this.props.on) this.setState({ broken: false }) }
  override render() {
    if (!this.state.broken) return this.props.children
    const words = `${this.props.what ?? 'This part'} can’t be shown. The rest of the page is fine.`
    if (this.props.row) return <tr><td colSpan={this.props.row} className="title">{words}</td></tr>
    return (
      <div className="notice bad" role="alert">
        <p>{words}</p>
        <button type="button" onClick={() => this.setState({ broken: false })}>Try again</button>
      </div>
    )
  }
}
