import { expect, noSidewaysScroll, serve, test } from './helpers.ts'

test('the overview answers a call from top to bottom', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/pine-dental-main')
  const headings = page.locator('main h2')
  await expect(headings).toHaveText(['Does the client’s app reach it?', 'What changed?', 'Failures, last 24 hours', 'What is unusual', 'Which run does the client mean?', 'Waiting for a person', 'Limits and cost', 'What can I do now?', 'What the client sees', 'What to tell them'])
  await expect(page.getByRole('region', { name: 'What changed?' })).toContainText('1.8.2 → 1.9.0')
  await expect(page.getByRole('table', { name: 'Failures by reason' })).toContainText('Model unreachable')
  await page.getByRole('table', { name: 'Failures by reason' }).getByRole('link', { name: 'Model unreachable' }).click()
  await expect(page).toHaveURL(/runs\?status=failed&reason_code=model_unreachable&time=24h/)
  await expect(page.getByRole('table', { name: 'Runs' }).locator('tbody tr')).toHaveCount(9)
})

test('refusals that rose are said in words, against the week before and since the change', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serve(page)
  await page.goto('/nodes/pine-dental-main')
  const part = page.getByRole('region', { name: 'What is unusual' })
  const week = part.getByRole('table', { name: 'Week against week' }).getByRole('row', { name: /Refusals/ })
  await expect(week).toContainText('Much higher')
  await expect(week).toContainText('14 more')
  const since = part.getByRole('table', { name: 'Since the last change' }).getByRole('row', { name: /Refusals/ })
  await expect(since).toContainText('31')
  await expect(since).toContainText('Much higher')
  await expect(part).toContainText('A tool change')
  await expect(part).toContainText('The node says: “Made cancel_booking of front-desk ask a person”')
  const rows = part.getByRole('table', { name: 'Week against week' })
  await expect(rows.getByRole('row', { name: /Handed over/ })).toContainText('About the same')
  await expect(rows.getByRole('row', { name: /check disagreed/ })).toContainText('Much higher')
  await noSidewaysScroll(page)
})

test('no change, too few runs, an old change, and what a node doesn’t give', async ({ page }) => {
  const mock = await serve(page)
  const week = { runs: { now: 0, before: 3 }, done: { now: 0, before: 3 }, rows: [{ metric: 'cost' as const, now: null, before: 0.002, word: 'too_few' as const }] }
  let answers: unknown = { ok: true, value: { week, change: { state: 'unknown', why: 'unsupported' } } }
  await page.route('**/api/nodes/harbor-books-main/overview', (route) => {
    const reply = mock.handle('GET', new URL(route.request().url()), undefined)
    return route.fulfill({ json: { ...(reply.body as object), answers } })
  })
  const part = page.getByRole('region', { name: 'What is unusual' })
  await page.goto('/nodes/harbor-books-main')
  await expect(part.getByRole('row', { name: /Cost/ })).toContainText('Too few runs to say')
  await expect(part).toContainText('This node’s version doesn’t list its changes')
  answers = { ok: true, value: { week, change: { state: 'too_old', at: new Date(Date.now() - 20 * 86_400_000).toISOString(), kind: 'limit', what: 'Set a limit' } } }
  await page.reload()
  await expect(part).toContainText('It was more than 7 days ago.')
  answers = { ok: true, value: { week, change: { state: 'none' } } }
  await page.reload()
  await expect(part).toContainText('No change to the version, a tool or a limit is known.')
  const cost = { metric: 'cost', now: 0.002, before: null, word: 'left_out' }
  const uncounted = { metric: 'handovers', now: null, before: null, word: 'not_counted' }
  answers = { ok: true, value: { week: { ...week, rows: [cost, uncounted], left_out: 'before' }, change: { state: 'compared', at: new Date().toISOString(), kind: 'tool', what: 'Set a tool', span: { ...week, rows: [], left_out: 'both' } } } }
  await page.reload()
  await expect(part.getByText('The node left out its oldest runs, so this time can’t be compared.')).toHaveCount(2)
  await expect(part.getByRole('table')).toHaveCount(1)
  await expect(part.getByRole('row', { name: /Cost/ })).toContainText('$0.0020')
  await expect(part.getByRole('row', { name: /Handed over/ })).toContainText('The node doesn’t count this')
  await expect(part.getByRole('columnheader')).toHaveText(['What', 'Now'])
  answers = { ok: false, why: 'unsupported' }
  await page.reload()
  await expect(part).toContainText('This node’s version can’t tell.')
})

test('find the fault: findings with a next step, and nothing found', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/pine-dental-main')
  await page.getByRole('button', { name: 'Find the fault' }).click()
  const findings = page.getByRole('list', { name: 'Findings, worst first' })
  await expect(findings.locator('li').first()).toContainText('Serious')
  await expect(findings).toContainText('Next: Check the model provider’s status page')
  await findings.getByRole('link', { name: 'Show the runs' }).click()
  await expect(page).toHaveURL(/reason_code=model_unreachable/)
  await page.goto('/nodes/harbor-books-main')
  await page.getByRole('button', { name: 'Find the fault' }).click()
  await expect(page.getByText('Nothing wrong found.')).toBeVisible()
})

test('the summary can be edited and copied', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await serve(page)
  await page.goto('/nodes/pine-dental-main')
  await page.getByRole('button', { name: 'Make a summary' }).click()
  const field = page.getByRole('textbox', { name: /Summary for Pine Dental/ })
  await expect(field).toHaveValue(/What happened/)
  await field.fill('We are on it.')
  await page.getByRole('button', { name: 'Copy' }).click()
  await expect(page.getByText('Copied.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('We are on it.')
  await noSidewaysScroll(page)
})

test('a viewer isn’t offered a summary', async ({ page }) => {
  const mock = await serve(page)
  mock.world.person!.role = 'viewer'
  await page.goto('/nodes/pine-dental-main')
  await expect(page.getByText('A helper or the owner can make the summary.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Make a summary' })).toHaveCount(0)
})

test('paste a run id or a request id and land on the run', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const mock = await serve(page)
  const run = mock.world.runs['harbor-books-main']![5]!
  const paste = async (field: string, value: string) => {
    await page.goto('/nodes/harbor-books-main/runs')
    await page.evaluate((v) => navigator.clipboard.writeText(v), value)
    await page.getByLabel(field, { exact: true }).focus()
    await page.keyboard.press('ControlOrMeta+V')
  }
  await paste('Agent', run.id)
  await expect(page).toHaveURL(new RegExp(`runs/${run.id}$`))
  await paste('Request id or run id', run.request_id)
  await expect(page).toHaveURL(new RegExp(`runs/${run.id}$`))
  // Going back shows the filter, and doesn't jump again
  await page.goBack()
  await expect(page.getByRole('table', { name: 'Runs' }).locator('tbody tr')).toHaveCount(1)
})

test('find by user and time', async ({ page }) => {
  const mock = await serve(page)
  await page.goto('/nodes/harbor-books-main/runs')
  await page.getByLabel('User').fill('user_nobody')
  await page.getByRole('button', { name: 'Filter' }).click()
  await expect(page.getByText('No run matches.')).toBeVisible()
  await page.getByLabel('User').fill('user_204')
  await page.getByLabel(/^From/).fill('2000-01-01T00:00')
  await page.getByLabel(/^Until/).fill('2000-01-02T00:00')
  await expect(page.getByText('No run matches.')).toBeVisible()
  expect(mock.calls.filter((c) => c.endsWith('/runs')).length).toBeGreaterThan(1)
})

test('the client’s time beside ours, when its time zone is known', async ({ page }) => {
  const mock = await serve(page)
  mock.world.nodes.find((n) => n.id === 'harbor-books-main')!.time_zone = 'Asia/Tokyo'
  await page.goto('/nodes/harbor-books-main/runs')
  await expect(page.getByRole('table', { name: 'Runs' }).locator('tbody tr').first()).toContainText(/client: .*GMT\+9/)
  await expect(page.getByLabel('From (client’s clock, Asia/Tokyo)')).toBeVisible()
})

test('charts: ranges, numbers by keyboard and as a table', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/harbor-books-main/charts')
  await expect(page.locator('figure.chart figcaption')).toHaveText(['Runs by outcome', 'Failed runs', 'Cost', 'Time taken'])
  const first = page.locator('figure.chart').first()
  await first.getByRole('img').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(first.getByRole('status')).toContainText('Failed: 4')
  await first.getByText('Show as a table').click()
  await expect(first.locator('tbody tr')).toHaveCount(24)
  await page.getByText('30 days').click()
  await expect(first.locator('tbody tr')).toHaveCount(30)
  await noSidewaysScroll(page)
})

test('a node without numbers says so', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/old-mill-main/charts')
  await expect(page.getByText('This node’s version can’t give numbers over time.')).toBeVisible()
})
