import { readIntakeConfig } from './config.ts'
import { createIntakeApp } from './intake-app.ts'
import { openIntake } from './intake.ts'
import { serve } from './web.ts'

export async function start() {
  const config = readIntakeConfig()
  const db = await openIntake(config.intakeDatabaseUrl)
  await serve(createIntakeApp(config, { db }), config, 'only for signed messages', () => db.end())
}
