/** From start to finish: pages, server, database and made-up nodes. Nothing is mocked but the passkey device. */
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/app.ts'
import { makeLink } from '../src/server/auth.ts'
import { readConfig } from '../src/server/config.ts'
import { connect, type Db } from '../src/server/db.ts'
import { createDatabase, migrate } from '../src/server/migrate.ts'
import { openIntake } from '../src/server/intake.ts'
import { seed, seedIntake } from '../src/server/seed.ts'
import { openDatabase } from '../src/server/start.ts'
import { startStandin } from '../src/standin/server.ts'
import { madeUpCustomer, newSiteKey, sitePublicKey, siteSender } from '../src/standin/site.ts'
import { expect, test, virtualPasskeys } from './helpers.ts'

let server: Server, owner: Db, db: Db, intakeDb: Db, standin: Awaited<ReturnType<typeof startStandin>>
const siteKey = newSiteKey()
const name = `test_${randomBytes(6).toString('hex')}`

test.beforeAll(async ({ baseURL }) => {
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.pathname = `/${name}`
  await createDatabase(url.href)
  await migrate(url.href)
  owner = connect(url.href)
  url.username = 'control_app'
  const config = readConfig({ CONTROL_DEV: '1', CONTROL_ORIGIN: baseURL, CONTROL_DATABASE_URL: url.href, CONTROL_KEY_ENCRYPTION_KEY: randomBytes(32).toString('hex') })
  let keys = {}
  standin = await startStandin({ port: 0, keys: () => keys, wakeMs: 200 })
  keys = await seed(owner, config.encryptionKey, standin.url)
  await seedIntake(owner, standin.eventKeys, sitePublicKey(siteKey))
  db = await openDatabase(config)
  url.username = 'control_intake'
  intakeDb = await openIntake(url.href)
  server = createApp({ config, db, intake: { db: intakeDb }, webDir: fileURLToPath(new URL('../dist/e2e-real', import.meta.url)) }).listen(4340, 'localhost')
  await new Promise((done) => server.once('listening', done))
})
test.afterAll(async () => {
  server?.closeAllConnections()
  await new Promise((done) => (server ? server.close(done) : done(null)))
  await standin?.close()
  await db?.end()
  await intakeDb?.end()
  await owner?.end()
  const admin = connect(process.env.TEST_DATABASE_URL!)
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  await admin.end()
})

test('first owner, nodes, a broken one, a run, stop a run, and it is in the record', async ({ page }) => {
  await virtualPasskeys(page)
  const answer = await page.goto('/')
  expect(answer!.headers()['content-security-policy']).toContain("default-src 'none'")
  await expect(page.getByText('Nobody has an account yet')).toBeVisible()

  await page.goto(`/setup#token=${await makeLink(owner)}`)
  await page.getByLabel('Your name').fill('Sam Rivers')
  await page.getByRole('button', { name: 'Make a passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await page.getByRole('link', { name: 'Nodes', exact: true }).click()
  await expect(page.getByText('Harbor Books')).toBeVisible()

  // On a call, sharing the screen: nothing of another client, and what is done is in the call's history
  await page.goto('/clients/harbor-books')
  await page.getByRole('button', { name: 'Start a call' }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Start the call' }).click()
  await expect(page.getByRole('region', { name: 'Call view' })).toContainText('Harbor Books')
  for (const path of ['/', '/clients', '/nodes', '/record', '/clients/pine-dental', '/nodes/pine-dental-main']) {
    await page.goto(path)
    await expect(page.getByRole('region', { name: 'Call view' })).toBeVisible()
    await expect(page.locator('.skeleton')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(/Pine Dental|Lakeside/)
  }
  await page.goto('/nodes/harbor-books-main')
  await expect(page.getByRole('region', { name: 'Call', exact: true })).toContainText('Harbor Books')
  await page.getByRole('button', { name: 'End the call' }).click()
  await page.getByRole('dialog').getByLabel('Outcome, in one line').fill('All is well')
  await page.getByRole('dialog').getByRole('button', { name: 'End the call' }).click()
  await page.getByRole('button', { name: 'Leave the call view' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Leave the call view' }).click()
  await expect(page.getByRole('region', { name: 'Call view' })).toHaveCount(0)
  await page.goto('/clients/harbor-books')
  await expect(page.getByRole('list', { name: 'Calls' })).toContainText('All is well')

  await page.goto('/nodes/pine-dental-main')
  await expect(page.getByRole('heading', { name: /Pine Dental/ })).toBeVisible()
  await expect(page.locator('main')).toContainText(/not healthy|Unhealthy/i)
  // Asking it made its alerts: they're on its page and on Home, and one is marked as seen, which is on record
  const alerts = page.getByRole('list', { name: 'Open alerts' })
  await expect(alerts).toContainText('Part of the node is down')
  await expect(alerts).toContainText('Many runs fail')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAccessibleDescription(/open alert/)
  await page.getByRole('button', { name: 'Mark as seen: Many runs fail, Pine Dental, main' }).click()
  await expect(alerts).toContainText('Seen by Sam Rivers')
  await page.goto('/record')
  await expect(page.locator('tbody tr').first()).toContainText('Pine Dental: marked an alert as seen: Many runs fail')
  await page.goto('/nodes/pine-dental-main')
  await page.locator('a[href*="/nodes/pine-dental-main/runs/"]').first().click()
  await expect(page).toHaveURL(/runs\/[0-9a-f]{32}$/)
  await expect(page.locator('main')).toContainText(/characters/)

  const { runs } = await page.evaluate(async () => (await fetch('/api/nodes/harbor-books-main/runs?status=running')).json()) as { runs: { id: string }[] }
  await page.goto(`/nodes/harbor-books-main/runs/${runs[0]!.id}`)
  // Five changes a moment ago, so this one needs the passkey
  await owner.query(`INSERT INTO actions (id, person_id, node_id, request, shown, risky, loosens, state, expires_at, confirmed_at)
    SELECT 'made-up-' || i, p.id, 'harbor-books-main', '{"type": "tool.set"}', '{}', false, false, 'done', now(), now() FROM people p, generate_series(1, 5) i`)
  await page.getByRole('button', { name: 'Stop this run' }).click()
  const dialog = page.getByRole('dialog', { name: 'Stop this run' })
  await expect(dialog).toContainText('You made 5 changes in the last 10 minutes, so each further one needs your passkey.')
  await dialog.getByRole('textbox').fill('The customer asked for it on a call')
  await dialog.getByRole('button', { name: 'Stop this run' }).click()
  await expect(page.getByRole('dialog')).toContainText('Done.')
  await page.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('link', { name: 'Record', exact: true }).click()
  await expect(page.locator('tbody tr').first()).toContainText('The customer asked for it on a call')
  await expect(page.locator('tbody tr').first()).toContainText(runs[0]!.id)
  const check = await page.evaluate(async () => (await fetch('/api/record/check')).json())
  expect(check).toMatchObject({ ok: true })

  // On another call: pause one agent, and resume it. Both are in the node's changes, the record and the call's history
  await owner.query(`UPDATE actions SET confirmed_at = confirmed_at - interval '1 hour'`)
  await page.goto('/clients/harbor-books')
  await page.getByRole('button', { name: 'Start a call' }).click()
  await page.getByRole('button', { name: 'Start the call' }).click()
  await page.goto('/nodes/harbor-books-main')
  await expect(page.getByRole('region', { name: 'Call', exact: true })).toContainText('Harbor Books')

  // Pause one agent, as the node's changes and the record tell it, and resume it. A resume asks for the passkey
  await page.getByRole('link', { name: 'Agents and tools' }).click()
  const asked = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Pause support' }).click()
  await expect(asked).toContainText('New runs end at once, without an answer')
  await expect(asked).not.toContainText('passkey')
  await asked.getByRole('textbox').fill('Wrong answers about deliveries')
  await asked.getByRole('button', { name: 'Pause support' }).click()
  await expect(asked).toContainText('Done.')
  await asked.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('region', { name: 'Agent support' })).toContainText('Paused by “Sam Rivers”, from Control')
  await page.getByRole('link', { name: 'Overview' }).click()
  await expect(page.getByRole('region', { name: 'What changed?' })).toContainText('Paused support')
  await page.getByRole('link', { name: 'Agents and tools' }).click()
  await page.getByRole('button', { name: 'Resume support' }).click()
  await expect(asked).toContainText('needs your passkey')
  await asked.getByRole('textbox').fill('The delivery address list is right again')
  await asked.getByRole('button', { name: 'Resume support' }).click()
  await expect(asked).toContainText('Done.')
  await asked.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('region', { name: 'Agent support' })).toContainText('Working')
  // What the client sees in their own dashboard: cost on, and the node says so in its changes
  await page.getByRole('link', { name: 'Overview' }).click()
  const sees = page.getByRole('region', { name: 'What the client sees' })
  await sees.getByRole('switch', { name: 'Cost in total and by day' }).click()
  await sees.getByRole('button', { name: 'Change', exact: true }).click()
  await asked.getByRole('textbox').fill('They asked to see their cost')
  await asked.getByRole('button', { name: 'Change what the client sees' }).click()
  await expect(asked).toContainText('Done.')
  await asked.getByRole('button', { name: 'Close' }).click()
  await expect(sees).toContainText('Last changed by “Sam Rivers”, from Control')
  await expect(page.getByRole('region', { name: 'What changed?' })).toContainText('Changed what the client sees. Shown: cost in total and by day')

  await page.goto('/clients/harbor-books')
  const call = page.getByRole('list', { name: 'Calls' }).locator('> li').first()
  await call.getByText('Done during the call').click()
  await expect(call).toContainText('Pause support')
  await expect(call).toContainText('Reason: Wrong answers about deliveries')
  await expect(call).toContainText('Resume support')
  expect(await page.evaluate(async () => (await fetch('/api/record/check')).json())).toMatchObject({ ok: true })
})

test('a request comes in from the site, and becomes a client, a setup and a node with its key', async ({ page, baseURL }) => {
  const site = siteSender(baseURL!, siteKey)
  const customer = madeUpCustomer({ company: 'Mill Street Bakery', name: 'Robin Hale', email: 'robin@mill.example' })
  const request = customer.newNode()
  for (const answer of [await site.request(customer.newCustomer()), await site.payment(customer.payment('paid')), await site.request(request)]) expect(answer.status).toBe(201)

  await virtualPasskeys(page)
  await page.goto(`/setup#token=${await makeLink(owner, 'Sam Rivers')}`)
  await page.getByRole('button', { name: 'Make a passkey' }).click()
  await page.getByRole('link', { name: 'Requests', exact: true }).click()
  await page.getByRole('row', { name: /Wants a node/ }).getByRole('link').click()
  await expect(page.locator('main')).toContainText('STAND-IN: not real money')
  await page.getByLabel(/^Id, which you choose/).fill('mill-bakery')
  await page.getByRole('button', { name: 'Make the client' }).click()
  await page.getByLabel('State').selectOption('setting_up')
  await page.getByRole('button', { name: 'Save for the customer' }).click()
  await expect(page.locator('main')).toContainText('Saved.')
  expect((await site.state(request.request_id)).body.state).toBe('setting_up')

  await page.getByLabel('Connection, as agreed').selectOption('read')
  await page.getByRole('button', { name: 'Start a setup' }).click()
  await page.getByRole('button', { name: 'Done: Database, connection and code name are chosen' }).click()
  await page.getByLabel('Node id, which you choose').fill('mill-bakery-main')
  await page.getByLabel('Address where it will run').fill('https://mill-bakery.example')
  await page.getByRole('button', { name: 'Make the node', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Make this node' })
  await dialog.getByRole('textbox').fill('The contract is signed')
  await dialog.getByRole('button', { name: 'Make this node' }).click()
  await expect(page.getByRole('dialog')).toContainText('Done.')
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('main')).toContainText('AGENTS_CONTROL_PUBLIC_KEYS')
  await page.getByRole('link', { name: 'Record', exact: true }).click()
  await expect(page.locator('tbody tr').first()).toContainText('Made the node mill-bakery-main and its key pair')
  expect(await page.evaluate(async () => (await fetch('/api/record/check')).json())).toMatchObject({ ok: true })
})
