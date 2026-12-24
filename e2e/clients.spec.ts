import type { Page } from '@playwright/test'
import { expect, serve, test } from './helpers.ts'

const dialog = (page: Page) => page.getByRole('dialog')
const banner = (page: Page) => page.getByRole('region', { name: 'Call view' })
const bar = (page: Page) => page.getByRole('region', { name: 'Call', exact: true })
const OTHERS = /Pine Dental|Lakeside|Northwind|Tidy Homes|Old Mill|Demo Shop|Lena Park/

test('home: what needs a look, after sign-in', async ({ page }) => {
  await serve(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  const main = page.getByRole('main')
  await expect(main).toContainText('Harbor Books, Main: 2 waiting')
  await expect(main).toContainText('9 of 14 runs failed')
  await expect(main).toContainText('Bookings by the assistant fail now and then')
  await expect(main).toContainText('No calls.')
  await expect(main.getByRole('link', { name: /Demo Shop/ })).toHaveCount(0) // Healthy
})

test('one client: add a note and a contact, end the client', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/clients')
  await page.getByRole('link', { name: 'Harbor Books' }).click()
  await expect(page.getByRole('main')).toContainText('Maya Ortiz')
  await expect(page.getByRole('main')).toContainText('Approving runs for them')

  await page.getByRole('button', { name: 'Add a note' }).click()
  await dialog(page).getByRole('button', { name: 'Save the note' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('Fill in: note')
  await dialog(page).getByLabel('Note').fill('Call back on Friday')
  await dialog(page).getByRole('button', { name: 'Save the note' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('main')).toContainText('Call back on Friday')

  await page.getByRole('button', { name: 'End this client' }).click()
  await dialog(page).getByRole('button', { name: 'End this client' }).click()
  await expect(page.locator('.head')).toContainText('Ended')
  expect(mock.bodies['POST /clients/harbor-books']).toMatchObject({ state: 'ended', dashboard_url: null })
})

test('a refusal is said in the form, which stays', async ({ page }) => {
  await serve(page)
  await page.route('**/api/clients/harbor-books/notes', (route) => route.fulfill({ status: 422, json: { error: 'Something is missing or wrong.', code: 'invalid', fields: ['body'] } }))
  await page.goto('/clients/harbor-books')
  await page.getByRole('button', { name: 'Add a note' }).click()
  await dialog(page).getByLabel('Note').fill('x')
  await dialog(page).getByRole('button', { name: 'Save the note' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('Check: note')
})

test('a viewer can look, and sees no buttons to write', async ({ page }) => {
  const mock = await serve(page)
  mock.world.person!.role = 'viewer'
  await page.goto('/clients/harbor-books')
  await expect(page.getByRole('main')).toContainText('Maya Ortiz')
  await expect(page.getByRole('button', { name: /^(Add|Edit|End|Change|Remove|Start)/ })).toHaveCount(0)
  await expect(page.getByRole('switch')).toBeVisible()
})

test('a call: the bar, notes, ending it with what is left', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/nodes/harbor-books-main')
  await page.getByRole('button', { name: 'Start a call' }).click()
  await dialog(page).getByRole('button', { name: 'Start the call' }).click()
  await expect(bar(page)).toContainText('Harbor Books')
  await expect(banner(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Start a call' })).toHaveCount(0)

  // The bar stays on other pages
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await bar(page).getByRole('textbox').fill('They want refunds to be faster')
  await page.getByRole('heading', { name: 'Home' }).click()
  await expect(bar(page)).toContainText('Saved')
  expect(mock.bodies['POST /calls/current/notes']).toMatchObject({ notes: 'They want refunds to be faster' })

  await bar(page).getByRole('button', { name: 'End the call' }).click()
  await dialog(page).getByRole('button', { name: 'End the call' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('Fill in: outcome')
  await dialog(page).getByLabel('Outcome, in one line').fill('Explained the approval step')
  await dialog(page).getByLabel('What’s left to do').fill('Send the written summary')
  await dialog(page).getByLabel('Make what’s left an open problem').check()
  await dialog(page).getByRole('button', { name: 'End the call' }).click()
  await expect(bar(page)).toHaveCount(0)

  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Clients' }).click()
  await page.getByRole('list', { name: 'Clients' }).getByRole('link', { name: 'Harbor Books' }).click()
  const calls = page.getByRole('list', { name: 'Calls' })
  await expect(calls).toContainText('Explained the approval step')
  await expect(calls).toContainText('Left to do: Send the written summary')
  await calls.getByText('Done during the call (1)').click()
  await expect(calls).toContainText('Stop this run')
})

test('the call view: one client only, clear that it is on, and leaving asks first', async ({ page }) => {
  await serve(page)
  await page.goto('/clients/harbor-books')
  await page.getByRole('switch', { name: 'Call view: off' }).click()
  await expect(banner(page)).toContainText('Only Harbor Books is shown')
  await expect(page.getByRole('switch', { name: 'Call view: on' })).toBeVisible()
  await expect(page).toHaveTitle('Call view · MultiPaaS Control')

  for (const name of ['Home', 'Clients', 'Nodes', 'Record']) {
    await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name }).click()
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(page.locator('.skeleton')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(OTHERS)
  }
  // Also in what is only in a list of choices, and in the title
  expect(await page.content()).not.toMatch(OTHERS)
  await page.goto('/clients/pine-dental')
  await expect(page.getByRole('main')).toContainText('That address isn’t shown in the call view')
  await expect(page).toHaveURL('/')
  await expect(page.locator('body')).not.toContainText(OTHERS)

  await banner(page).getByRole('button', { name: 'Leave the call view' }).click()
  await dialog(page).getByRole('button', { name: 'Stay in the call view' }).click()
  await expect(banner(page)).toBeVisible()
  await banner(page).getByRole('button', { name: 'Leave the call view' }).click()
  await dialog(page).getByRole('button', { name: 'Leave the call view' }).click()
  await expect(banner(page)).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Clients' }).click()
  await expect(page.getByRole('main')).toContainText('Pine Dental')
})

test('other tabs of the browser start over when the view is turned on', async ({ page, context }) => {
  const mock = await serve(page)
  const other = await context.newPage()
  await other.route('**/api/**', (route) => {
    const request = route.request()
    const reply = mock.handle(request.method(), new URL(request.url()), request.postDataJSON() ?? undefined)
    return route.fulfill({ status: reply.status, json: reply.body })
  })
  await other.goto('/clients')
  await expect(other.getByRole('main')).toContainText('Pine Dental')
  await page.goto('/clients/harbor-books')
  await page.getByRole('switch', { name: 'Call view: off' }).click()
  await expect(banner(other)).toBeVisible()
  await expect(other.locator('body')).not.toContainText(OTHERS)
})

test('a page that the browser kept whole is hidden, and loaded anew when somebody goes back to it', async ({ page }) => {
  await serve(page)
  await page.goto('/clients')
  await expect(page.getByRole('main')).toContainText('Pine Dental')
  // Playwright's browser never keeps one, so the events are made here
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await expect(page.locator('body')).toBeHidden()
  const loaded = page.waitForEvent('load')
  await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })) })
  await loaded
  await expect(page.getByRole('main')).toContainText('Pine Dental')
})
