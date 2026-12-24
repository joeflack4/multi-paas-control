import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test.each(['control', 'site', 'event'])('%s passes: the file has right and wrong cases, each with its own name', (name) => {
  const { cases } = JSON.parse(readFileSync(`contract/${name}-passes.json`, 'utf8')) as { cases: { name: string; accept: boolean }[] }
  expect(cases.filter((c) => c.accept).length).toBeGreaterThan(1)
  expect(cases.filter((c) => !c.accept).length).toBeGreaterThan(20)
  expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length)
})
