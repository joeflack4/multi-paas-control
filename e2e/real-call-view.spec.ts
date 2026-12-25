/**
 * The call view in the real app: it goes to every page it can find a link to, and opens what it can, and no other client is anywhere:
 * not on the page, in its choices, links, fields, title, address, storage or history, nor in anything the page asks or gets.
 */
import type { Page } from '@playwright/test'
import { makeLink } from '../src/server/auth.ts'
import { addLine } from '../src/server/record.ts'
import { madeUpCustomer, siteSender } from '../src/standin/site.ts'
import { expect, test, virtualPasskeys } from './helpers.ts'
import { stack } from './real-stack.ts'

test.use({ baseURL: 'http://localhost:4341' }) // Beside real.spec.ts, which runs at the same time
const it = stack()
const OWN = 'harbor-books'
const settled = async (page: Page) => {
  await page.waitForLoadState('networkidle')
  await expect(page.locator('.skeleton')).toHaveCount(0)
}

test('nothing of another client is anywhere in the call view', async ({ page, context, baseURL }) => {
  test.setTimeout(300_000)
  const { owner, siteKey } = it
  // Pine Dental has one of everything, and the client on the call has things that name Pine Dental
  const site = siteSender(baseURL!, siteKey)
  const customer = madeUpCustomer({ company: 'Pine Dental Group', name: 'Lena Park', email: 'lena@only-pine.example' })
  const request = customer.newNode()
  expect((await site.request(request)).status).toBe(201)
  await owner.query(`INSERT INTO site_customers (customer_id, client_id) VALUES ($1, 'pine-dental')`, [customer.customer_id])
  // Alerts of both: a payment that failed, and a limit with an amount that nobody else has. One of each closed
  const own = madeUpCustomer({ company: 'Harbor Books', name: 'Maya Ortiz', email: 'maya@harbor.example' })
  expect((await site.request(own.newCustomer())).status).toBe(201)
  await owner.query('INSERT INTO site_customers (customer_id, client_id) VALUES ($1, $2)', [own.customer_id, OWN])
  for (const [client, who, used] of [[OWN, own, 1000.17], ['pine-dental', customer, 1100.17]] as const) {
    expect((await site.payment(who.payment('failed'))).status).toBe(201)
    await owner.query(`INSERT INTO node_events (node_id, id, type, data, at) VALUES ($1, md5($1), 'limit_reached', $2, now())`, [`${client}-main`, { limit: 'usd_per_day_per_company', used, value: 900 }])
    await owner.query(`INSERT INTO alerts (client_id, node_id, kind, level, sure, facts, since, known_at, closed_at, closed_why, seen_at, seen_by)
      VALUES ($1, $1 || '-main', 'approval', 'warning', 'answered', '{"waiting": 3}', now() - interval '3 hours', now() - interval '3 hours', now() - interval '2 hours', 'not_waiting', now(), $2)`, [client, client === OWN ? 'Joe' : 'Seer only-pine'])
  }
  const joe = { id: null, name: 'Joe' }
  await addLine(owner, { person: joe, kind: 'x.y', what: 'A line only-pine', client_id: 'pine-dental', outcome: 'ok' })
  await addLine(owner, { person: joe, kind: 'x.y', what: 'As for Pine Dental', client_id: OWN, outcome: 'ok' })
  await owner.query(`INSERT INTO notes (id, client_id, body, person) VALUES ('n1', 'pine-dental', 'Note only-pine', 'Joe'), ('n2', $1, 'Knows somebody at Pine Dental', 'Joe')`, [OWN])
  const { rows } = await owner.query<{ word: string }>(
    `SELECT unnest(ARRAY[id, name]) AS word FROM clients WHERE id <> $1 UNION SELECT id FROM nodes WHERE client_id <> $1 UNION SELECT unnest(ARRAY[name, email]) FROM contacts WHERE client_id <> $1`, [OWN])
  const marks = ['only-pine', '$1100.17', request.request_id, customer.customer_id, ...rows.map((r) => r.word.toLowerCase())]
  const found = (text: string) => marks.filter((mark) => text.toLowerCase().includes(mark))

  await virtualPasskeys(page)
  await page.goto(`/setup#token=${await makeLink(owner)}`)
  await page.getByLabel('Your name').fill('Sam Rivers')
  await page.getByRole('button', { name: 'Make a passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()

  /** Everything of the page that somebody could see, or that the browser keeps of it. */
  const look = async (where: string, on = page) => {
    const all = await on.evaluate(() => ({
      page: document.documentElement.outerHTML, title: document.title, address: location.href, state: JSON.stringify(history.state),
      storage: JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
      fields: [...document.querySelectorAll('input, textarea, select')].map((f) => (f as HTMLInputElement).value).join('\n'),
      suggests: [...document.querySelectorAll<HTMLInputElement>('input:not([type=radio], [type=checkbox]), textarea')].filter((f) => (f.autocomplete || f.form?.autocomplete) !== 'off').map((f) => f.outerHTML).join('\n'),
    }))
    const { suggests, ...held } = all
    for (const [what, text] of Object.entries(held)) expect(found(text), `${where}: ${what}`).toEqual([])
    expect(suggests, `${where}: the browser may offer here what was typed for another client`).toBe('')
  }

  // Before the call: others' pages, by link and by address, with a filter typed and one thing open. A second tab too
  await page.getByRole('link', { name: 'Clients', exact: true }).click()
  await page.getByRole('list', { name: 'Clients' }).getByRole('link', { name: 'Pine Dental' }).click()
  await expect(page.getByRole('main')).toContainText('Note only-pine')
  await page.getByRole('link', { name: 'Nodes', exact: true }).click()
  await page.getByRole('searchbox').fill('Pine Dental')
  await page.getByRole('main').getByRole('link', { name: 'Pine Dental' }).click()
  await page.locator('a[href*="/nodes/pine-dental-main/runs/"]').first().click()
  await expect(page).toHaveURL(/runs\/[0-9a-f]{32}$/)
  // Alerts have no page of their own: they're on Home, and on the page of a client and of a node
  const alerts = page.getByRole('region', { name: 'Alerts' })
  const count = async () => Number(/^(\d+) open alert/.exec(await page.locator('#alert-count').textContent() ?? '')?.[1])
  await page.goto('/')
  await settled(page)
  await expect(alerts).toContainText('$1100.17')
  const openOfAll = await count()
  const before = ['/clients/pine-dental', '/nodes/pine-dental-main', '/nodes?q=pine-dental', '/nodes/pine-dental-main/runs?status=failed', new URL(page.url()).pathname, '/record?client=pine-dental&node=pine-dental-main', '/requests', `/requests/${request.request_id}`, '/setups', '/pine-dental']
  for (const address of before) { await page.goto(address); await settled(page) }
  const second = await context.newPage()
  await second.goto('/clients')
  await expect(second.getByRole('main')).toContainText('Pine Dental')

  await page.goto(`/clients/${OWN}`)
  await expect(page.getByRole('main')).toContainText('Knows somebody at Pine Dental')
  const cdp = await context.newCDPSession(page)
  const visits = async () => cdp.send('Page.getNavigationHistory')
  const entered = (await visits()).currentIndex
  await page.getByRole('switch', { name: 'Call view: off' }).click()
  await expect(page.getByRole('region', { name: 'Call view' })).toBeVisible()
  await settled(page)
  await look('just after it was turned on')
  for (const address of ['/', `/clients/${OWN}`, `/nodes/${OWN}-main`]) {
    await page.goto(address)
    await settled(page)
    await expect(alerts, address).toContainText('$1000.17')
    await alerts.getByText(/^Closed by themselves/).click()
    await expect(alerts.getByRole('list', { name: 'Closed alerts' }).getByRole('listitem'), address).toHaveCount(1)
    await look(`alerts at ${address}`)
  }
  await page.goto('/')
  await settled(page)
  // The number in the menu is of this client only
  const openOfOwn = await alerts.getByRole('list', { name: 'Open alerts' }).locator('> li').count()
  expect(await count()).toBe(openOfOwn)
  expect(openOfOwn).toBeGreaterThan(1)
  expect(openOfOwn).toBeLessThan(openOfAll)
  await page.goto(`/clients/${OWN}`)
  await settled(page)
  await expect(second.getByRole('region', { name: 'Call view' })).toBeVisible()
  await settled(second)
  await look('the other tab', second)
  await second.close()

  // From now on, also what the pages ask and get
  const heard: string[] = []
  const answers: Promise<void>[] = []
  let typed = '' // An address that this test itself goes to
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (response.request().isNavigationRequest() || !path.startsWith('/api/')) return
    if (found(response.url()).length) heard.push(`asked ${response.url()} at ${typed}`)
    answers.push(response.text().then((text) => { if (found(text).length) heard.push(`got ${found(text)} from ${path} at ${typed}`) }, () => {}))
  })

  // The addresses from before, typed again: the page puts its own in their place
  for (const address of before) {
    typed = address
    await page.goto(address)
    await expect(page).toHaveURL('/')
    await settled(page)
    await look(`typed again: ${address}`)
  }
  const { entries } = await visits()
  expect(entries.slice(entered).flatMap((entry) => found(`${entry.url} ${entry.title}`))).toEqual([])
  expect(entries.flatMap((entry) => found(entry.title))).toEqual([]) // Titles, also of the older ones
  // The browser itself keeps the addresses from before: no page can take them out. Going back to one leaves nothing on screen
  const old = entries.slice(1, entered).map((entry) => entry.url)
  expect(old.filter((url) => found(url).length).length).toBeGreaterThan(5)
  await page.goto('/')
  // Not to the first one, the setup page, which is signed out and holds nothing
  for (let n = (await visits()).currentIndex; n > 1; n--) {
    await page.goBack()
    await expect(page.getByRole('region', { name: 'Call view' })).toBeVisible()
    await settled(page)
    await look(`back to entry ${n - 1}`)
  }

  // Everywhere. The browser's list of visits is short, so each new address is taken down as it comes
  const visited: string[] = []
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) visited.push(frame.url()) })
  const queue = ['/', '/clients', '/nodes', '/record']
  const seen = new Set(queue)
  const kinds = new Map<string, number>()
  // The same page with another filter has the same choices, and what every page has, such as "Start a call", is pressed on two of them
  const chosen = new Set<string>()
  const pressed = new Map<string, number>()
  let opened = 0
  for (let address = queue.shift(); address; address = queue.shift()) {
    const open = async () => { typed = address!; await page.goto(address!); await settled(page) }
    await open()
    await look(address)
    for (const href of await page.locator('a[href^="/"]').evaluateAll((links) => links.map((a) => a.getAttribute('href')!))) {
      // Of pages that differ only in a run or a filter, two of each
      const kind = href.replace(/[0-9a-f]{32}/, 'run').replace(/=[^&]*/g, '=')
      if (seen.has(href) || (kinds.get(kind) ?? 0) >= 2) continue
      seen.add(href)
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
      queue.push(href)
    }
    for (const summary of await page.locator('summary').all()) await summary.click()
    await look(`${address}, all unfolded`)
    // One letter that is in nearly every name, in each field that filters
    for (const field of await page.locator('main input[type=search], form.filters input:not([type=datetime-local], [type=radio])').all()) if (await field.isVisible() && await field.isEnabled()) await field.fill('e')
    await look(`${address}, typed`)
    const kind = address.replace(/\?.*/, '').replace(/[0-9a-f]{32}/, 'run')
    const selects = chosen.has(kind) ? 0 : await page.locator('main select').count()
    chosen.add(kind)
    for (let n = 0; n < selects; n++) {
      await open()
      const values = await page.locator('main select').nth(n).locator('option').evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))
      for (const value of values) {
        await page.locator('main select').nth(n).selectOption(value)
        await settled(page)
        await look(`${address}, choice ${n}: ${value}`)
      }
    }
    // Every button once, on a fresh page. What opens is looked at and closed again, and nothing in it is confirmed
    await open()
    const names = await page.locator('main button:visible:enabled').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent!.trim()))
    for (const name of new Set(names)) {
      if ((pressed.get(name) ?? 0) >= 2) continue
      const button = page.locator('main').getByRole('button', { name, exact: true }).or(page.locator('main').getByRole('switch', { name, exact: true })).first()
      if (!await button.isVisible() || !await button.isEnabled()) continue
      await button.click()
      pressed.set(name, (pressed.get(name) ?? 0) + 1)
      opened++
      await settled(page)
      await look(`${address}, after “${name}”`)
      if (await page.getByRole('dialog').count()) {
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
      }
      if (new URL(page.url()).pathname !== new URL(address, baseURL).pathname) await open()
    }
  }
  expect(opened).toBeGreaterThan(30)
  expect(pressed.size).toBeGreaterThan(20)
  for (const some of [`/clients/${OWN}`, `/nodes/${OWN}-main`, `/nodes/${OWN}-main/runs`, `/nodes/${OWN}-main/charts`, `/nodes/${OWN}-main/agents`, `/nodes/${OWN}-main/limits`, `/nodes/${OWN}-main/record`]) expect([...seen]).toContain(some)
  expect([...seen].some((href) => /\/runs\/[0-9a-f]{32}$/.test(href))).toBe(true)
  await Promise.all(answers)
  expect(heard).toEqual([])
  expect(visited.length).toBeGreaterThan(20)
  expect(visited.flatMap(found)).toEqual([])

  await page.goto('/')
  await page.getByRole('button', { name: 'Leave the call view' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Leave the call view' }).click()
  await expect(page.getByRole('region', { name: 'Call view' })).toHaveCount(0)
  await expect(page.getByRole('main')).toContainText('Pine Dental')
})
