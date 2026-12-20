import { z } from 'zod'

const id = z.string().trim().min(1).max(100)
const expiresAt = z.iso.datetime()
const action = z.enum(['post', 'merge', 'weekly', 'summary'])
const revision = z.number().int().positive()
const rule = z.strictObject({
  projectId: id,
  action,
  connectionId: id,
  model: id,
  // The server matches this to the actual grant. Older clients always mean USD.
  unit: z.enum(['tokens', 'usd']).optional(),
  monthlyLimit: z.number().min(0).max(Number.MAX_SAFE_INTEGER),
  timeZone: id,
  expiresAt,
})
const excerpt = z.strictObject({
  kind: z.enum(['step', 'chat']),
  title: z.string().trim().min(1).max(140),
  body: z.string().trim().min(1).max(2000),
  expiresAt,
  confirmed: z.literal(true),
})
const source = z.union([
  z.strictObject({ kind: z.literal('experience'), experienceId: id }),
  excerpt,
])
const review = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('edit'),
    revision,
    title: z.string().trim().min(1).max(180),
    body: z.string().trim().min(1).max(12000),
  }),
  z.strictObject({ action: z.literal('ignore'), revision }),
  z.strictObject({
    action: z.literal('approve'),
    revision,
    confirmed: z.literal(true),
    boardId: id.optional(),
  }),
])

// Separate from the general write dispatch. No bearer scope authorizes these routes.
export const automationPosts = {
  '/projects': z.strictObject({ name: z.string().trim().min(1).max(80) }),
  '/projects/:id/sources': source,
  '/rules/preview': rule,
  '/rules': rule.extend({ previewId: id, confirmed: z.literal(true) }),
  '/rules/:id/pause': z.strictObject({ paused: z.boolean() }),
  '/automation-jobs/:id/retry': z.strictObject({}),
  '/drafts/:id/review': review,
}
export const automationDeletes = [
  '/projects/:id',
  '/project-sources/:id',
  '/rules/:id',
  '/drafts/:id',
] as const
export type RuleInput = z.infer<typeof rule>
export type SourceInput = z.infer<typeof source>
export type DraftReview = z.infer<typeof review>
export type AutomationSource = {
  id: string
  kind: SourceInput['kind']
  title: string
  body: string
  expiresAt: string | null
}
export type RulePreview = {
  previewId: string
  unit?: RuleInput['unit']
  reservation: number
  provider: string
  sources: AutomationSource[]
  nextRunAt: string | null
}
export type AutomationState = {
  enabled: boolean
  worker: 'resident' | 'wake'
  projects: { id: string; name: string; sources: AutomationSource[] }[]
  rules: (RuleInput & {
    id: string
    spent: number
    paused: boolean
    reason: string | null
    nextRunAt: string | null
  })[]
  jobs: {
    id: string
    ruleId: string
    trigger: 'enabled' | 'changed' | 'weekly'
    status: 'queued' | 'running' | 'blocked' | 'failed' | 'done' | 'cancelled' | 'uncertain'
    attempts: number
    error: string | null
    createdAt: string
    amount: number | null
    unit?: RuleInput['unit']
    billing: string | null
    sourceIds: string[]
  }[]
  drafts: {
    id: string
    jobId: string
    action: RuleInput['action']
    title: string
    body: string
    originalTitle: string
    originalBody: string
    revision: number
    status: 'pending' | 'approved' | 'ignored'
    itemId: string | null
    createdAt: string
  }[]
}
