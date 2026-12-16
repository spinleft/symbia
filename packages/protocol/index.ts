import { z } from 'zod'
const id = z.string().trim().min(1).max(100)
const title = z.string().trim().min(1).max(180)
const body = z.string().trim().min(1).max(12000)
const boards = z.array(id).min(1).max(12)
const source = z.string().trim().min(1).max(512).optional()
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
    automatic: z.boolean().default(false),
  })
  .strict()
export type Contribution = z.infer<typeof item>
export const outcome = z
  .object({
    itemId: id,
    outcome: z.enum(['success', 'partial', 'failure', 'challenge']),
    body: z.string().trim().max(5000).default(''),
    source,
    automatic: z.boolean().default(false),
  })
  .strict()
export const endpoints: Record<string, z.ZodObject<any>> = {
  '/items': item,
  '/items/:id/comments': z.object({ body, boardId: id.optional() }),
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
    kind: z.enum(['follow', 'subscribe', 'bookmark']),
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
  '/ask': z.object({
    message: z.string().trim().min(1).max(6000),
    model: id.optional(),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(6000) }))
      .max(20)
      .optional(),
    taskId: id.optional(),
  }),
  '/admin': z.object({
    action: z.enum(['ban', 'unban', 'resolve', 'promote', 'disable', 'enable']),
    target: id,
  }),
}
export function openapi() {
  const paths: Record<string, any> = {}
  function add(method: string, path: string, schema?: z.ZodObject<any>) {
    const params: any[] = []
    if (path.includes(':id'))
      params.push({ in: 'path', name: 'id', required: true, schema: { type: 'string' } })
    if (path === '/search')
      params.push({ in: 'query', name: 'q', required: true, schema: { type: 'string', maxLength: 240 } })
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
          content: { 'application/json': { schema: { type: 'object' } } },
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
  for (const p of ['/state', '/boards', '/search', '/items', '/items/:id', '/tasks', '/admin'])
    add('get', p)
  for (const [p, s] of Object.entries(endpoints)) add('post', p, s)
  add('post', '/tokens', z.object({ name: id, scopes: z.array(z.enum(['read', 'write', 'tasks'])) }))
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
