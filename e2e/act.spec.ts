/** Agents and tools, limits, what can be done about a run, its text, and asking the client. */
import type { Page } from '@playwright/test'
import { SECRET } from './act-mock.ts'
import type { MockOptions } from './mock-api.ts'
import { expect, noSidewaysScroll, serve, test, virtualPasskeys } from './helpers.ts'

type Mock = Awaited<ReturnType<typeof serve>>
const NODE = 'harbor-books-main'
const reason = 'The customer asked for it on a call'
const dialog = (page: Page) => page.getByRole('dialog')
const confirms = (mock: Mock) => mock.calls.filter((c) => c.endsWith('/confirm')).length
const nodeOf = (mock: Mock) => mock.world.nodes.find((n) => n.id === NODE)!
const runOf = (mock: Mock, status: string) => mock.world.runs[NODE]!.find((r) => r.status === status)!
const agentCard = (page: Page, name: string) => page.getByRole('region', { name: `Agent ${name}` })

async function confirm(page: Page, title: string) {
  await dialog(page).getByRole('textbox').fill(reason)
  await dialog(page).getByRole('button', { name: title }).click()
}

async function start(page: Page, options: MockOptions = {}, prepare?: (mock: Mock) => void) {
  const mock = await serve(page, options)
  nodeOf(mock).status!.connection.decisions = true
  prepare?.(mock)
  return mock
}

/** Each action: where it is, how it's opened, the title of its dialog, and what is sent. */
interface Action { name: string; needs: string; title: string; path: (mock: Mock) => string; open: (page: Page) => Promise<unknown>; sent: (mock: Mock) => object; gone: RegExp; prepare?: (mock: Mock) => void }
const runPath = (status: string) => (mock: Mock) => `/nodes/${NODE}/runs/${runOf(mock, status).id}`
const press = (name: string) => (page: Page) => page.getByRole('button', { name, exact: true }).click()
const paused = (mock: Mock) => { nodeOf(mock).status!.pauses = [{ agent: 'support', since: new Date().toISOString(), by: 'Sam Rivers', via: 'control', reason: 'New stock list' }] }
const ACTIONS: Action[] = [
  { name: 'approve', gone: /^(Approve|Refuse)$/, needs: 'decide', title: 'Approve this step', path: runPath('waiting_for_approval'), open: press('Approve'), sent: (m) => ({ type: 'run.decide', run_id: runOf(m, 'waiting_for_approval').id, approval_id: 'appr_1', approve: true }) },
  { name: 'refuse', gone: /^(Approve|Refuse)$/, needs: 'decide', title: 'Refuse this step', path: runPath('waiting_for_approval'), open: press('Refuse'), sent: (m) => ({ type: 'run.decide', run_id: runOf(m, 'waiting_for_approval').id, approval_id: 'appr_1', approve: false }) },
  { name: 'retry', gone: /^Try this run again$/, needs: 'retry', title: 'Try this run again', path: runPath('failed'), open: press('Try this run again'), sent: (m) => ({ type: 'run.retry', run_id: runOf(m, 'failed').id }), prepare: (m) => { runOf(m, 'failed').retry = { ok: true, why: null } } },
  { name: 'pause one agent', gone: /^(Pause|Resume) /, needs: 'pause', title: 'Pause support', path: () => `/nodes/${NODE}/agents`, open: press('Pause support'), sent: () => ({ type: 'agent.pause', agent: 'support' }) },
  { name: 'pause all', gone: /^(Pause|Resume) /, needs: 'pause', title: 'Pause all agents', path: () => `/nodes/${NODE}/agents`, open: press('Pause all agents'), sent: () => ({ type: 'agent.pause', agent: null }) },
  { name: 'resume', gone: /^(Pause|Resume) /, needs: 'pause', title: 'Resume support', path: () => `/nodes/${NODE}/agents`, open: press('Resume support'), sent: () => ({ type: 'agent.resume', agent: 'support' }), prepare: paused },
  { name: 'tool to ask', gone: /^(Ask first|Turn off|Back to the file)/, needs: 'tools', title: 'Change the tool', path: () => `/nodes/${NODE}/agents`, open: press('Ask first: change_address of support'), sent: () => ({ type: 'tool.set', agent: 'support', tool: 'change_address', mode: 'ask' }) },
  { name: 'limit', gone: /^(Change:|Back to)/, needs: 'set_limits', title: 'Change the limit', path: () => `/nodes/${NODE}/limits`, sent: () => ({ type: 'limit.set', limit: 'runs_per_minute', value: 10 }),
    open: async (page) => { await page.getByRole('textbox', { name: 'New value: Runs in the last minute' }).fill('10'); await page.getByRole('button', { name: 'Change: Runs in the last minute' }).click() } },
  { name: 'what the client sees', gone: /^(Change)$/, needs: 'view', title: 'Change what the client sees', path: () => `/nodes/${NODE}`, sent: () => ({ type: 'view.set', parts: { cost_total: true, models: false } }),
    open: async (page) => {
      const section = page.getByRole('region', { name: 'What the client sees' })
      await section.getByRole('switch', { name: 'Cost in total and by day' }).click()
      await section.getByRole('switch', { name: 'Names of models' }).click()
      await section.getByRole('button', { name: 'Change', exact: true }).click()
    } },
]

for (const action of ACTIONS) {
  test.describe(action.name, () => {
    test('previews, takes a reason, and confirms', async ({ page }) => {
      const mock = await start(page, {}, action.prepare)
      const sent = { node_id: NODE, ...action.sent(mock) }
      await page.goto(action.path(mock))
      await action.open(page)
      await expect(dialog(page)).toContainText(`What happens: ${action.title}`)
      expect(mock.bodies['POST /actions/preview']).toEqual({ action: sent })
      expect(confirms(mock)).toBe(0)
      await confirm(page, action.title)
      await expect(dialog(page)).toContainText('Done.')
      await expect.poll(() => mock.calls).toContain(`POST /nodes/${NODE}/refresh`)
    })

    test('changed in between: shown again', async ({ page }) => {
      const mock = await start(page, { confirm: 'changed_once' }, action.prepare)
      await page.goto(action.path(mock))
      await action.open(page)
      await confirm(page, action.title)
      await expect(dialog(page)).toContainText('The node changed since you looked.')
      await confirm(page, action.title)
      await expect(dialog(page)).toContainText('Done.')
    })

    test('the passkey is needed after all: nothing is done yet', async ({ page }) => {
      const mock = await start(page, { confirm: 'passkey_needed_once' }, action.prepare)
      await page.goto(action.path(mock))
      await action.open(page)
      await confirm(page, action.title)
      await expect(dialog(page).getByRole('alert')).toHaveText('Nothing was done yet. Press the button again to use your passkey.')
    })

    test('a node that can’t do it says so and offers nothing', async ({ page }) => {
      const mock = await start(page, {}, action.prepare)
      nodeOf(mock).status!.can = nodeOf(mock).status!.can.filter((c) => c !== action.needs)
      await page.goto(action.path(mock))
      await expect(page.locator('main')).toContainText('This node’s version can’t')
      await expect(page.getByRole('button', { name: action.gone })).toHaveCount(0)
    })
  })
}

test('a client that switched approving off in between: said so, and nothing is done', async ({ page }) => {
  const mock = await start(page)
  await page.goto(runPath('waiting_for_approval')(mock))
  await page.getByRole('button', { name: 'Approve' }).waitFor()
  nodeOf(mock).status!.connection.decisions = false
  await page.getByRole('button', { name: 'Approve' }).click()
  await expect(dialog(page)).toContainText('The client doesn’t allow Control to approve or refuse for them')
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'Approve' })).toBeDisabled()
  await expect(page.getByRole('region', { name: 'Ask the client' }).filter({ hasText: 'approve or refuse' })).toBeVisible()
  expect(confirms(mock)).toBe(0)
})

test('approvals off: what to ask the client, and Check again notices the change', async ({ page }) => {
  const mock = await start(page, {}, (m) => { nodeOf(m).status!.connection.decisions = false })
  await page.goto(runPath('waiting_for_approval')(mock))
  await expect(page.locator('main')).toContainText('2 facts support it, 0 don’t.')
  await expect(page.getByRole('button', { name: 'Approve' })).toBeDisabled()
  const ask = page.getByRole('region', { name: 'Ask the client' }).filter({ hasText: 'approve or refuse' })
  await expect(ask).toContainText('Could an owner on your side switch on approving and refusing?')
  await expect(ask).toContainText('in their node’s own dashboard')
  await ask.getByRole('button', { name: 'Check again' }).click()
  await expect(ask).toContainText('Still off.')
  nodeOf(mock).status!.connection.decisions = true
  await ask.getByRole('button', { name: 'Check again' }).click()
  await expect(page.locator('main')).toContainText('The client allows approving and refusing now.')
  await expect(page.getByRole('button', { name: 'Approve' })).toBeEnabled()
})

test('a run that isn’t safe to retry says why, and offers nothing', async ({ page }) => {
  const mock = await start(page, {}, (m) => { runOf(m, 'failed').retry = { ok: false, why: 'A change may have been made' } })
  await page.goto(runPath('failed')(mock))
  await expect(page.locator('main')).toContainText('Can’t be tried again. The node says: “A change may have been made”')
  await expect(page.getByRole('button', { name: 'Try this run again' })).toHaveCount(0)
})

test('a client’s pause can only be resumed by the client', async ({ page }) => {
  await start(page, {}, (m) => { nodeOf(m).status!.pauses = [{ agent: 'support', since: new Date().toISOString(), by: 'Jo Park', via: 'client', reason: 'Stocktaking' }] })
  await page.goto(`/nodes/${NODE}/agents`)
  const support = agentCard(page, 'support')
  await expect(support).toContainText('Paused by “Jo Park”, at the client')
  await expect(support).toContainText('The node says why: “Stocktaking')
  await expect(support).toContainText('Only the client can resume what the client paused.')
  await expect(page.getByRole('button', { name: /^Resume/ })).toHaveCount(0)
  await page.goto(`/nodes/${NODE}`)
  await expect(page.getByRole('region', { name: 'What can I do now?' })).toContainText('Only the client can resume what the client paused.')
})

test('roles: a helper can’t loosen, resume or change a limit, a viewer can’t do anything', async ({ page }) => {
  const mock = await start(page, {}, paused)
  mock.world.person!.role = 'helper'
  await page.goto(`/nodes/${NODE}/agents`)
  await expect(page.getByRole('button', { name: 'Resume support' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Turn off: change_address of support' })).toBeEnabled()
  await page.goto(`/nodes/${NODE}/limits`)
  await expect(page.locator('main')).toContainText('Only the owner can do this.')
  await expect(page.getByRole('button', { name: 'Change: Cost of one run' })).toBeDisabled()
  mock.world.person!.role = 'viewer'
  await page.goto(`/nodes/${NODE}/agents`)
  await expect(page.getByRole('button', { name: 'Pause all agents' })).toBeDisabled()
})

test('limits are said in words, and a wrong value isn’t sent', async ({ page }) => {
  const mock = await start(page)
  await page.goto(`/nodes/${NODE}/limits`)
  const day = page.getByRole('region', { name: 'Cost today, all companies' })
  await expect(day).toContainText('$0.84 of $5.00')
  await expect(day).toContainText('Ceiling at the node$20.00')
  const field = page.getByRole('textbox', { name: 'New value: Runs in the last minute' })
  for (const [value, words] of [['', 'Give a number above 0.'], ['2.5', 'Give a whole number.'], ['500', 'At most 120']]) {
    await field.fill(value!)
    await page.getByRole('button', { name: 'Change: Runs in the last minute' }).click()
    await expect(page.getByRole('alert')).toContainText(words!)
  }
  expect(mock.calls).not.toContain('POST /actions/preview')
  await page.getByRole('region', { name: 'Cost of one run' }).getByRole('button', { name: 'Back to the file’s value' }).click()
  await expect(dialog(page)).toContainText('What happens')
  expect(mock.bodies['POST /actions/preview']).toEqual({ action: { type: 'limit.set', node_id: NODE, limit: 'usd_per_run', value: null } })
  await noSidewaysScroll(page)
})

// ---- Text

/** The virtual passkey device needs a passkey before it can be asked for one. */
async function passkey(page: Page) {
  await page.evaluate(async () => {
    await navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32), rp: { name: 'x', id: 'localhost' }, user: { id: new Uint8Array([1]), name: 'sam', displayName: 'Sam' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required' } } })
  })
}

/** Everything the page's query and mutation caches and storage hold, as text. Found through React's own tree. */
const kept = (page: Page) => page.evaluate(() => {
  const root = document.getElementById('root')!
  const key = Object.keys(root).find((k) => k.startsWith('__reactContainer'))!
  const todo: any[] = [(root as any)[key]]
  while (todo.length) {
    const fiber = todo.pop()
    const client = fiber.memoizedProps?.client
    if (client?.getQueryCache) {
      return JSON.stringify([
        client.getQueryCache().getAll().map((q: any) => [q.queryKey, q.state.data]),
        client.getMutationCache().getAll().map((m: any) => [m.state.variables, m.state.data]),
        { ...localStorage }, { ...sessionStorage },
      ])
    }
    todo.push(...[fiber.child, fiber.sibling].filter(Boolean))
  }
  throw new Error('No query client found')
})

test('text: a reason and the passkey, shown in place, and gone when the page is left', async ({ page }) => {
  await virtualPasskeys(page)
  const mock = await start(page, {}, (m) => { nodeOf(m).status!.connection.text = true })
  const run = runOf(mock, 'waiting_for_approval')
  await page.goto(runPath('waiting_for_approval')(mock))
  await passkey(page)
  await page.getByRole('button', { name: 'Look at the text' }).click()
  await page.getByRole('button', { name: 'Use passkey and show' }).click()
  await expect(page.getByRole('alert')).toHaveText('Give a reason of 3 to 300 characters.')
  expect(mock.calls.filter((c) => c.includes('/text') || c.includes('/again'))).toEqual([])
  await page.getByRole('textbox', { name: /Reason/ }).fill(reason)
  await page.getByRole('button', { name: 'Use passkey and show' }).click()

  const main = page.locator('main')
  for (const part of ['message', 'answer', 'model', 'arguments', 'result', 'approval', 'detail']) await expect(main).toContainText(`${SECRET} ${part}`)
  await expect(main).toContainText('client’s users’ text')
  await expect(main.locator('pre b')).toHaveCount(0) // Markup in a result stays text
  expect(mock.bodies['POST /auth/again/options']).toEqual({ for: { text: { node_id: NODE, run_id: run.id } } })
  expect(mock.bodies[`POST /nodes/${NODE}/runs/${run.id}/text`]).toEqual({ reason })
  await noSidewaysScroll(page)
  expect(await kept(page)).toContain(run.id) // The search does see the cache
  expect(await kept(page)).not.toContain(SECRET)

  await page.getByRole('link', { name: 'Runs', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Runs' })).toBeVisible()
  expect(await kept(page)).not.toContain(SECRET)
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Look at the text' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(SECRET)
})

test('text: gone on reload, and a cancelled passkey reads nothing', async ({ page }) => {
  await virtualPasskeys(page)
  const mock = await start(page, {}, (m) => { nodeOf(m).status!.connection.text = true })
  await page.goto(runPath('running')(mock))
  await passkey(page)
  await page.getByRole('button', { name: 'Look at the text' }).click()
  await page.getByRole('textbox', { name: /Reason/ }).fill(reason)
  await page.getByRole('button', { name: 'Use passkey and show' }).click()
  await expect(page.locator('main')).toContainText(`${SECRET} message`)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Look at the text' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(SECRET)

  await page.evaluate(() => { navigator.credentials.get = () => Promise.reject(new DOMException('no', 'NotAllowedError')) })
  const before = mock.calls.filter((c) => c.endsWith('/text')).length
  await page.getByRole('button', { name: 'Look at the text' }).click()
  await page.getByRole('textbox', { name: /Reason/ }).fill(reason)
  await page.getByRole('button', { name: 'Use passkey and show' }).click()
  await expect(page.getByRole('alert')).toContainText('Nothing was read.')
  expect(mock.calls.filter((c) => c.endsWith('/text')).length).toBe(before)
})

test('text: not without the right, on an old node, or when the client says no', async ({ page }) => {
  const mock = await start(page)
  const path = runPath('running')(mock)
  await page.goto(path)
  const ask = page.getByRole('region', { name: 'Ask the client' })
  await expect(ask).toContainText('Could an owner on your side switch on looking at text?')
  await expect(page.getByRole('button', { name: 'Look at the text' })).toHaveCount(0)
  nodeOf(mock).status!.connection.text = true
  await ask.getByRole('button', { name: 'Check again' }).click()
  await expect(page.locator('main')).toContainText('The client allows looking at text now.')
  await expect(page.getByRole('button', { name: 'Look at the text' })).toBeVisible()

  mock.world.person!.may_read_text = false
  await page.goto(path)
  await expect(page.locator('main')).toContainText('You haven’t been allowed to read text.')
  await expect(page.getByRole('button', { name: 'Look at the text' })).toHaveCount(0)
  mock.world.person!.may_read_text = true
  nodeOf(mock).status!.can = nodeOf(mock).status!.can.filter((c) => c !== 'text')
  await page.goto(path)
  await expect(page.locator('main')).toContainText('This node’s version can’t show text.')
  await expect(page.getByRole('button', { name: 'Look at the text' })).toHaveCount(0)
})

test('the overview says what can be done, and why not', async ({ page }) => {
  await start(page)
  await page.goto('/nodes/northwind-repairs-main')
  const can = page.getByRole('region', { name: 'What can I do now?' })
  await expect(can).toContainText('Pause an agent · The client turned changes off at the node.')
  await expect(can.getByRole('link', { name: 'Pause an agent' })).toHaveCount(0)
  await page.goto(`/nodes/${NODE}`)
  await can.getByRole('link', { name: 'Change a limit' }).click()
  await expect(page).toHaveURL(/limits$/)
})

// ---- What the client sees

test('what the client sees: switches, what the file says, and marks on what they can’t see', async ({ page }) => {
  const mock = await start(page)
  await page.goto(`/nodes/${NODE}`)
  const section = page.getByRole('region', { name: 'What the client sees' })
  const cost = section.getByRole('switch', { name: 'Cost in total and by day' })
  await expect(cost).toHaveAttribute('aria-checked', 'false')
  await expect(cost).toHaveText('Hidden')
  await expect(section).toContainText('Nobody has changed it: it is as the file says.')
  await expect(section.getByRole('button', { name: 'Change', exact: true })).toBeDisabled()
  await expect(page.getByRole('region', { name: 'State of the node' })).toContainText('hidden from the client')
  await cost.click()
  await expect(section).toContainText('not changed yet, now hidden')
  await section.getByRole('button', { name: 'Change', exact: true }).click()
  await confirm(page, 'Change what the client sees')
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(cost).toHaveAttribute('aria-checked', 'true')
  await expect(section).toContainText('Last changed by “Sam Rivers”, from Control')
  // Back to what the file says is sent as that
  await cost.click()
  await section.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(dialog(page)).toContainText('What happens')
  expect(mock.bodies['POST /actions/preview']).toEqual({ action: { type: 'view.set', node_id: NODE, parts: { cost_total: null } } })
})

test('marks on runs, a run and limits, and none for what is shown', async ({ page }) => {
  const mock = await start(page)
  await page.goto(`/nodes/${NODE}/runs`)
  await expect(page.locator('main')).toContainText('Cost of each run: hidden from the client')
  await page.goto(runPath('running')(mock))
  await expect(page.locator('main')).toContainText('Cost and tokens of each step: hidden from the client')
  await page.goto(`/nodes/${NODE}/limits`)
  await expect(page.getByRole('region', { name: 'Cost of one run' })).toContainText('hidden from the client')
  await expect(page.getByRole('region', { name: 'Runs in the last minute' })).not.toContainText('hidden from the client')
  for (const part of mock.acts.viewOf(NODE).parts) part.shown = true
  await page.goto(runPath('running')(mock))
  await expect(page.locator('main')).toContainText('Step by step')
  await expect(page.getByRole('region', { name: 'State of the node' })).toHaveCount(0)
  await expect(page.locator('.hiddenmark')).toHaveCount(0)
  // Everything shown, and a run's limit still isn't: the client's dashboard never has it
  await page.goto(`/nodes/${NODE}/limits`)
  await expect(page.getByRole('region', { name: 'Cost of one run' })).toContainText('hidden from the client')
  await expect(page.getByRole('region', { name: 'Cost today, all companies' })).not.toContainText('hidden from the client')
})

test('what the client sees on their page: asked for with a button, and only the owner changes it', async ({ page }) => {
  const mock = await start(page)
  mock.world.person!.role = 'helper'
  await page.goto('/clients/harbor-books')
  const section = page.getByRole('region', { name: 'What the client sees' })
  await expect(section.getByRole('button', { name: 'Show what they see' })).toBeVisible()
  expect(mock.calls).not.toContain(`GET /nodes/${NODE}/view`)
  await section.getByRole('button', { name: 'Show what they see' }).click()
  await expect(section.getByRole('switch', { name: 'Tokens' })).toBeDisabled()
  await expect(section).toContainText('Only the owner can do this.')
  await noSidewaysScroll(page)
})
