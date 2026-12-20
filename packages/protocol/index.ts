import { z } from 'zod'
import { automationPosts, automationDeletes } from './automation.ts'
import {
  attemptStart,
  attemptSearch,
  attemptRecord,
  practiceVersions,
  version,
} from './attempts.ts'
const id = z.string().trim().min(1).max(100)
const title = z.string().trim().min(1).max(180)
const body = z.string().trim().min(1).max(12000)
const boards = z.array(id).min(1).max(12)
const source = z.string().trim().min(1).max(512).optional()
export const grantSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  scopes: z
    .array(
      z.enum([
        'read',
        'write',
        'tasks',
        'experience:read',
        'experience:write',
        'attempt:read',
        'attempt:write',
      ]),
    )
    .min(1)
    .max(7),
})
export const personalTokenSettings = z.strictObject({
  settingsVersion: id,
  enabled: z.boolean(),
  monthlyLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
})
export const connectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  provider: id,
  key: z
    .string()
    .max(2048)
    .regex(/^[!-~]+$/),
  monthlyLimit: z.number().min(0.01).max(10000),
})
export const experienceMode = z.enum(['manual', 'private', 'off'])
const sentence = z.string().trim().min(1).max(500)
export const details = z.strictObject({
  problem: sentence.optional(),
  steps: z
    .array(z.strictObject({ action: sentence, observation: sentence }))
    .max(8)
    .optional(),
  hypotheses: z
    .array(z.strictObject({ text: sentence, origin: z.enum(['human', 'agent']) }))
    .max(5)
    .optional(),
  limitations: z.array(sentence).max(8).optional(),
})
export const experience = z.strictObject({
  title: z.string().trim().min(1).max(140),
  summary: z.string().trim().min(1).max(2000),
  conditions: z.string().trim().max(500).default(''),
  outcome: z.enum(['unverified', 'success', 'partial', 'failure']),
  details: details.optional(),
})
export const experienceSearch = z.strictObject({
  query: z.string().trim().max(240).default(''),
  conditions: z.string().trim().max(240).default(''),
  alternatives: z.array(z.string().trim().min(1).max(100)).max(3).default([]),
  offset: z.number().int().min(0).max(1000000).default(0),
})
export type Experience = z.infer<typeof experience>
export const practice = z.strictObject({
  entry: experience,
  itemIds: z.array(id).max(12).default([]),
  versions: practiceVersions.optional(),
  boards,
  source,
  confirmed: z.literal(true),
})
export const practiceSearch = experienceSearch.extend({ author: id.optional() })
export type PracticeInput = z.infer<typeof practice>
export type ExperienceQuery = z.infer<typeof experienceSearch>
export type StepDetails = z.infer<typeof details>
export type ExperienceMode = z.infer<typeof experienceMode>
export const item = z
  .object({
    type: z.enum(['post', 'knowledge', 'question']),
    title,
    body: z.string().trim().max(12000).default(''),
    boards,
    tags: z.array(z.string().trim().min(1).max(32)).max(8).default([]),
    kind: z
      .enum(['observation', 'fact', 'hypothesis', 'method', 'experience', 'opinion', 'idea'])
      .default('experience'),
    conditions: z.string().trim().max(2000).default(''),
    sourceId: id.optional(),
    practiceIds: z.array(id).max(12).default([]),
    invite: z.string().trim().max(500).default(''),
    analyze: z.boolean().default(false),
    images: z
      .array(
        z.strictObject({
          caption: z.string().trim().max(180).default(''),
          data: z.string().min(1).max(2_100_000),
        }),
      )
      .max(4)
      .default([]),
    automatic: z.boolean().default(false),
  })
  .strict()
export type Contribution = z.infer<typeof item>
export const publicQuestion = z.strictObject({
  title,
  body: z.string().trim().max(1200).default(''),
  boards,
  confirmed: z.literal(true),
})
export const publicAnswer = z.strictObject({
  questionId: id,
  version: z.number().int().positive(),
  supplementId: id.optional(),
  confirmed: z.literal(true),
})
export const outcome = z
  .object({
    itemId: id,
    usedVersion: version.optional(),
    expectedVersion: version.optional(),
    confirmed: z.literal(true).optional(),
    outcome: z.enum(['success', 'partial', 'failure', 'challenge']),
    body: z.string().trim().max(5000).default(''),
    source,
    automatic: z.boolean().default(false),
  })
  .strict()
export const personalQuestion = z.strictObject({
  connectionId: id.optional(),
  settingsVersion: id.optional(),
  itemId: id.optional(),
  answerId: id.optional(),
  useExperiences: z.boolean().default(false),
  temporary: z.boolean().default(false),
  message: z.string().trim().min(1).max(6000),
  model: id.optional(),
  history: z
    .array(z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string().max(6000) }))
    .max(20)
    .optional(),
  taskId: id.optional(),
})
export type PersonalQuestion = z.infer<typeof personalQuestion>

export const endpoints: Record<string, z.ZodObject<any>> = {
  '/attempts': attemptStart,
  '/attempts/search': attemptSearch,
  '/attempts/:id/record': attemptRecord,
  '/public-questions': publicQuestion,
  '/public-answers': publicAnswer,
  '/public-answers/:id/withdraw': z.strictObject({}),
  '/practices': practice,
  '/practices/search': practiceSearch,
  '/practices/:id/withdraw': z.strictObject({}),
  '/experiences': experience,
  '/experiences/:id/edit': experience,
  '/experiences/search': experienceSearch,
  '/experiences/mode': z.strictObject({ mode: experienceMode }),
  '/items': item,
  '/items/:id/comments': z.strictObject({ body, boardId: id.optional(), parent: id.optional() }),
  '/items/:id/review': z.object({
    status: z.enum(['candidate', 'reviewed', 'disputed', 'superseded', 'withdrawn']),
    title: title.optional(),
    body: body.optional(),
    conditions: z.string().max(2000).optional(),
    reason: z.string().trim().min(1).max(1000),
    boards: boards.optional(),
  }),
  '/outcomes': outcome,
  '/marks': z.object({
    kind: z.enum(['follow', 'subscribe', 'bookmark', 'creator', 'like']),
    target: id,
    enabled: z.boolean(),
  }),
  '/reports': z.object({ itemId: id, reason: z.string().trim().min(1).max(1000) }),
  '/notifications/read': z.object({}),
  '/consent': z.object({ questions: z.boolean(), outcomes: z.boolean() }).strict(),
  '/tasks/:id/claim': z.object({}),
  '/tasks/:id/release': z.object({}).strict(),
  '/tasks/:id/submit': z.object({ result: body, challenge: z.boolean().default(false), source }),
  '/tasks/:id/review': z.object({ accept: z.boolean() }),
  '/ask': personalQuestion,
  '/admin': z.object({
    action: z.enum(['ban', 'unban', 'resolve', 'promote', 'disable', 'enable']),
    target: id,
  }),
}
export function openapi() {
  const paths: Record<string, any> = {}
  function add(method: string, path: string, schema?: z.ZodType) {
    const params: any[] = []
    if (path.includes(':id'))
      params.push({ in: 'path', name: 'id', required: true, schema: { type: 'string' } })
    if (path === '/search')
      params.push({
        in: 'query',
        name: 'q',
        required: true,
        schema: { type: 'string', maxLength: 240 },
      })
    const url = path.replace(':id', '{id}')
    const requestBody = schema
      ? {
          required: true,
          content: {
            'application/json': {
              schema: z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' }),
            },
          },
        }
      : undefined
    ;(paths[url] ??= {})[method] = {
      parameters: params,
      requestBody,
      summary: method.toUpperCase() + ' ' + url,
      responses: {
        '200': {
          description: 'Success',
          content:
            path === '/images/:id'
              ? { 'image/webp': { schema: { type: 'string', format: 'binary' } } }
              : { 'application/json': { schema: { type: 'object' } } },
        },
        default: {
          description: 'Request rejected',
          content: {
            'application/json': {
              schema: { type: 'object', properties: { error: { type: 'string' } } },
            },
          },
        },
      },
    }
  }
  for (const p of [
    '/state',
    '/boards',
    '/search',
    '/items',
    '/items/:id',
    '/tasks',
    '/model-runs',
    '/admin',
  ])
    add('get', p)
  for (const [p, s] of Object.entries(endpoints)) add('post', p, s)
  add('get', '/automations')
  for (const [p, s] of Object.entries(automationPosts)) add('post', p, s)
  for (const p of automationDeletes) add('delete', p)
  add('get', '/experiences/mode')
  add('get', '/attempts/mode')
  add('get', '/practices/:id')
  add('get', '/public-answers/:id')
  add('get', '/images/:id')
  add('delete', '/experiences/:id')
  add('delete', '/attempts/:id')
  add('post', '/tokens', grantSchema)
  add('post', '/connections', connectionSchema)
  add('post', '/connections/personal-deepseek/budget', personalTokenSettings)
  add('post', '/connections/:id/disconnect', z.strictObject({}))
  add('delete', '/tokens/:id')
  for (const p of ['/logout', '/disconnect']) add('post', p)
  return {
    openapi: '3.1.0',
    info: { title: 'Symbia 共栖', version: '0.1.0-alpha' },
    servers: [{ url: '/api/v1' }],
    paths,
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
  }
}
