import { expect, test as base, type Page } from '@playwright/test'
import { createMock, type MockOptions } from './mock-api.ts'

// As strict as the server's, so that anything it would block fails here.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"

export async function serve(page: Page, options: MockOptions = {}) {
  const mock = createMock(options)
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) {
      const reply = mock.handle(request.method(), url, request.postDataJSON() ?? undefined)
      return route.fulfill({ status: reply.status, json: reply.body })
    }
    if (request.resourceType() !== 'document') return route.continue()
    const response = await route.fetch()
    return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': CSP } })
  })
  return mock
}

export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [async ({ page }, use) => {
    const errors: string[] = []
    // Answers such as 409 are part of some tests, and Chrome logs each of them by itself.
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()) })
    page.on('pageerror', (e) => errors.push(e.message))
    await use(errors)
    expect(errors, 'console errors').toEqual([])
  }, { auto: true }],
})

export async function noSidewaysScroll(page: Page) {
  const wide = await page.evaluate(() => {
    const extra = document.documentElement.scrollWidth - document.documentElement.clientWidth
    const past = [...document.querySelectorAll('main *, header *, dialog *')].filter((el) => {
      const box = el.getBoundingClientRect()
      return box.width > 1 && box.right > document.documentElement.clientWidth + 1 && !el.closest('nav')
    })
    return { extra, past: past.slice(0, 3).map((el) => el.outerHTML.slice(0, 120)) }
  })
  expect(wide).toEqual({ extra: 0, past: [] })
}

/** A passkey device that isn't there, run by Chrome itself. */
export async function virtualPasskeys(page: Page) {
  const client = await page.context().newCDPSession(page)
  await client.send('WebAuthn.enable')
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
}

export { expect }
