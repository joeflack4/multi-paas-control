/** The settings of the demo nodes online, from the environment: nothing on disk lasts there. */
import { createPrivateKey } from 'node:crypto'
import { z } from 'zod'
import { NODE_IDS } from './data.ts'
import type { StandinOptions } from './server.ts'

const json = <T extends z.ZodType>(shape: T) => z.string().transform((text, ctx) => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    // Not the error's words: they quote the text, which may be a secret
    ctx.addIssue({ code: 'custom', message: 'is not JSON' })
    return z.NEVER
  }
}).pipe(shape)

const Keys = z.record(z.string(), z.record(z.string(), z.string().regex(/^[\w-]{43}$/)))
const EventKeys = z.record(z.string(), z.object({ kid: z.string().regex(/^[\w.-]{1,64}$/), pem: z.string() }))

const Env = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  STANDIN_KEYS: json(Keys),
  STANDIN_EVENTS: z.enum(['0', '1']).default('1'),
  STANDIN_EVENT_KEYS: z.string().optional(),
  CONTROL_URL: z.string().optional(),
  STANDIN_TEST_HELPERS: z.enum(['0', '1']).default('0'),
})

/** Names and messages only in the errors: a value may be a secret. */
export function onlineOptions(env: Record<string, string | undefined>): StandinOptions {
  const wrong = (words: string) => new Error(`Settings are wrong. ${words}`)
  const { data, error } = Env.safeParse(env)
  if (!data) throw wrong(error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('. '))
  // The helpers need no pass, so they are never on where strangers reach the nodes
  if (data.STANDIN_TEST_HELPERS === '1') throw wrong('STANDIN_TEST_HELPERS: must not be 1 here')
  const options: StandinOptions = { port: data.PORT, host: '0.0.0.0', keys: data.STANDIN_KEYS, testHelpers: false }
  if (data.STANDIN_EVENTS === '0') return options

  const url = data.CONTROL_URL ?? ''
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') throw wrong('CONTROL_URL: must be an https address')
  const keys = json(EventKeys).safeParse(data.STANDIN_EVENT_KEYS ?? '')
  if (!keys.success) throw wrong('STANDIN_EVENT_KEYS: is not set, or is not the file that demo-event-keys made')
  const eventKeys = new Map(NODE_IDS.map((id) => {
    const found = keys.data[id]
    if (!found) throw wrong(`STANDIN_EVENT_KEYS: has no key for ${id}`)
    try {
      return [id, { kid: found.kid, key: createPrivateKey(found.pem) }] as const
    } catch { throw wrong(`STANDIN_EVENT_KEYS: the key for ${id} can't be read`) }
  }))
  return { ...options, events: { url }, eventKeys }
}
