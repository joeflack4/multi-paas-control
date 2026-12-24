/** A Postgres for this project only, in .local/pg, on 127.0.0.1:5544. `node scripts/db.mjs start|stop|status`. No system database is touched. */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PORT = Number(process.env.CONTROL_DB_PORT ?? 5544)
const root = fileURLToPath(new URL('..', import.meta.url))
const data = join(root, '.local', 'pg')
const places = ['', '/Applications/Postgres.app/Contents/Versions/latest/bin/', '/opt/homebrew/opt/postgresql@17/bin/', '/usr/lib/postgresql/17/bin/', '/usr/lib/postgresql/16/bin/']
const bin = places.find((place) => spawnSync(`${place}initdb`, ['--version']).status === 0)

export function start() {
  if (bin === undefined) throw new Error('Postgres was not found. Install Postgres.app, or set DATABASE_URL')
  const url = `postgresql://postgres@127.0.0.1:${PORT}/postgres`
  // Another worktree of this project may have started it already
  if (spawnSync(`${bin}pg_isready`, ['-h', '127.0.0.1', '-p', String(PORT)]).status === 0) return url
  if (!existsSync(join(data, 'PG_VERSION'))) {
    mkdirSync(join(root, '.local'), { recursive: true })
    execFileSync(`${bin}initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C'], { stdio: 'ignore' })
  }
  if (spawnSync(`${bin}pg_ctl`, ['-D', data, 'status']).status !== 0) {
    execFileSync(`${bin}pg_ctl`, ['-D', data, '-w', '-l', join(root, '.local', 'pg.log'), '-o', `-p ${PORT} -h 127.0.0.1 -c unix_socket_directories=''`, 'start'], { stdio: 'ignore' })
  }
  return url
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const what = process.argv[2] ?? 'start'
  if (what === 'start') console.log(start())
  else process.exitCode = spawnSync(`${bin}pg_ctl`, ['-D', data, ...(what === 'stop' ? ['-m', 'fast'] : []), what], { stdio: 'inherit' }).status ?? 1
}
