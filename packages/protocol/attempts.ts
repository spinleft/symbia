import { z } from 'zod'
import { unsafeSummary } from './experience-safety.ts'

const id = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,100}$/)
export const version = z.number().int().positive().max(2_147_483_647)
export const practiceVersions = z
  .array(
    z.strictObject({
      itemId: id,
      usedVersion: version,
      expectedVersion: version,
      evidenceId: id.optional(),
    }),
  )
  .max(12)
const text = z.string().trim().max(500)
const fields = {
  conditions: text.optional(),
  expected: text.optional(),
  control: text.optional(),
  steps: z
    .array(
      z.strictObject({
        action: text.min(1),
        observation: text.default(''),
      }),
    )
    .max(8)
    .optional(),
}
export const attemptStart = z.strictObject({
  itemId: id,
  usedVersion: version,
  ...fields,
})
export const attemptSearch = z.strictObject({
  id: id.optional(),
  itemId: id.optional(),
  query: z.string().trim().max(240).default(''),
  offset: z.number().int().min(0).max(1_000_000).default(0),
})
export const attemptRecord = z.strictObject({
  expectedRevision: version,
  status: z.enum(['in_progress', 'recorded', 'cancelled']).optional(),
  outcome: z.enum(['unverified', 'success', 'partial', 'failure']).optional(),
  ...fields,
})
export type AttemptStart = z.infer<typeof attemptStart>
export type AttemptSearch = z.infer<typeof attemptSearch>
export type AttemptRecord = z.infer<typeof attemptRecord>

export function unsafeAttempt(data: AttemptStart | AttemptRecord) {
  return unsafeSummary({
    title: data.expected ?? '',
    summary: data.control ?? '',
    conditions: data.conditions,
    details: data.steps,
  })
}
