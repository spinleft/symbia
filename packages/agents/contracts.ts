import { z } from 'zod'
import { experience, type Experience } from '../protocol/index.ts'
import type { ModelProvider } from './providers.ts'

export type TokenUsage = { total: number; prompt?: number; completion?: number }

type Source = { id: string; title: string; body: string; status: string }
export interface AskOptions {
  practices?: { entry: Experience; source: string; links: unknown[] }[]
  privateNotes?: Experience[]
  summarize?: boolean
  key: string | null
  demo: boolean
  message: string
  model?: string
  provider?: ModelProvider
  history?: { role: 'user' | 'assistant'; content: string }[]
  sources: Source[]
  publicAnswer?: { text: string; conditions: string; references: string[] }
  task?: string
}
export interface AnalysisOptions {
  provider?: ModelProvider
  key: string | null
  demo: boolean
  item: { id: string; title: string; body: string; boards: string[] }
  comments: string[]
  boardIds: string[]
}

const kinds = [
  'observation',
  'fact',
  'hypothesis',
  'method',
  'experience',
  'opinion',
  'idea',
] as const
const answerFields = z.object({
  answer: z.string().trim().min(1).max(5000),
  draft: z.string().trim().max(240),
  needsReview: z.boolean(),
  // The optional note is checked separately. An unsafe note cannot discard a valid answer.
  experience: z.unknown().optional(),
})
const analysisFields = z.object({
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(2400),
  conditions: z.string().trim().max(700),
  boards: z.array(z.string().max(80)).max(10),
  kind: z.enum(kinds),
  question: z.string().trim().max(200),
  warning: z.string().trim().max(400),
})

export type Output<T> = {
  purpose: 'answer' | 'private' | 'maintenance'
  schema: object
  fields: z.ZodType<T>
}

// Keep the wire schema to the strict, portable subset. Apply length and role constraints locally.
const text = { type: 'string' }
const record = (fields: Record<string, unknown>) => ({
  type: 'object',
  properties: fields,
  required: Object.keys(fields),
  additionalProperties: false,
})

export const publicOutput = {
  purpose: 'answer',
  schema: record({ answer: text }),
  fields: z.strictObject({ answer: answerFields.shape.answer }),
} as const

// Project only approved text fields. Private record ids, rule configuration
// and any other metadata supplied by the worker stay on the server.
const draftTitle = z.string().trim().min(1).max(140)
export const automationInput = z.object({
  action: z.enum(['post', 'weekly', 'merge', 'summary']),
  sources: z
    .array(z.object({ title: draftTitle, body: z.string().trim().min(1).max(2400) }))
    .min(1)
    .max(4),
})
export type AutomationInput = z.infer<typeof automationInput>

export const automationOutput = {
  purpose: 'private',
  schema: record({ title: text, body: text }),
  fields: z.strictObject({ title: draftTitle, body: z.string().trim().min(1).max(2000) }),
} as const

export const maintenanceOutput = {
  purpose: 'maintenance',
  schema: record({
    title: text,
    body: text,
    conditions: text,
    boards: { type: 'array', items: text },
    kind: { ...text, enum: kinds },
    question: text,
    warning: text,
  }),
  fields: analysisFields,
} as const

export type PersonalAnswer = Omit<z.infer<typeof answerFields>, 'experience'> & {
  experience?: Experience
  cost?: number
  tokens?: TokenUsage
}
export type Analysis = z.infer<typeof analysisFields>

const noteSchema = {
  ...record({
    title: text,
    summary: text,
    conditions: text,
    outcome: { ...text, enum: experience.shape.outcome.options },
    details: record({
      steps: { type: 'array', items: record({ action: text, observation: text }) },
      hypotheses: {
        type: 'array',
        items: record({ text, origin: { ...text, enum: ['human', 'agent'] } }),
      },
      limitations: { type: 'array', items: text },
    }),
  }),
  type: ['object', 'null'],
}

export function personalOutput(summarize: boolean) {
  return {
    purpose: 'private',
    schema: record({
      answer: text,
      draft: text,
      needsReview: { type: 'boolean' },
      ...(summarize ? { experience: noteSchema } : {}),
    }),
    fields: answerFields,
  } as const
}
