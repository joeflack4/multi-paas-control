/** Made-up details for the made-up clients. Only fills what is empty, so what somebody changed stays. */
import type { Client } from './db.ts'

type Contact = [name: string, role: string, phone: string, reach: string]
interface Made {
  plan: string; state: string; time_zone: string
  contacts: Contact[]
  note?: string
  problem?: { title: string; state: 'open' | 'waiting'; daysAgo: number }
}
const MADE: Record<string, Made> = {
  'harbor-books': {
    plan: 'Standard', state: 'active', time_zone: 'America/New_York',
    contacts: [['Maya Ortiz', 'Owner', '555-0101', 'Email first, calls after 10'], ['Ben Carter', 'Shop manager', '555-0102', 'Text message']],
    note: 'Refunds above $50 go to Maya. Their busy time is Saturday morning.',
  },
  'pine-dental': {
    plan: 'Standard', state: 'active', time_zone: 'America/New_York',
    contacts: [['Dr. Lena Park', 'Practice owner', '555-0111', 'Phone, at lunch'], ['Sam Reed', 'Front desk lead', '555-0112', 'Email']],
    problem: { title: 'Bookings by the assistant fail now and then', state: 'open', daysAgo: 2 },
  },
  'lakeside-legal': {
    plan: 'Plus', state: 'active', time_zone: 'America/Chicago',
    contacts: [['Priya Nair', 'Office manager', '555-0121', 'Email only']],
    note: 'Wants a written summary after each call.',
  },
  'northwind-repairs': {
    plan: 'Plus', state: 'active', time_zone: 'Europe/Dublin',
    contacts: [['Tom Byrne', 'Operations', '555-0131', 'Phone before 9, their time']],
    problem: { title: 'Customers say the assistant refuses too much', state: 'waiting', daysAgo: 4 },
  },
  'tidy-homes': {
    plan: 'Standard', state: 'paused', time_zone: 'America/Los_Angeles',
    contacts: [['Jo Park', 'Owner', '555-0141', 'Text message']],
    note: 'Paused their assistant over the holidays.',
  },
  'old-mill': {
    plan: 'Standard', state: 'active', time_zone: 'America/New_York',
    contacts: [['Ruth Miller', 'Owner', '555-0151', 'Phone']],
    note: 'Runs the node on a server of their own.',
  },
  'demo-shop': {
    plan: 'Trial', state: 'trial', time_zone: 'America/New_York',
    contacts: [['Alex Demo', 'Tester', '555-0161', 'Email']],
  },
}

export async function seedClients(owner: Client) {
  for (const [client, made] of Object.entries(MADE)) {
    // No time zone yet: nothing was filled in before
    const { rowCount } = await owner.query(
      `UPDATE clients SET plan = $2, state = $3, time_zone = $4, app_url = $5, dashboard_url = $6 WHERE id = $1 AND time_zone IS NULL`,
      [client, made.plan, made.state, made.time_zone, `https://app.${client}.example.com`, `https://node.${client}.example.com/dashboard`])
    if (!rowCount) continue
    for (const [i, [name, role, phone, reach]] of made.contacts.entries()) {
      await owner.query('INSERT INTO contacts (id, client_id, name, role, email, phone, reach) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING',
        [`seed-${client}-${i}`, client, name, role, `${name.toLowerCase().replace(/^dr\. /, '').replace(/ /g, '.')}@${client}.example.com`, phone, reach])
    }
    if (made.note) await owner.query(`INSERT INTO notes (id, client_id, body, person) VALUES ($1, $2, $3, 'Made-up data') ON CONFLICT DO NOTHING`, [`seed-${client}`, client, made.note])
    if (made.problem) {
      await owner.query(
        `INSERT INTO problems (id, client_id, node_id, title, state, since) VALUES ($1, $2, $3, $4, $5, now() - make_interval(days => $6)) ON CONFLICT DO NOTHING`,
        [`seed-${client}`, client, `${client}-main`, made.problem.title, made.problem.state, made.problem.daysAgo])
    }
  }
}
