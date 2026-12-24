import { quote } from '../src/shared/quote.ts'
import { expect, noSidewaysScroll, serve, test } from './helpers.ts'

test('the list: worst first, filter, check now, and no refresh by itself', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/nodes')
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(7)
  await expect(rows.locator('td.title a')).toHaveText(['Pine Dental', 'Old Mill', 'Northwind Repairs', 'Tidy Homes', 'Lakeside Legal', 'Harbor Books', 'Demo Shop'])
  await expect(rows.first()).toContainText('9 of 14')
  await expect(rows.first()).toContainText('12 min ago')
  expect(mock.calls.filter((c) => c.includes('refresh') || c.includes('/runs'))).toEqual([])

  await rows.first().getByRole('button', { name: '12 min ago' }).click()
  await expect(rows.first().locator('time')).toContainText(String(new Date().getFullYear()))
  await rows.first().locator('button.time').click()

  await page.getByRole('button', { name: 'Check now: Pine Dental, Main' }).click()
  await expect(rows.first()).toContainText('just now')
  expect(mock.calls.filter((c) => c.includes('refresh'))).toEqual(['POST /nodes/pine-dental-main/refresh'])

  await page.getByLabel('Filter nodes').fill('switched off')
  await expect(rows).toHaveCount(1)
  await page.getByLabel('Filter nodes').fill('nothing like this')
  await expect(page.getByText('No node matches the filter.')).toBeVisible()
})

test('an error is plain, and can be tried again', async ({ page }) => {
  await serve(page)
  let down = true
  await page.route('**/api/nodes', (route) => (down ? route.fulfill({ status: 500, json: { error: 'The database is not answering.', code: 'error' } }) : route.fallback()))
  await page.goto('/nodes')
  await expect(page.getByRole('alert')).toContainText('The database is not answering.')
  down = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(7)
})

test('a healthy node: refreshed once when old, shows the old answer meanwhile', async ({ page }) => {
  const mock = await serve(page)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/api/nodes/*/refresh', async (route) => { await held; await route.fallback() })
  await page.goto('/nodes/harbor-books-main')
  await expect(page.getByText('Asking the node… it may be waking up')).toBeVisible()
  await expect(page.getByText('Answered 3 min ago')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Services' })).toContainText('assistant')
  await expect(page.getByRole('table', { name: 'Waiting for a person' })).toContainText('refund_order')
  await expect(page.getByRole('table', { name: 'Failures by reason' })).toContainText('A tool failed')
  release()
  await expect(page.getByText('Answered just now')).toBeVisible()
  await page.getByRole('link', { name: 'Runs', exact: true }).click()
  await page.getByRole('link', { name: 'Overview' }).click()
  expect(mock.calls.filter((c) => c.includes('refresh'))).toHaveLength(1)
})

test('a fresh answer is not refreshed', async ({ page }) => {
  const mock = await serve(page)
  const node = mock.world.nodes.find((n) => n.id === 'harbor-books-main')!
  node.seen_at = node.tried_at = new Date().toISOString()
  await page.goto('/nodes/harbor-books-main')
  await expect(page.getByRole('table', { name: 'Waiting for a person' })).toBeVisible()
  expect(mock.calls.filter((c) => c.includes('refresh'))).toEqual([])
})

test('an unhealthy node', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/pine-dental-main')
  await expect(page.getByText('The model provider does not answer')).toBeVisible()
  await expect(page.getByRole('table', { name: 'Failures by reason' }).locator('tbody tr')).toHaveCount(1)
})

test('switched off by the client: said so, with since when, and no actions', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/nodes/lakeside-legal-main')
  await expect(page.getByText(/Switched off by the client since .*\d{4}/)).toBeVisible()
  await expect(page.getByText('Only the client can switch it on.')).toBeVisible()
  await expect(page.getByRole('button', { name: /stop|pause/i })).toHaveCount(0)
  await expect(page.getByText('No runs can be read while the node is switched off.')).toBeVisible()
  expect(mock.calls.filter((c) => c.includes('/runs'))).toEqual([])
  await page.goto(`/nodes/lakeside-legal-main/runs/${'0'.repeat(32)}`)
  await expect(page.getByText('Only the client can switch it on.')).toBeVisible()
  await expect(page.getByRole('button', { name: /stop/i })).toHaveCount(0)
})

test('changes off: the action is there, disabled, with why', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/nodes/northwind-repairs-main')
  await expect(page.getByText('Changes are off.')).toBeVisible()
  await expect(page.getByText('Near the limit')).toBeVisible()
  const run = mock.world.runs['northwind-repairs-main']![0]!
  await page.goto(`/nodes/northwind-repairs-main/runs/${run.id}`)
  await expect(page.getByRole('button', { name: 'Stop this run' })).toBeDisabled()
  await expect(page.locator('#why-not')).toHaveText('The client turned changes off at the node.')
})

test('unreachable and an old version have their own words', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/old-mill-main')
  await expect(page.getByText('Unreachable.', { exact: true })).toBeVisible()
  await expect(page.getByText('What you see below is the last answer')).toBeVisible()
  await expect(page.getByText(/version 1\.4\.0, which doesn’t support: charts, limits/)).toBeVisible()
  await expect(page.getByText('Runs can’t be read while the node doesn’t answer.')).toBeVisible()
  await page.getByRole('link', { name: 'Runs', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('The node didn’t answer')
})

test('a node that was never asked', async ({ page }) => {
  const mock = await serve(page)
  Object.assign(mock.world.nodes.find((n) => n.id === 'demo-shop-test')!, { state: 'unknown', status: null, seen_at: null, tried_at: null })
  await page.route('**/api/nodes/*/refresh', (route) => route.fulfill({ status: 500, json: { error: 'Control could not ask.', code: 'error' } }))
  await page.goto('/nodes/demo-shop-test')
  await expect(page.getByText('Never answered')).toBeVisible()
  await expect(page.getByText('Check failed.')).toBeVisible()
})

test('runs: filters in the address, and more', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/nodes/harbor-books-main/runs')
  const rows = page.getByRole('table', { name: 'Runs' }).locator('tbody tr')
  await expect(rows).toHaveCount(25)
  await page.getByRole('button', { name: 'More' }).click()
  await expect(rows).toHaveCount(44)
  await page.getByLabel('Status').focus()
  await page.getByLabel('Status').selectOption('failed')
  await expect(rows).toHaveCount(1)
  await expect(page).toHaveURL(/status=failed/)
  await expect(page.getByLabel('Status')).toBeFocused()
  await page.getByLabel('Company', { exact: true }).fill('org_999')
  await page.getByRole('button', { name: 'Filter' }).click()
  await expect(page.getByText('No run matches.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Company', { exact: true })).toHaveValue('org_999')
  await page.getByLabel('Company', { exact: true }).fill('')
  await page.getByLabel('Time').selectOption('1h')
  await expect(page.getByText('No run matches.')).toBeVisible()
  expect(mock.calls.filter((c) => c === 'GET /nodes/harbor-books-main/runs').length).toBeLessThan(9)
})

test('one run, step by step, without its text', async ({ page }) => {
  const mock = await serve(page)
  const run = mock.world.runs['harbor-books-main']!.find((r) => r.status === 'failed')!
  await page.goto(`/nodes/harbor-books-main/runs/${run.id}`)
  await expect(page.getByText('Message, 212 characters')).toBeVisible()
  const steps = page.locator('ol.steps li')
  await expect(steps).toHaveCount(5)
  await expect(steps.nth(3)).toContainText('Approved by “Alex Moreno”')
  await expect(steps.nth(4)).toContainText('Refused by rule')
  await expect(steps.nth(4)).toContainText('The rule, as the node says: “Refunds only up to the order total')
  await expect(page.getByRole('button', { name: /stop|text/i })).toHaveCount(0)
})

test('the record: filters, check, and a node’s own lines', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/record')
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(6)
  await expect(rows.first()).toContainText('Unsure')
  await page.getByRole('button', { name: 'Check that nothing was changed' }).click()
  await expect(page.getByText('Nothing was changed.')).toBeVisible()
  await page.getByLabel('Node').selectOption('pine-dental-main')
  await expect(rows).toHaveCount(2)
  await page.getByLabel('Node').selectOption('')
  await page.getByLabel('Kind').fill('auth.login')
  await page.getByRole('button', { name: 'Filter' }).click()
  await expect(rows).toHaveCount(1)

  mock.world.record = Array.from({ length: 60 }, (_, i) => ({ ...mock.world.record[0]!, n: 60 - i }))
  await page.goto('/record')
  await expect(rows).toHaveCount(50)
  await page.getByRole('button', { name: 'More' }).click()
  await expect(rows).toHaveCount(60)

  await page.goto('/nodes/northwind-repairs-main/record')
  await expect(page.getByText('Nothing was changed')).toHaveCount(0)
})

test('a run that was asked to stop can’t be asked again', async ({ page }) => {
  const mock = await serve(page)
  const run = mock.world.runs['harbor-books-main']!.find((r) => r.status === 'running')!
  run.stopping = true
  await page.goto(`/nodes/harbor-books-main/runs/${run.id}`)
  await expect(page.getByText('Stopping', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop this run' })).toBeDisabled()
})

test('a pause says who made it', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/tidy-homes-main')
  await expect(page.getByText('All agents are paused by “Jo Park” at the client')).toBeVisible()
})

test('a viewer can only look', async ({ page }) => {
  const mock = await serve(page)
  mock.world.person!.role = 'viewer'
  const run = mock.world.runs['harbor-books-main']![0]!
  await page.goto(`/nodes/harbor-books-main/runs/${run.id}`)
  await expect(page.getByRole('button', { name: 'Stop this run' })).toBeDisabled()
  await expect(page.locator('#why-not')).toHaveText('Your role can only look.')
})

test('words of a node with line breaks and markup are shown as plain text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const mock = await serve(page)
  const words = 'Closed <b>today</b>\n<img src=x onerror="document.title=1">\r\n\tBack on Monday'
  const node = mock.world.nodes.find((n) => n.id === 'tidy-homes-main')!
  node.status!.pauses[0]!.reason = words
  node.status!.services[0]!.detail = words
  await page.goto('/nodes/tidy-homes-main')
  const plain = 'Closed <b>today</b> <img src=x onerror="document.title=1"> Back on Monday'
  await expect(page.getByText(`The node says why: ${quote(plain)}`)).toBeVisible()
  await expect(page.locator('.services')).toContainText(`The node says: ${quote(plain)}`)
  await expect(page.locator('main img, main b')).toHaveCount(0)
  await noSidewaysScroll(page)
})
