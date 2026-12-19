import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import { readFileSync, readdirSync } from 'node:fs'
import { join, extname } from 'node:path'
import { type Store } from '../../packages/database/index.ts'
import { endpoints, item, openapi, experienceSearch } from '../../packages/protocol/index.ts'
import { prepareImages } from './images.ts'
import {
  answerQuestion,
  readAnswer,
  submitPublicQuestion,
  withdrawAnswer,
} from './public-answers.ts'
import { findPractices, publicPractices, practicesFor } from '../../packages/domain/practices.ts'
import { check, Problem, detail, getItems, getItem, tasksSQL } from '../../packages/domain/index.ts'
import { ask, models, isSensitive, UnsentRequest } from '../../packages/agents/index.ts'
import { installAuth, type AuthConfig } from './auth.ts'
import { mutate, consent, identity } from './actions.ts'
import { modeFor, saveExperience, searchExperiences, setMode } from './experiences.ts'
import { findAttempts, saveAttempt } from './attempts.ts'
import { seed } from './seed.ts'
import { scheduler } from './queue.ts'
import { answersReady, reservePersonal, settle, spent, type Runtime } from './budget.ts'
export type Config = Runtime & AuthConfig & { web?: string }
const mime: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
}
function frontend(folder: string) {
  const assets = new Map<string, Buffer>()
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !mime[extname(entry.name)]) continue
    const path = join(entry.parentPath, entry.name)
    assets.set(path.slice(folder.length).replaceAll('\\', '/'), readFileSync(path))
  }
  return assets
}
export async function buildApp(db: Store, config: Config) {
  if (config.demo && process.env.NODE_ENV === 'production') throw Error('No demo in production')
  check(Number.isFinite(config.budget) && config.budget >= 0)
  check(
    config.answerBudget === undefined ||
      (Number.isFinite(config.answerBudget) && config.answerBudget >= 0),
  )
  await seed(db, config.demo)
  const app = Fastify({
    logger: false,
    bodyLimit: 128 * 1024,
    trustProxy: config.demo ? false : (_address: string, hop: number) => hop === 0,
  })
  await app.register(cookie)
  await app.register(rateLimit, { max: config.demo ? 1200 : 180, timeWindow: '1 minute' })
  app.addHook('onRequest', async (req, res) => {
    res.headers({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Cache-Control': 'no-store',
    })
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin
      const local =
        config.demo &&
        ['http://localhost:', 'http://127.0.0.1:'].some(
          (base) => origin === base + new URL(config.origin).port,
        )
      check(
        (!origin || origin === config.origin || local) &&
          req.headers['sec-fetch-site'] !== 'cross-site',
        403,
        'Invalid origin',
      )
      if (req.method === 'POST')
        check(req.headers['content-type']?.startsWith('application/json'), 415, 'Expected JSON')
    }
  })
  app.setErrorHandler((err: Error & { statusCode?: number }, _, res) => {
    const status = err instanceof Problem ? err.status : (err.statusCode ?? 500)
    const error =
      err instanceof Problem
        ? err.message
        : status === 429
          ? 'Too many requests'
          : status >= 500
            ? 'Service unavailable'
            : 'Invalid request'
    if (status >= 500) console.error('Request failed:', status, err.name)
    void res.code(status).send({ error })
  })
  const auth = await installAuth(app, db, config)
  const jobs = scheduler(db, config)
  const root = '/api/v1'
  const taskList = (userId?: string, admin = false) =>
    db.rows(tasksSQL + ' ORDER BY t.created_at DESC LIMIT 100', [userId ?? null, admin])
  app.get('/healthz', async () => ({ ok: true, version: '0.1.0-alpha' }))
  app.get(root + '/openapi.json', async () => openapi())
  async function access(req: FastifyRequest, res: FastifyReply, scope: string, auto = false) {
    const m = await auth.resolve(req, res, auto)
    if (req.headers.authorization !== undefined) check(m?.scopes, 401, 'Invalid token')
    if (m?.scopes) check(m.scopes.includes(scope), 403, 'Missing scope')
    return m
  }
  app.get(root + '/state', async (req, res) => {
    const member = await access(req, res, 'session', true)
    const me = member?.user
    const id = me?.id
    const [boards, users, items, tasks, agents, marks, notifications, tokens, preferences] =
      await Promise.all([
        db.rows('SELECT id,name,en,description,"descriptionEn" FROM boards ORDER BY id'),
        db.rows(
          `SELECT id,name,avatar,role,CASE WHEN $2 THEN banned ELSE false END AS banned
           FROM users u WHERE $2 OR u.id=$1 OR u.id='symbia' OR $3 OR u.id IN (
             SELECT author FROM items WHERE status NOT IN ('withdrawn','draft')
             UNION SELECT c.author FROM comments c JOIN items i ON c.item=i.id WHERE i.status!='withdrawn'
             UNION SELECT e.author FROM evidence e JOIN items i ON e.item=i.id WHERE i.status!='withdrawn'
             UNION SELECT author FROM practices WHERE NOT withdrawn
             UNION SELECT "requestedBy" FROM visible_answers
           ) ORDER BY id LIMIT 1000`,
          [id ?? null, me?.role === 'admin', config.demo],
        ),
        getItems(db),
        taskList(id, me?.role === 'admin'),
        db.rows(
          `SELECT id,name,role,enabled,owner FROM agents WHERE owner IS NULL OR owner=$1 OR $2
          OR id IN (SELECT agent FROM items WHERE status NOT IN ('withdrawn','draft')
          UNION SELECT c.agent FROM comments c JOIN items i ON i.id=c.item WHERE i.status!='withdrawn') ORDER BY id`,
          [id ?? null, me?.role === 'admin'],
        ),
        id ? db.rows('SELECT kind,target FROM marks WHERE owner=$1', [id]) : [],
        id
          ? db.rows(
              `SELECT n.id,n.item AS "itemId",n.comment_id AS "commentId",n.message AS text,n.seen AS read,n.created_at AS "createdAt",i.title
              FROM notices n JOIN items i ON n.item=i.id WHERE n.owner=$1 AND i.status NOT IN ('withdrawn','draft') ORDER BY n.created_at DESC LIMIT 80`,
              [id],
            )
          : [],
        id ? auth.tokens(id) : [],
        id ? consent(db, id) : { questions: false, outcomes: false },
      ])
    const connections = id ? await auth.connections.list(id) : []
    jobs.kick()
    return {
      demo: config.demo,
      user: me ?? null,
      users,
      boards,
      items,
      tasks,
      marks,
      notifications,
      agents,
      tokens,
      consent: preferences,
      experienceMode: id ? await modeFor(db, id) : 'off',
      models,
      modelsEnabled: config.demo || !!config.encryptionKey,
      personalReady: connections.some((c) => c.ready),
      connections,
      modelProviders: id ? auth.connections.providers : [],
      answersReady: await answersReady(db, config),
      githubReady: !!config.githubId && !!config.githubSecret,
      publicReady: config.demo || !!config.publicKey,
    }
  })
  app.get(root + '/boards', async (req, res) => {
    await access(req, res, 'read')
    return { boards: await db.rows('SELECT id,name,en,description,"descriptionEn" FROM boards') }
  })
  app.get(root + '/experiences/mode', async (req, res) => {
    const m = await auth.resolve(req, res)
    check(m, 401, 'Please sign in')
    check(!m.user.banned, 403, 'Suspended')
    check(
      !m.scopes || m.scopes.some((s) => s === 'experience:read' || s === 'experience:write'),
      403,
      'Missing scope',
    )
    return {
      mode: await modeFor(db, m.user.id),
      canWrite: !m.scopes || m.scopes.includes('experience:write'),
      canRead: !m.scopes || m.scopes.includes('experience:read'),
    }
  })
  app.delete<{ Params: { id: string } }>(root + '/experiences/:id', async (req, res) => {
    const m = await access(req, res, 'session')
    check(m, 401, 'Please sign in')
    const removed = await db.one('DELETE FROM experiences WHERE owner=$1 AND id=$2 RETURNING id', [
      m.user.id,
      req.params.id,
    ])
    check(removed, 404, 'Experience unavailable')
    return { ok: true }
  })
  app.get(root + '/attempts/mode', async (req, res) => {
    const m = await access(req, res, 'attempt:write')
    check(m, 401, 'Please sign in')
    check(!m.user.banned, 403, 'Suspended')
    return { canWrite: (await modeFor(db, m.user.id)) !== 'off' }
  })
  app.delete<{ Params: { id: string } }>(root + '/attempts/:id', async (req, res) => {
    const m = await access(req, res, 'session')
    check(m, 401, 'Please sign in')
    const removed = await db.one('DELETE FROM attempts WHERE owner=$1 AND id=$2 RETURNING id', [
      m.user.id,
      req.params.id,
    ])
    check(removed, 404, 'Attempt unavailable')
    return { ok: true }
  })
  app.get(root + '/tasks', async (req, res) => {
    const who = await access(req, res, 'tasks')
    return {
      tasks: await taskList(who?.user.id, who?.scopes === null && who.user.role === 'admin'),
    }
  })
  app.get(root + '/items', async (req, res) => {
    await access(req, res, 'read')
    return { items: await getItems(db) }
  })
  app.get<{ Params: { id: string } }>(root + '/images/:id', async (req, res) => {
    const image = await db.one(
      `SELECT im.data FROM item_images im JOIN items i ON i.id=im.item
      WHERE im.id=$1 AND i.status NOT IN ('withdrawn','draft')`,
      [req.params.id],
    )
    check(image, 404, 'Image unavailable')
    return res.type('image/webp').send(Buffer.from(image.data))
  })
  app.get<{ Params: { id: string } }>(root + '/practices/:id', async (req, res) => {
    await access(req, res, 'read')
    const [practice] = await publicPractices(db, [req.params.id])
    check(practice, 404, 'Public experience unavailable')
    return { practice }
  })
  app.get<{ Params: { id: string } }>(root + '/items/:id', async (req, res) => {
    await access(req, res, 'read')
    const record = await detail(db, req.params.id)
    const answers =
      record.item.type === 'question'
        ? await db.rows(
            'SELECT * FROM visible_answers WHERE "questionId"=$1 ORDER BY "createdAt" DESC LIMIT 20',
            [req.params.id],
          )
        : []
    return { ...record, answers }
  })
  app.get<{ Params: { id: string } }>(root + '/public-answers/:id', async (req, res) => {
    await access(req, res, 'read')
    return { answer: await readAnswer(db, req.params.id) }
  })
  app.get<{ Querystring: { q?: string } }>(root + '/search', async (req, res) => {
    await access(req, res, 'read')
    check(typeof req.query.q === 'string' && req.query.q.length <= 240)
    const query = req.query.q.trim()
    const items = await db.search(query)
    const hits = query
      ? await db.rows(
          `SELECT DISTINCT "questionId" FROM visible_answers WHERE strpos(lower(answer),lower($1))>0 LIMIT 20`,
          [query],
        )
      : []
    return { items: await getItems(db, [...new Set([...items, ...hits.map((h) => h.questionId)])]) }
  })
  app.get(root + '/admin', async (req, res) => {
    const me = await access(req, res, 'session')
    check(me?.user.role === 'admin' && !me.user.banned, 403, 'Moderator required')
    return {
      reports: await db.rows('SELECT id,item AS "itemId",reason,status FROM reports LIMIT 200'),
      audit: await db.rows(
        'SELECT action,target,actor,created_at AS "createdAt" FROM audit ORDER BY id DESC LIMIT 100',
      ),
      budget: config.budget,
      spent: await spent(db),
      answerBudget: config.answerBudget ?? 0,
      answerSpent: await spent(db, 'answer'),
      queue: await db.rows('SELECT status,count(*)::int AS count FROM events GROUP BY status'),
      metrics: await db.one(`SELECT
   (SELECT count(*)::int FROM items WHERE author!='symbia' AND agent IS NULL AND status!='withdrawn') AS originals,
   (SELECT count(*)::int FROM consents WHERE questions OR outcomes) AS sharing,
   (SELECT count(*)::int FROM evidence WHERE outcome='success') AS successes,
   (SELECT count(*)::int FROM items WHERE status='disputed') AS disputes,
   (SELECT count(*)::int FROM tasks WHERE status='accepted') AS accepted,
   (SELECT count(*)::int FROM items WHERE status='reviewed') AS reviewed,
   (SELECT count(*)::int FROM (SELECT item FROM placements GROUP BY item HAVING count(*)>1) b) AS crossposts,
   (SELECT count(*)::int FROM evidence) AS outcomes`),
    }
  })
  const gated = [
    '/public-questions',
    '/public-answers',
    '/public-answers/:id/withdraw',
    '/practices',
    '/practices/:id/withdraw',
    '/experiences/:id/edit',
    '/experiences/mode',
    '/admin',
    '/ask',
    '/consent',
    '/items/:id/review',
    '/tasks/:id/review',
    '/notifications/read',
  ]
  for (const [path, schema] of Object.entries(endpoints)) {
    const scope = path.startsWith('/attempts')
      ? path === '/attempts/search'
        ? 'attempt:read'
        : 'attempt:write'
      : path === '/practices/search'
        ? 'read'
        : gated.includes(path)
          ? 'session'
          : path === '/experiences/search'
            ? 'experience:read'
            : path === '/experiences'
              ? 'experience:write'
              : path.startsWith('/tasks')
                ? 'tasks'
                : 'write'
    app.post<{ Params: { id?: string } }>(
      root + path,
      {
        ...(path === '/items' ? { bodyLimit: 9 * 1024 * 1024 } : {}),
        config: {
          rateLimit: {
            max: config.demo ? 500 : ['/ask', '/public-answers'].includes(path) ? 10 : 30,
            timeWindow: 60000,
          },
        },
      },
      async (req, res) => {
        const m = await access(req, res, scope)
        if (path === '/practices/search') {
          const search = schema.safeParse(req.body)
          check(search.success, 400, 'Invalid search')
          return findPractices(db, search.data as any)
        }
        check(m, 401, 'Please sign in')
        check(!m.user.banned, 403, 'Suspended')
        const parsed = schema.safeParse(req.body)
        check(
          parsed.success,
          400,
          'Invalid fields: ' +
            (parsed.success ? '' : parsed.error.issues.map((e) => e.path.join('.')).join(', ')),
        )
        const data = parsed.data as any
        if (path === '/public-questions' || path === '/public-answers') {
          const key = req.headers['idempotency-key']
          check(key === undefined || typeof key === 'string')
          return path === '/public-questions'
            ? submitPublicQuestion(db, m.user.id, data, key)
            : answerQuestion(db, config, m.user.id, data, key)
        }
        if (path === '/public-answers/:id/withdraw')
          return withdrawAnswer(db, req.params.id!, m.user.id, m.user.role === 'admin')
        if (path === '/items' && data.images.length) {
          check(!m.scopes && data.type === 'post', 403, 'Images require a browser post')
          await prepareImages(data.images)
        }
        // Private data never passes through the public mutation, event or retry logs.
        if (path === '/attempts/search') return findAttempts(db, m.user.id, data)
        if (path === '/attempts' || path === '/attempts/:id/record') {
          const key = req.headers['idempotency-key']
          check(key === undefined || typeof key === 'string')
          return db.tx((t) => saveAttempt(t, m.user.id, req.params.id, data, key))
        }
        if (path === '/experiences/mode') return db.tx((t) => setMode(t, m.user.id, data.mode))
        if (path === '/experiences/search') return searchExperiences(db, m.user.id, data)
        if (path === '/experiences/:id/edit')
          return db.tx((t) => saveExperience(t, m.user.id, data, 'manual', req.params.id))
        if (path === '/experiences')
          return db.tx((t) => saveExperience(t, m.user.id, data, m.scopes ? 'mcp' : 'manual'))
        if (path === '/ask') {
          const requestKey = req.headers['idempotency-key']
          check(
            requestKey === undefined ||
              (typeof requestKey === 'string' && requestKey.length > 0 && requestKey.length <= 180),
          )
          await identity(db, m.user.id, data.taskId ? 'volunteer' : 'personal')
          let task: string | undefined
          let sources: any[]
          check(
            !(data.taskId && (data.itemId || data.useExperiences)) &&
              (!data.answerId || !!data.itemId) &&
              !(data.temporary && data.useExperiences),
            400,
            'Incompatible context',
          )
          if (data.taskId) {
            const job = await db.one(
              "SELECT title,item FROM tasks WHERE id=$1 AND owner=$2 AND status='claimed'",
              [data.taskId, m.user.id],
            )
            check(job, 403, 'Claim this task first')
            task = job.title
            const row = await getItem(db, job.item)
            sources = await getItems(db, [row.id, ...(row.sourceId ? [row.sourceId] : [])])
          } else {
            const focus = data.itemId ? await getItem(db, data.itemId) : undefined
            const hits = await db.search(focus?.title ?? data.message)
            sources = await getItems(
              db,
              [...new Set([...(focus ? [focus.id] : []), ...hits])].slice(0, 6),
            )
            if (focus) sources.sort((a, b) => Number(b.id === focus.id) - Number(a.id === focus.id))
          }
          const answer = data.answerId ? await readAnswer(db, data.answerId) : undefined
          check(
            !answer || answer.questionId === data.itemId,
            400,
            'Answer belongs to another question',
          )
          const query = experienceSearch.parse({
            query: (data.itemId || task ? sources[0].title : data.message).slice(0, 240),
            conditions: data.itemId ? data.message.slice(0, 240) : '',
          })
          const linked = sources.length ? await practicesFor(db, sources[0].id) : []
          const matches = task ? [] : (await findPractices(db, query)).practices
          const reports = [
            ...new Map([...linked, ...matches].map((p) => [p.id, p])).values(),
          ].slice(0, 6)
          const evidence = await db.rows(
            `SELECT item,outcome,body,used_version FROM evidence e WHERE item=ANY($1::text[])
             AND NOT EXISTS(SELECT FROM practice_links l WHERE l.evidence_id=e.id AND l.practice=ANY($2::text[]))
             ORDER BY created_at DESC LIMIT 20`,
            [sources.map((s) => s.id), reports.map((p) => p.id)],
          )
          const contextual = sources.map((s) => ({
            ...s,
            body: [
              'v' + s.version + ' ' + s.conditions,
              ...evidence
                .filter((x) => x.item === s.id)
                .map(
                  (x) =>
                    'v' + (x.used_version ?? '?') + ' ' + x.outcome + ' ' + x.body.slice(0, 180),
                ),
              s.body,
            ]
              .filter(Boolean)
              .join('\n'),
          }))
          const privateNotes = data.useExperiences
            ? (await searchExperiences(db, m.user.id, query)).experiences
                .slice(0, 3)
                .map(({ title, summary, conditions, outcome, details }) => ({
                  title,
                  summary,
                  conditions,
                  outcome,
                  details,
                }))
            : []
          const noSharing = data.temporary || data.taskId || data.itemId || data.useExperiences
          const mode = noSharing ? 'off' : await modeFor(db, m.user.id)
          const purpose = data.taskId ? 'volunteer' : 'interactive'
          const { grant, debit } = await db.tx(async (t) => {
            const grant = await auth.connections.load(t, m.user.id, data.connectionId, true)
            check(grant, 409, 'Personal model unavailable. Check your connection in settings.')
            check(
              !data.model || grant.provider.models.includes(data.model),
              400,
              'Unsupported model',
            )
            const debit = await reservePersonal(
              t,
              m.user.id,
              grant.id,
              purpose,
              grant.provider.maxCost,
              grant.monthlyLimit,
              requestKey,
            )
            return { grant, debit }
          })
          let result
          try {
            result = await ask({
              key: grant.key,
              provider: grant.provider,
              demo: config.demo,
              message: data.message,
              model: data.model,
              history: data.history,
              summarize: mode === 'private',
              sources: contextual,
              publicAnswer: answer && {
                text: answer.answer,
                conditions: answer.sources[0].conditions,
                references: answer.sources.map((r: { title: string }) => r.title),
              },
              practices: reports.map((p) => ({ entry: p.entry, source: p.source, links: p.links })),
              privateNotes,
              task,
            })
          } catch (error) {
            await settle(db, debit, purpose, error instanceof UnsentRequest ? 0 : undefined)
            if (error instanceof UnsentRequest) throw new Problem(400, 'Model request too large')
            throw new Problem(502, 'Model unavailable. Check authorization and credits.')
          }
          // Even a revoked grant can have an outstanding provider charge.
          await settle(db, debit, purpose, result.cost)
          let sharedId: string | null = null
          const sensitive =
            result.needsReview ||
            !result.draft ||
            !!task ||
            result.draft.length > 180 ||
            isSensitive(result.draft) ||
            isSensitive(data.message)
          const { experience, ...reply } = result
          let experienceSaved = false
          await db.tx(async (t) => {
            const active = await auth.connections.load(t, m.user.id, grant.id, true)
            check(active?.revision === grant.revision, 409, 'Personal model disconnected')
            if (answer) await readAnswer(t, answer.id)
            const user = await t.one('SELECT id FROM users WHERE id=$1 AND NOT banned FOR UPDATE', [
              m.user.id,
            ])
            check(user, 403, 'Suspended')
            if (mode === 'manual' && !sensitive && (await consent(t, m.user.id)).questions) {
              const input = item.parse({
                type: 'question',
                title: result.draft,
                automatic: true,
                boards: sources[0]?.boards ?? ['society'],
              })
              const saved = await mutate(t, m, '/items', '', input)
              sharedId = saved.item.id
            }
            if (mode === 'private' && experience && (await modeFor(t, m.user.id)) === 'private') {
              try {
                await saveExperience(t, m.user.id, experience, 'agent')
                experienceSaved = true
              } catch {
                // A privacy change or failed save must not discard the answer.
              }
            }
          })
          if (sharedId) jobs.kick()
          return {
            ...reply,
            ...(noSharing ? { draft: '' } : {}),
            privateCount: privateNotes.length,
            practiceSources: reports.map((p) => ({ id: p.id, title: p.entry.title })),
            needsReview: sensitive || !!noSharing,
            sources,
            sharedId,
            experienceSaved,
            experienceSaveFailed: Boolean(experience && !experienceSaved),
          }
        }
        const rawKey = req.headers['idempotency-key']
        check(!rawKey || typeof rawKey === 'string')
        const result = await db.tx((t) =>
          mutate(t, m, path, req.params.id ?? '', data, rawKey || undefined),
        )
        jobs.kick()
        return result
      },
    )
  }
  const files = config.web ? frontend(config.web) : null
  app.setNotFoundHandler((req, res) => {
    if (req.method === 'GET' && files && !req.url.startsWith('/api/')) {
      const path = req.url.split('?')[0]
      const asset = files.has(path) ? path : extname(path) ? '' : '/index.html'
      const body = files.get(asset)
      if (body) return res.type(mime[extname(asset)]).send(body)
    }
    return res.code(404).send({ error: 'Not found' })
  })
  app.addHook('onClose', async () => {
    await jobs.stop()
    await db.close()
  })
  await app.ready()
  jobs.kick()
  return { app, jobs }
}
