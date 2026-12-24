/** `npm run demo:site-request`: hands a made-up customer, a payment and a node request to the Control that `npm run dev` runs on this computer. */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { madeUpCustomer, siteKey, siteSender } from '../src/standin/site.ts'

const url = process.env.CONTROL_URL ?? 'http://127.0.0.1:4301'
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Made-up requests are only for a Control on this computer')
const site = siteSender(url, siteKey(join(fileURLToPath(new URL('..', import.meta.url)), '.local')))
const customer = madeUpCustomer({ company: 'Pine Dental', name: 'Robin Hale', email: 'robin@pinedental.example' })

try {
  const node = customer.newNode()
  for (const [what, answer] of [
    ['New customer', await site.request(customer.newCustomer())],
    ['Payment', await site.payment(customer.payment('paid'))],
    ['Node request', await site.request(node)],
  ] as const) {
    if (answer.status !== 201) throw new Error(`${what}: Control answered ${answer.status} ${answer.body.code}${answer.body.code === 'wrong_pass' ? '. Run `npm run dev` once, so that it knows the made-up site' : ''}`)
    console.log(`${what}: taken in`)
  }
  console.log(`Look at it: http://localhost:4300/requests/${node.request_id}`)
} catch (error) {
  console.error(error instanceof Error && error.message !== 'fetch failed' ? error.message : `Control doesn't answer at ${url}. Start it with: npm run dev`)
  process.exitCode = 1
}
