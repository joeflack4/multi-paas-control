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

test('refusals that rose are said in words', async ({ page }) => {
  await serve(page)
  await page.goto('/nodes/northwind-repairs-main')
  await expect(page.getByRole('region', { name: 'What is unusual' })).toContainText('Refusals went from 2% to 31% since the tool change')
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
