import { expect, serve, test, virtualPasskeys } from './helpers.ts'

test('first passkey from the setup link, sign out, sign in again', async ({ page }) => {
  const mock = await serve(page)
  Object.assign(mock.world, { person: null, setup: true })
  await virtualPasskeys(page)

  await page.goto('/')
  await expect(page.getByText('Nobody has an account yet')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toHaveCount(0)

  await page.goto('/setup?token=one-time')
  await page.getByLabel('Your name').fill('Sam Rivers')
  await page.getByRole('button', { name: 'Make a passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Nodes' })).toBeVisible()
  await expect(page).toHaveURL(/\/nodes$/)
  expect(mock.bodies['POST /auth/register/options']).toEqual({ token: 'one-time', name: 'Sam Rivers' })
  await expect(page.getByText('Made-up data')).toBeVisible()
  await expect(page.getByText('Sam Rivers')).toBeVisible()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Nodes' })).toBeVisible()
})

test('a passkey that fails is said in words', async ({ page }) => {
  const mock = await serve(page)
  mock.world.person = null
  await page.addInitScript(() => { navigator.credentials.get = () => Promise.reject(new DOMException('no', 'NotAllowedError')) })
  await page.goto('/nodes')
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(page.getByRole('alert')).toContainText('cancelled or took too long')
})

test('a browser without passkeys is told', async ({ page }) => {
  const mock = await serve(page)
  mock.world.person = null
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'PublicKeyCredential'); Object.defineProperty(window, 'PublicKeyCredential', { value: undefined }) })
  await page.goto('/nodes')
  await expect(page.getByText('This browser has no passkeys')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeDisabled()
})
