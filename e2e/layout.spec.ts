import { GONE_REQUEST, OLD_REQUEST, REQUEST, SETUP } from './intake-fixtures.ts'
import { expect, noSidewaysScroll, serve, test } from './helpers.ts'

const run = (node: string) => async (mock: Awaited<ReturnType<typeof serve>>) => `/nodes/${node}/runs/${mock.world.runs[node]!.find((r) => r.status === 'waiting_for_approval')!.id}`
const PAGES: [string, string | ReturnType<typeof run>][] = [
  ['nodes', '/nodes'], ['healthy node', '/nodes/harbor-books-main'], ['unhealthy node', '/nodes/pine-dental-main'], ['switched off', '/nodes/lakeside-legal-main'],
  ['changes off', '/nodes/northwind-repairs-main'], ['paused', '/nodes/tidy-homes-main'], ['unreachable', '/nodes/old-mill-main'],
  ['runs', '/nodes/harbor-books-main/runs'], ['run', run('harbor-books-main')], ['node record', '/nodes/pine-dental-main/record'],
  ['record', '/record'], ['charts', '/nodes/harbor-books-main/charts?range=7d'], ['home', '/'], ['clients', '/clients'], ['client', '/clients/harbor-books'], ['requests', '/requests'], ['request', `/requests/${REQUEST}`], ['request of a client', `/requests/${OLD_REQUEST}`], ['a deleted request', `/requests/${GONE_REQUEST}`], ['setups', '/setups'], ['a setup of a node', `/setups/${SETUP}`], ['sign in', 'signin'], ['setup', '/setup#token=x'], ['not found', '/nowhere'],
  ['agents', '/nodes/harbor-books-main/agents'], ['limits', '/nodes/harbor-books-main/limits'],
]

for (const width of [390, 1280]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${width}px ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 844 }, colorScheme })
      for (const [name, where] of PAGES) {
        test(name, async ({ page }) => {
          const mock = await serve(page)
          if (where === 'signin') mock.world.person = null
          await page.goto(typeof where === 'function' ? await where(mock) : where === 'signin' ? '/' : where)
          await expect(page.locator('h1')).toBeVisible()
          await expect(page.locator('.skeleton')).toHaveCount(0)
          await noSidewaysScroll(page)
          const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
          expect(dark).toBe(colorScheme === 'dark' ? 'rgb(16, 18, 22)' : 'rgb(246, 247, 249)')
        })
      }
      test('a call and the call view', async ({ page }) => {
        await serve(page)
        await page.goto('/clients/harbor-books')
        await page.getByRole('button', { name: 'Start a call' }).click()
        await page.getByRole('checkbox').check()
        await noSidewaysScroll(page)
        await page.getByRole('button', { name: 'Start the call' }).click()
        await expect(page.getByRole('region', { name: 'Call view' })).toBeVisible()
        await noSidewaysScroll(page)
        await page.getByRole('button', { name: 'End the call' }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await noSidewaysScroll(page)
      })
      test('action dialog', async ({ page }) => {
        const mock = await serve(page)
        await page.goto(await run('harbor-books-main')(mock))
        await page.getByRole('button', { name: 'Stop this run' }).click()
        await expect(page.getByRole('textbox')).toBeVisible()
        await noSidewaysScroll(page)
      })
    })
  }
}

test('the colour switch wins over the system, and is kept', async ({ page }) => {
  await serve(page)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/nodes')
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.getByText('Dark', { exact: true }).click()
  expect(await bg()).toBe('rgb(16, 18, 22)')
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
  expect(await bg()).toBe('rgb(16, 18, 22)')
  await page.getByText('Auto', { exact: true }).click()
  expect(await bg()).toBe('rgb(246, 247, 249)')
})
