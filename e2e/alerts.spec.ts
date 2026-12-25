import { expect, noSidewaysScroll, serve, test } from './helpers.ts'

test('home shows the alerts above the rest, with their number in the menu, and one can be marked as seen', async ({ page }) => {
  const mock = await serve(page, { alerts: true })
  await page.goto('/')
  const open = page.getByRole('list', { name: 'Open alerts' })
  await expect(open.locator('> li')).toHaveCount(6)
  await expect(page.locator('main h2').first()).toHaveText('Alerts')
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toContainText('6')
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAccessibleDescription('6 open alerts')
  const first = open.locator('> li').first()
  await expect(first).toContainText('Pine Dental, Main: 1 service is not healthy')
  await expect(first).toContainText('Since')
  await expect(first).toContainText('Last word')
  await expect(open).toContainText('can’t be checked')
  await expect(open).toContainText('came back 2 times')
  await expect(page.getByRole('region', { name: 'Alerts' })).toContainText('Control asks no node by itself')
  await page.getByText('Closed by themselves in the last 7 days (1)').click()
  await expect(page.getByRole('list', { name: 'Closed alerts' })).toContainText('Few runs fail now')

  await page.getByRole('button', { name: 'Mark as seen: Part of the node is down, Pine Dental, Main' }).click()
  await expect(first).toContainText('Seen by Sam Rivers')
  await expect(open.locator('> li')).toHaveCount(6) // Seen hides nothing
  expect(mock.calls).toContain('POST /clients/pine-dental/alerts/1/seen')

  await open.getByRole('link', { name: 'Look at the failed runs' }).click()
  await expect(page).toHaveURL(/\/nodes\/pine-dental-main\/runs\?status=failed/)
})

test('a client’s and a node’s page show their own', async ({ page }) => {
  await serve(page, { alerts: true })
  const open = page.getByRole('list', { name: 'Open alerts' })
  await page.goto('/clients/pine-dental')
  await expect(open.locator('> li')).toHaveCount(2)
  await page.goto('/clients/tidy-homes')
  await expect(open).toContainText('A payment failed')
  await page.goto('/nodes/harbor-books-main')
  await expect(open.locator('> li')).toHaveCount(1)
  await expect(open).toContainText('An approval waits long')
  await page.goto('/nodes/demo-shop-test')
  await expect(page.getByRole('heading', { name: /Demo Shop/ })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Alerts' })).toHaveCount(0) // Nothing to show there
})

test('in the call view only that client’s are there, also in the number', async ({ page }) => {
  await serve(page, { alerts: true })
  await page.goto('/clients/harbor-books')
  await page.getByRole('button', { name: 'Start a call' }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Start the call' }).click()
  await expect(page.getByRole('region', { name: 'Call view' })).toBeVisible()
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('list', { name: 'Open alerts' }).locator('> li')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAccessibleDescription('1 open alert')
  await expect(page.locator('body')).not.toContainText(/Pine Dental|Old Mill|Northwind|Tidy Homes/)
})

test('home says when there is none', async ({ page }) => {
  await serve(page)
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Alerts' })).toContainText('No open alert.')
  await expect(page.locator('.count')).toHaveCount(0)
})

test('a viewer sees them and can’t mark them', async ({ page }) => {
  const mock = await serve(page, { alerts: true })
  mock.world.person!.role = 'viewer'
  await page.goto('/')
  await expect(page.getByRole('list', { name: 'Open alerts' }).locator('> li')).toHaveCount(6)
  await expect(page.getByRole('button', { name: /Mark as seen/ })).toHaveCount(0)
})

for (const width of [390, 1280]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${width}px ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 844 }, colorScheme })
      for (const path of ['/', '/clients/pine-dental', '/nodes/pine-dental-main']) {
        test(`alerts on ${path} fit`, async ({ page }) => {
          await serve(page, { alerts: true })
          await page.goto(path)
          await expect(page.getByRole('list', { name: 'Open alerts' })).toBeVisible()
          await expect(page.locator('.skeleton')).toHaveCount(0)
          if (path === '/') await page.getByText(/Closed by themselves/).click()
          await noSidewaysScroll(page)
        })
      }
    })
  }
}
