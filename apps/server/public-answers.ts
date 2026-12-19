import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { publicReply, UnsentRequest } from '../../packages/agents/index.ts'
import type { DB } from '../../packages/database/index.ts'
import { expanded, rankedSQL } from '../../packages/database/search.ts'
import { audit, check, create, getItem, notify, uid } from '../../packages/domain/index.ts'
import { item, type publicAnswer, type publicQuestion } from '../../packages/protocol/index.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'
import { reserveAnswer, settleAnswer, type Runtime } from './budget.ts'

type Question = z.infer<typeof publicQuestion>
type Request = z.infer<typeof publicAnswer>
type Source = {
  id: string
  type: 'question' | 'knowledge' | 'post' | 'practice'
  title: string
  conditions: string
  version?: number
  outcome?: string
  supplementId?: string
}
type Input = Source & { text: string }

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

// Store pointers only. Replaying a successful request must still check all withdrawals.
async function once(
  db: DB,
  owner: string,
  key: string | undefined,
  data: Question | Request,
  work: () => Promise<string>,
) {
  if (!key) return work()
  check(key.length <= 180)
  const signature = digest(['public', data])
  await db.rows(
    'INSERT INTO requests(owner,key,signature) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [owner, key, signature],
  )
  const row = await db.one(
    'SELECT signature,response FROM requests WHERE owner=$1 AND key=$2 FOR UPDATE',
    [owner, key],
  )
  check(row?.signature === signature, 409, 'Idempotency key reused')
  if (row.response) return JSON.parse(row.response).id as string
  const id = await work()
  await db.rows('UPDATE requests SET response=$3 WHERE owner=$1 AND key=$2', [
    owner,
    key,
    JSON.stringify({ id }),
  ])
  return id
}

export async function submitPublicQuestion(db: DB, owner: string, data: Question, key?: string) {
  const { title, body, boards } = data
  check(!unsafeSummary({ title, summary: body }), 422, 'Remove sensitive details before publishing')
  return db.tx(async (t) => {
    const id = await once(t, owner, key, data, async () => {
      // This explicit question has its own inference path. Do not also enqueue a paid review.
      const question = await create(
        t,
        owner,
        item.parse({ type: 'question', title, body, boards }),
        null,
        false,
        undefined,
        true,
      )
      await t.rows(
        "INSERT INTO marks(owner,kind,target) VALUES($1,'subscribe',$2) ON CONFLICT DO NOTHING",
        [owner, question.id],
      )
      return question.id
    })
    return { item: await getItem(t, id) }
  })
}

const compact = (text: string, length: number) => text.replace(/\s+/gu, ' ').trim().slice(0, length)

// Public sources are rebuilt by the server. Never accept a private conversation,
// model, uploaded notes, or client-authored citations as model input.
async function context(t: DB, data: Request): Promise<Input[]> {
  const question = await getItem(t, data.questionId)
  check(
    question.type === 'question' && question.status !== 'superseded',
    400,
    'Expected a current public question',
  )
  check(question.version === data.version, 409, 'Question changed. Review it again.')
  if (data.supplementId) {
    const supplement = await t.one(
      'SELECT body FROM comments WHERE id=$1 AND item=$2 AND agent IS NULL',
      [data.supplementId, question.id],
    )
    check(supplement, 409, 'Supplement unavailable')
    question.conditions = [question.conditions, compact(supplement.body, 240)]
      .filter(Boolean)
      .join(' · ')
  }
  // Explicit links take precedence. Filling spare slots from a broad keyword
  // search would make an unrelated revision invalidate this answer.
  const candidates = `SELECT id,title,type,conditions,version,body,status,source_id,
      body || ' ' || array_to_string(tags,' ') AS document,created_at
    FROM items WHERE (type='knowledge' OR (type='post' AND analyze_post))
    AND status NOT IN ('withdrawn','draft','superseded')`
  let related = await t.rows(
    candidates +
      ` AND (source_id=$1 OR source_id=$2 OR id=$2)
      ORDER BY (type='knowledge') DESC, (source_id=$1) DESC NULLS LAST,
      (source_id=$2) DESC NULLS LAST,id LIMIT 3`,
    [question.id, question.sourceId],
  )
  if (!related.length) {
    const matches = await t.rows(rankedSQL(candidates, 1) + ' LIMIT 3', [
      expanded(question.title),
      expanded(question.conditions),
    ])
    const ranked = matches.map((m) => m.id)
    if (ranked.length)
      related = await t.rows(
        candidates + ' AND id=ANY($1::text[]) ORDER BY array_position($1::text[],id)',
        [ranked],
      )
  }
  const ids = [question.id, ...related.map((r) => r.id)]
  const reports = await t.rows(
    `SELECT p.id,p.entry,p.source,
       (SELECT string_agg('#'||array_position($2::text[],l.item)||' v'||COALESCE(l.used_version::text,'?'),', ' ORDER BY l.item)
        FROM practice_links l WHERE l.practice=p.id AND l.item=ANY($2::text[])) AS tested
       FROM practices p
       WHERE NOT p.withdrawn AND EXISTS (
         SELECT FROM practice_links l JOIN items i ON i.id=l.item
         WHERE l.practice=p.id AND l.item=ANY($1::text[])
         AND i.status NOT IN ('withdrawn','draft','superseded'))
       ORDER BY (p.entry->>'outcome'='failure') DESC, p.created_at DESC,p.id LIMIT 4`,
    [[...ids, question.sourceId, ...related.map((r) => r.source_id)].filter(Boolean), ids],
  )
  const evidence = await t.rows(
    `SELECT item,outcome,body,used_version FROM evidence e WHERE item=ANY($1::text[])
     AND NOT EXISTS (SELECT FROM practice_links l WHERE l.evidence_id=e.id AND l.practice=ANY($2::text[]))
     ORDER BY (outcome IN ('failure','challenge')) DESC, created_at DESC,id LIMIT 8`,
    [ids, reports.map((p) => p.id)],
  )

  const inputs: Input[] = []
  for (const row of [question, ...related]) {
    const feedback = evidence
      .filter((e) => e.item === row.id)
      .slice(0, 2)
      .map((e) => 'v' + (e.used_version ?? '?') + ' ' + e.outcome + ' ' + compact(e.body, 60))
    inputs.push({
      id: row.id,
      title: row.title,
      type: row.type,
      version: row.version,
      conditions: row.conditions,
      ...(row === question && data.supplementId ? { supplementId: data.supplementId } : {}),
      text: compact(
        [row.title, 'v' + row.version, row.status, row.conditions, ...feedback, row.body]
          .filter(Boolean)
          .join(' · '),
        row === question ? 1440 : 260,
      ),
    })
  }
  const origins = new Map<string, number>()
  for (const { id, entry, source, tested } of reports) {
    if (!origins.has(source)) origins.set(source, origins.size + 1)
    inputs.push({
      id,
      type: 'practice',
      title: entry.title,
      conditions: entry.conditions,
      outcome: entry.outcome,
      text: compact(
        [
          'Report, origin ' + origins.get(source) + ', tested ' + (tested ?? 'v?'),
          entry.outcome,
          entry.title,
          entry.conditions,
          entry.details?.steps?.[0]?.action,
          entry.summary,
        ]
          .filter(Boolean)
          .join(' · '),
        220,
      ),
    })
  }
  check(
    !inputs.some((s) =>
      unsafeSummary({ title: s.title, summary: s.text, conditions: s.conditions }),
    ),
    422,
    'Source needs review',
  )
  return inputs
}

function demoReply(inputs: Input[]) {
  const zh = /\p{Script=Han}/u.test(inputs[0].title)
  const reports = inputs.flatMap((s, i) =>
    s.type === 'practice' ? ['[' + (i + 1) + '] ' + s.text.split(' · ').slice(2).join(' · ')] : [],
  )
  const method = inputs.findIndex((s) => s.type === 'knowledge')
  const source =
    method < 0
      ? zh
        ? '尚未找到可直接复用的方法 [1]。'
        : 'No applicable method yet [1].'
      : (zh ? '可参考' : 'See ') + inputs[method].title + ' [' + (method + 1) + ']'
  const note =
    inputs[0].id === 'q-night' &&
    inputs.some((s) => s.outcome === 'failure' && s.title === '地铁灯下的对照') &&
    inputs.some((s) => s.outcome === 'partial' && s.title === '夜景横纹与曝光时间')
      ? '拍摄环境不同，不能直接确定成因。路灯记录缺少相机模式，车厢记录缺少光源类型。建议固定设备和模式，分别在两处改变快门速度，保留横纹仍明显的照片。'
      : zh
        ? '不同条件下的观察不能直接确定成因。请固定其他条件，每次只改变一个变量，并保留失败记录。'
        : 'Conditions differ. Change one variable at a time and keep negative results.'
  return [inputs[0].conditions && '[1] ' + inputs[0].conditions, source, ...reports, note]
    .filter(Boolean)
    .join('\n\n')
}

export async function readAnswer(db: DB, id: string) {
  const answer = await db.one('SELECT * FROM visible_answers WHERE id=$1', [id])
  check(answer, 404, 'Public answer unavailable')
  return answer
}

export async function withdrawAnswer(db: DB, id: string, owner: string, admin: boolean) {
  return db.tx(async (t) => {
    const row = await t.one(
      `UPDATE public_answers SET status='withdrawn',body=NULL
      WHERE id=$1 AND (requester=$2 OR $3) AND status IN ('published','running') RETURNING question`,
      [id, owner, admin],
    )
    check(row, 404, 'Public answer unavailable')
    await audit(t, owner, 'withdraw-answer', id)
    return { ok: true }
  })
}

export async function answerQuestion(
  db: DB,
  config: Runtime,
  owner: string,
  data: Request,
  key?: string,
) {
  const job = await db.tx(async (t) => {
    let run: { inputs: Input[]; debit: string } | undefined
    const id = await once(t, owner, key, data, async () => {
      const inputs = await context(t, data)
      const fingerprint = digest(inputs)
      const sources: Source[] = inputs.map(({ text: _, ...s }) => s)
      // A timed-out worker cannot write over its successor. Its reservation stays counted.
      await t.rows(
        `UPDATE public_answers SET status='failed'
        WHERE fingerprint=$1 AND status='running' AND created_at<now()-interval '3 minutes'`,
        [fingerprint],
      )
      const candidate = uid()
      const inserted = await t.one(
        `INSERT INTO public_answers(id,question,version,requester,fingerprint,sources,status)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,'running') ON CONFLICT DO NOTHING RETURNING id`,
        [candidate, data.questionId, data.version, owner, fingerprint, JSON.stringify(sources)],
      )
      if (!inserted) {
        const existing = await t.one(
          "SELECT id FROM public_answers WHERE fingerprint=$1 AND status='published'",
          [fingerprint],
        )
        check(existing, 409, 'Answer in progress. Refresh the question.')
        return existing.id
      }
      // Count new generations, including unsuccessful calls. Cache hits are free.
      // Serialize requests from the same member even across different IPs.
      if (!config.demo) {
        await t.rows('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [owner])
        const recent = await t.one(
          `SELECT count(*)::int AS n FROM public_answers
           WHERE requester=$1 AND created_at >= now()-interval '1 minute'`,
          [owner],
        )
        check(recent && recent.n <= 10, 429, 'Too many public answers. Wait a minute.')
      }
      const debit = await reserveAnswer(t, config, candidate)
      check(debit, 429, 'Public answer budget exhausted')
      run = { inputs, debit }
      return candidate
    })
    return { id, run }
  })
  if (!job.run) {
    const answer = await db.one('SELECT * FROM visible_answers WHERE id=$1', [job.id])
    check(answer, 409, 'Answer in progress or unavailable')
    return { answer, reused: true }
  }

  const { inputs, debit } = job.run
  let result: { answer: string; cost?: number } | undefined
  try {
    result = config.demo
      ? { answer: demoReply(inputs), cost: 0 }
      : await publicReply(
          config.publicKey,
          compact(inputs[0].title, 180),
          inputs.map(({ text }, i) => ({ index: i + 1, text })),
        )
  } catch (error) {
    // Fail closed. A failed call may have been billed and no raw response may be delivered.
    if (error instanceof UnsentRequest) result = { answer: '', cost: 0 }
  }
  const text = result?.answer.trim() || ''
  const refs = [...text.matchAll(/\[(\d+)\]/gu)]
  const valid =
    text.length <= 5000 &&
    refs.length &&
    refs.every((r) => !r[1].startsWith('0') && Number(r[1]) <= inputs.length) &&
    !unsafeSummary({ title: '', summary: text }) &&
    !/https?:\/\//i.test(text)
  const answer = await db.tx(async (t) => {
    await settleAnswer(t, debit, result?.cost)
    const authorized = await t.one('SELECT id FROM users WHERE id=$1 AND NOT banned FOR SHARE', [
      owner,
    ])
    if (valid && authorized) {
      // Lock in the same order as withdrawal. A practice can disappear without
      // changing the question or method version. The view checks every input.
      await t.rows('SELECT id FROM practices WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE', [
        inputs.filter((s) => s.type === 'practice').map((s) => s.id),
      ])
      await t.rows('SELECT id FROM items WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE', [
        inputs.filter((s) => s.type !== 'practice').map((s) => s.id),
      ])
      await t.rows(
        "UPDATE public_answers SET status='published',body=$2 WHERE id=$1 AND status='running'",
        [job.id, text],
      )
      const visible = await t.one('SELECT * FROM visible_answers WHERE id=$1', [job.id])
      if (visible) {
        await audit(t, 'symbia', 'public-answer', job.id)
        await notify(t, data.questionId, '社区助手已公开解答 · Public answer available')
        return visible
      }
    }
    await t.rows(
      "UPDATE public_answers SET status='failed',body=NULL WHERE id=$1 AND status!='withdrawn'",
      [job.id],
    )
    return null
  })
  check(valid, 502, 'Public answer could not be verified')
  check(answer, 409, 'Sources changed or request cancelled')
  return { answer, reused: false }
}
