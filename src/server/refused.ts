import type { z } from 'zod'
import type { Code } from '../shared/api.ts'

/** An answer that isn't the good one. `message` has no full stop at the end: that's added.
 * It's for the person, so it never holds what a node or a user wrote. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: z.infer<typeof Code>, message: string, readonly fields?: string[]) { super(message) }
}
