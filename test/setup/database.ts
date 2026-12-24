/** Tests use TEST_DATABASE_URL (as in CI), or this project's own Postgres. Each test file makes its own database from it. */
export default async function setup() {
  if (!process.env.TEST_DATABASE_URL) {
    const { start } = await import('../../scripts/db.mjs' as string)
    process.env.TEST_DATABASE_URL = start()
  }
}
