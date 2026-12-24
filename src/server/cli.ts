/** Things that only somebody at the server's command line may do. Uses the owner's database user. */
import { makeLink, revokePasskeys } from './auth.ts'
import { loadFiles, ownerUrl } from './config.ts'
import { connect, tx, type Db } from './db.ts'
import { addSiteKey, setNodeAddress } from './local-actions.ts'
import { createDatabase, migrate } from './migrate.ts'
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
  check-record            Looks whether a line of the record was changed`

loadFiles()
const [what, name, value] = process.argv.slice(2)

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
  } else {
    console.log(HELP)
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'It did not work')
  process.exitCode = 1
}
