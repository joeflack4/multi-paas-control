// What the break-in test found: one bad part doesn't blank a page, nothing is left out silently, and words of others are quoted.
import { REQUEST } from './intake-fixtures.ts'
import { test } from '@playwright/test'
import { expect, noSidewaysScroll, serve } from './helpers.ts'

// Plain `test`: React logs a part that breaks on purpose, so these don't ask for a quiet console

test('one node that can’t be shown: every other one is there, on each page', async ({ page }) => {
  const mock = await serve(page)
  const bad = mock.world.nodes.find((n) => n.id === 'pine-dental-main')!
  bad.hint = { at: new Date().toISOString(), type: 'connection_changed', what: {} as string } // An object can't be drawn
  await page.goto('/nodes')
  await expect(page.locator('tbody')).toContainText('Pine Dental, Main can’t be shown. The rest of the page is fine.')
  await expect(page.getByRole('link', { name: 'Harbor Books' })).toBeVisible()
  await page.goto('/nodes/pine-dental-main')
  await expect(page.getByRole('alert').first()).toContainText('The state of the node can’t be shown.')
  await expect(page.getByRole('button', { name: 'Find the fault' })).toBeVisible()

  bad.hint = null
  bad.status!.counts.oldest_waiting_at = 'nonsense'
  bad.status!.counts.waiting = {} as number
  await page.goto('/')
  await expect(page.locator('main')).toContainText('This part can’t be shown.')
  await expect(page.getByRole('heading', { name: 'Nodes that need a look' })).toBeVisible()
  await expect(page.getByRole('link', { name: '“Pine Dental”' })).toBeVisible()
})

test('a state that no page knows', async ({ page }) => {
  const mock = await serve(page)
  mock.world.nodes[0]!.state = 'constructor' as 'healthy'
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'New requests from the site' })).toBeVisible()
  await page.goto('/nodes')
  await expect(page.locator('tbody tr')).toHaveCount(mock.world.nodes.length)
})

for (const width of [390, 1280]) {
  test(`more requests than one page, at ${width} px: said on Home, and all can be reached`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await serve(page, { junk: 70, skipped: 2 })
    await page.goto('/')
    await expect(page.locator('main')).toContainText('2 requests can’t be shown.')
    await noSidewaysScroll(page)
    await page.getByRole('link', { name: 'There are more: see all new requests' }).click()
    await expect(page.getByRole('combobox', { name: 'State' })).toHaveValue('received')
    await expect(page.locator('tbody tr')).toHaveCount(50)
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await expect(page.locator('tbody tr')).toHaveCount(71)
    await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
    await expect(page.locator('main')).toContainText('2 requests can’t be shown.')
    await noSidewaysScroll(page)
    await page.getByRole('combobox', { name: 'State' }).selectOption('declined')
    await expect(page.locator('main')).toContainText('2 requests can’t be shown.')
    await expect(page.locator('tbody tr')).toHaveCount(0)
  })
}

test('older payments come when asked for, and what the customer wrote is marked as theirs', async ({ page }) => {
  await serve(page, { junk: 1 })
  await page.goto(`/requests/${REQUEST}`)
  await expect(page.getByRole('heading', { name: '“Pine Dental”' })).toBeVisible()
  await expect(page.locator('main')).toContainText('The customer wrote:')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
})
