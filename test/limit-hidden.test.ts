import { expect, test } from 'vitest'
import { limitHidden } from '../src/web/data/limit-hidden.ts'

const parts = (limit: boolean, cost_total: boolean) => [
  { id: 'limit', name: 'The limit', shown: limit, file_shown: false }, { id: 'cost_total', name: 'Cost in total', shown: cost_total, file_shown: false },
]
const NAMES = ['usd_per_run', 'usd_per_day_per_company', 'usd_per_day', 'runs_per_minute', 'model_calls_per_run']
const marked = (limit: boolean, total: boolean) => NAMES.filter((name) => limitHidden(parts(limit, total), name))

test('which limits the client can’t see', () => {
  expect(marked(true, true)).toEqual(['usd_per_run', 'usd_per_day_per_company'])
  for (const [limit, total] of [[false, true], [true, false], [false, false]] as const) {
    expect(marked(limit, total)).toEqual(['usd_per_run', 'usd_per_day_per_company', 'usd_per_day'])
  }
  expect(NAMES.filter((name) => limitHidden(undefined, name))).toEqual([])
})
