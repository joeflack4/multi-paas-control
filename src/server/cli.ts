/** Things that only somebody at the server's command line may do. Uses the owner's database user. */
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { makeLink, revokePasskeys } from './auth.ts'
import { encryptionKey, loadFiles, ownerUrl } from './config.ts'
import { connect, tx, type Db } from './db.ts'
import { addSiteKey, setNodeAddress } from './local-actions.ts'
import { createDatabase, migrate } from './migrate.ts'
import { demoEventKeys, demoSetup, setRolePasswords } from './online.ts'
import { checkRecord } from './record.ts'
import { plural } from './words.ts'

const HELP = `npm run control -- <what>
  migrate                 Brings the database up to date
  setup-link              A link for the first owner. Works once, for 30 minutes, while nobody has an account
  recovery-link "<name>"  A link for an owner who lost their passkey. When it's used, their old
                          passkeys end and they are signed out everywhere
  revoke-passkeys "<name>"
                          Ends all passkeys of a person and signs them out everywhere, now
  add-site-key <kid> <public>
                          Takes in the public half of the public site's key, so that the site can hand over requests
  node-address <node> <address>
                          Changes where a node is. Only here: the app itself can't
  check-record            Looks whether a line of the record was changed

For putting the demo online (docs/going-online.md). No secret is shown: they go into files.
  demo-event-keys --out <file>
                          Makes the key pairs that the demo nodes sign events with, if missing
  demo-setup <demo nodes' address> --keys-out <file> --event-keys-in <file>
                          Makes the made-up clients and nodes, and their keys, if missing
  set-role-passwords <database host> --app-out <file> --intake-out <file>
                          Gives the app's two database users passwords, and writes their addresses`

loadFiles()
const [what, ...rest] = process.argv.slice(2)
const [name, value] = rest

/** The one word after the command, and the files it names. All have to be there, and nothing else. */
function files<Name extends string>(words: 0 | 1, ...names: Name[]): { word: string; file: Record<Name, string> } {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])) })
  if (positionals.length !== words || names.some((n) => !values[n])) throw new Error(`Something is missing or too much. \n${HELP}`)
  // `npm run` works from the project's folder. A path is meant from where it was typed
  const from = process.env.INIT_CWD ?? process.cwd()
  return { word: positionals[0] ?? '', file: Object.fromEntries(names.map((n) => [n, resolve(from, values[n] as string)])) as Record<Name, string> }
}

async function withOwner(work: (db: Db) => Promise<void>) {
  const db = connect(ownerUrl())
  try { await work(db) } finally { await db.end() }
}
async function link(name?: string) {
  const origin = process.env.CONTROL_ORIGIN
  if (!origin) throw new Error('CONTROL_ORIGIN is not set')
  await withOwner(async (db) => console.log(`${origin}/setup#token=${await makeLink(db, name)}\nWorks once, for 30 minutes.`))
}

try {
  if (what === 'migrate') {
    if (process.env.CONTROL_DEV === '1') await createDatabase(ownerUrl())
    const done = await migrate(ownerUrl())
    console.log(done.length ? `Applied ${done.join(', ')}` : 'The database is up to date')
  } else if (what === 'setup-link') await link()
  else if (what === 'recovery-link' && name) await link(name)
  else if (what === 'revoke-passkeys' && name) {
    await withOwner(async (db) => console.log(`Ended ${plural(await revokePasskeys(db, name), 'passkey')}, and signed them out everywhere.\nFor an owner: recovery-link makes a new one.`))
  } else if (what === 'add-site-key' && name && value) {
    await withOwner(async (db) => console.log(await tx(db, (client) => addSiteKey(client, name, value)) ? `The key ${name} is taken in` : `The key ${name} is there already`))
  } else if (what === 'node-address' && name && value) {
    await withOwner((db) => tx(db, (client) => setNodeAddress(client, name, value, process.env.CONTROL_DEV === '1')))
    console.log(`${name} is at ${value} now`)
  } else if (what === 'check-record') {
    await withOwner(async (db) => {
      const { ok, lines, broken_at } = await checkRecord(db)
      console.log(ok ? `All ${lines} lines are as they were written` : `Line ${broken_at} isn't as it was written`)
      if (!ok) process.exitCode = 2
    })
  } else if (what === 'demo-event-keys') {
    const { file } = files(0, 'out')
    const made = demoEventKeys(file.out)
    console.log(`${made ? `Made ${plural(made, 'key pair')}` : 'All the key pairs were there already'}. They are in ${file.out}. Only the demo nodes get this file`)
  } else if (what === 'demo-setup') {
    const { word, file } = files(1, 'keys-out', 'event-keys-in')
    const key = encryptionKey()
    await withOwner(async (db) => console.log(await demoSetup(db, key, word, { keysOut: file['keys-out'], eventKeysIn: file['event-keys-in'] }, process.env.CONTROL_DEV === '1')))
  } else if (what === 'set-role-passwords') {
    const { word, file } = files(1, 'app-out', 'intake-out')
    await setRolePasswords(ownerUrl(), word, { app: file['app-out'], intake: file['intake-out'] })
    console.log(`control_app and control_intake have passwords now. Their addresses are in ${file['app-out']} and ${file['intake-out']}`)
  } else {
    console.log(HELP)
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'It did not work')
  process.exitCode = 1
}
