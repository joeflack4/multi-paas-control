import type { Page } from '@playwright/test'
import type { MockOptions } from './mock-api.ts'
import { expect, serve, test, virtualPasskeys } from './helpers.ts'

async function open(page: Page, options: MockOptions = {}) {
  const mock = await serve(page, options)
  const run = mock.world.runs['harbor-books-main']!.find((r) => r.status === 'running')!
  await page.goto(`/nodes/harbor-books-main/runs/${run.id}`)
  await page.getByRole('button', { name: 'Stop this run' }).click()
  const dialog = page.getByRole('dialog', { name: 'Stop this run' })
  await expect(dialog).toContainText('The run ends within a few seconds.')
  return { mock, run, dialog }
}
const reason = 'The customer asked for it on a call'
const confirms = (calls: string[]) => calls.filter((c) => c.endsWith('/confirm')).length

test('stop a run: preview, reason, confirm, and it is in the record', async ({ page }) => {
  const { mock, run, dialog } = await open(page)
  await expect(dialog.getByRole('textbox')).toBeFocused()
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Give a reason of 3 to 300 characters.')
  expect(confirms(mock.calls)).toBe(0)
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Done.')
  expect(mock.bodies['POST /actions/preview']).toEqual({ action: { type: 'run.stop', node_id: 'harbor-books-main', run_id: run.id } })
  expect(mock.bodies['POST /actions/action_1/confirm']).toEqual({ reason })
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'Stop this run' })).toHaveCount(0)
  await expect(page.locator('main')).toContainText('Stopped by a person')
  await page.getByRole('link', { name: 'Record', exact: true }).click()
  await expect(page.locator('tbody tr').first()).toContainText(reason)
})

test('escape and cancel do nothing', async ({ page }) => {
  const { mock } = await open(page)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Stop this run' })).toBeFocused()
  expect(confirms(mock.calls)).toBe(0)
})

test('escape can’t close it while it works', async ({ page }) => {
  const { dialog } = await open(page)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/api/actions/*/confirm', async (route) => { await held; await route.fallback() })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(dialog.getByRole('button', { name: 'Working…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  release()
  await expect(page.getByRole('dialog')).toContainText('Done.')
})

test('changed in between: the new preview is shown, and confirmed again', async ({ page }) => {
  const { mock, dialog } = await open(page, { confirm: 'changed_once' })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(dialog).toContainText('The node changed since you looked.')
  await expect(dialog).toContainText('The run is now waiting on another tool.')
  await expect(dialog.getByRole('textbox')).toHaveValue(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Done.')
  expect(mock.calls).toContain('POST /actions/action_2/confirm')
})

test('a risky action asks for the passkey first', async ({ page }) => {
  await virtualPasskeys(page)
  const { mock, dialog } = await open(page, { passkey: true })
  // The device needs a passkey before it can be asked for one.
  await page.evaluate(async () => {
    await navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32), rp: { name: 'x', id: 'localhost' }, user: { id: new Uint8Array([1]), name: 'sam', displayName: 'Sam' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required' } } })
  })
  await expect(dialog).toContainText('You made 5 changes in the last 10 minutes, so each further one needs your passkey.')
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Done.')
  expect(mock.bodies['POST /auth/again/options']).toEqual({ for: { action: 'action_1' } })
  const order = mock.calls.filter((c) => c.includes('/auth/again') || c.endsWith('/confirm'))
  expect(order).toEqual(['POST /auth/again/options', 'POST /auth/again/verify', 'POST /actions/action_1/confirm'])
})

test('needed only since the confirm: says why, and does nothing yet', async ({ page }) => {
  const { mock, dialog } = await open(page, { confirm: 'passkey_needed_once' })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(dialog).toContainText('You made 5 changes in the last 10 minutes, so each further one needs your passkey.')
  await expect(dialog.getByRole('alert')).toHaveText('Nothing was done yet. Press the button again to use your passkey.')
  expect(confirms(mock.calls)).toBe(1)
})

test('a cancelled passkey does nothing', async ({ page }) => {
  await page.addInitScript(() => { navigator.credentials.get = () => Promise.reject(new DOMException('no', 'NotAllowedError')) })
  const { mock, dialog } = await open(page, { passkey: true })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Nothing was done.')
  expect(confirms(mock.calls)).toBe(0)
})

test('unsure: says nobody knows', async ({ page }) => {
  const { dialog } = await open(page, { confirm: 'unsure' })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Nobody knows whether this happened. Check the node before trying again.')
  await expect(page.getByRole('dialog').getByRole('button')).toHaveText(['Close'])
})

test('no answer to the confirm is unsure too', async ({ page }) => {
  const { dialog } = await open(page)
  await page.route('**/api/actions/*/confirm', (route) => route.abort())
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Nobody knows whether this happened.')
})

test('refused by the node', async ({ page }) => {
  const { dialog } = await open(page, { confirm: 'refused' })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Refused. Nothing was done.')
  await expect(page.getByRole('dialog')).toContainText('The run had already ended.')
})

test('expired: said so, and can look again', async ({ page }) => {
  const { dialog } = await open(page, { confirm: 'expired' })
  await dialog.getByRole('textbox').fill(reason)
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('This offer expired after 5 minutes. Nothing was done.')
  await page.getByRole('button', { name: 'Look again' }).click()
  await expect(page.getByRole('dialog')).toContainText('The run ends within a few seconds.')
})
