import { randomUUID } from 'node:crypto'
import { terms, type DB } from '../database/index.ts'
import type { Contribution } from '../protocol/index.ts'

export const uid = () => randomUUID()
export class Problem extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg)
  }
}
export function check(value: unknown, status = 400, message = 'Invalid request'): asserts value {
  if (!value) throw new Problem(status, message)
}

const projection = `SELECT i.id,i.title,i.type,i.body,i.status,i.kind,i.author,i.agent,i.conditions,i.source_id AS "sourceId",
 i.tags,i.version,i.created_at AS "createdAt",i.updated_at AS "updatedAt",
 ARRAY(SELECT board FROM placements WHERE item=i.id ORDER BY board) AS boards,
 (SELECT count(*)::int FROM comments WHERE item=i.id) AS comments,
 (SELECT count(*)::int FROM marks WHERE target=i.id AND kind='bookmark') AS bookmarks,
 (SELECT count(distinct source)::int FROM evidence WHERE item=i.id) AS evidence,
 (SELECT count(*)::int FROM demands WHERE item=i.id) AS demands
 FROM items i WHERE i.status NOT IN ('withdrawn','draft')`
export async function getItems(db: DB, ids?: string[]) {
  if (ids?.length === 0) return []
  return db.rows(
    projection +
      (ids
        ? ' AND i.id=ANY($1::text[]) ORDER BY array_position($1::text[],i.id)'
        : ' ORDER BY i.created_at DESC LIMIT 150'),
    ids ? [ids] : [],
  )
}
export async function getItem(db: DB, id: string, lock = false) {
  if (lock) await db.rows('SELECT id FROM items WHERE id=$1 FOR UPDATE', [id])
  const found = (await getItems(db, [id]))[0]
  check(found, 404, 'Content unavailable')
  return found
}
export async function detail(db: DB, id: string) {
  const item = await getItem(db, id)
  const comments = await db.rows(
    'SELECT id,body,author,agent,board_id AS "boardId",created_at AS "createdAt" FROM comments WHERE item=$1 ORDER BY created_at',
    [id],
  )
  const evidence = await db.rows(
    'SELECT id,author,source,outcome,body,created_at AS "createdAt" FROM evidence WHERE item=$1 ORDER BY created_at DESC',
    [id],
  )
  const revisions = await db.rows(
    'SELECT version,title,body,conditions,reason,status,actor,created_at AS "createdAt" FROM revisions WHERE item=$1 ORDER BY version DESC',
    [id],
  )
  const related = await db.rows(
    projection +
      ` AND i.id <> $1 AND (i.id=$2 OR i.source_id=$1 OR i.source_id=$2 OR i.tags && $3::text[] OR
 (i.type='question' AND EXISTS(SELECT FROM placements WHERE item=i.id AND board=ANY($4::text[])))) ORDER BY (i.source_id=$1) DESC,i.updated_at DESC LIMIT 16`,
    [id, item.sourceId, item.tags, item.boards],
  )
  const source = item.sourceId ? ((await getItems(db, [item.sourceId]))[0] ?? null) : null
  return { item, comments, evidence, revisions, related, source }
}
export async function audit(db: DB, actor: string, action: string, target: string) {
  await db.rows('INSERT INTO audit(actor,action,target) VALUES($1,$2,$3)', [actor, action, target])
}
export async function notify(db: DB, id: string, text: string) {
  await db.rows(
    `INSERT INTO notices(id,owner,item,message)
 SELECT gen_random_uuid()::text,owner,$1,$2 FROM (SELECT DISTINCT owner FROM marks WHERE kind='subscribe' AND
 (target=$1 OR target=(SELECT source_id FROM items WHERE id=$1) OR target IN (SELECT id FROM items WHERE source_id=$1))) users`,
    [id, text],
  )
}
export async function emit(db: DB, id: string, kind: string, eventId: string = uid(), queue = true) {
  if (queue)
    await db.rows('INSERT INTO events(id,item,kind) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [
      eventId,
      id,
      kind,
    ])
  await db.rows(
    `INSERT INTO board_messages(event_id,board,item,kind) SELECT $1,board,item,$3 FROM placements WHERE item=$2 ON CONFLICT DO NOTHING`,
    [eventId, id, kind],
  )
}
async function snapshot(db: DB, id: string, actor: string, reason: string) {
  await db.rows(
    `INSERT INTO revisions(item,version,title,body,conditions,status,actor,reason)
 SELECT id,version,title,body,conditions,status,$2,$3 FROM items WHERE id=$1`,
    [id, actor, reason],
  )
}
export async function place(db: DB, id: string, boards: string[], replace = false) {
  const unique = [...new Set(boards)]
  const valid = await db.rows('SELECT id FROM boards WHERE id=ANY($1::text[])', [unique])
  check(unique.length > 0 && unique.length === valid.length, 400, 'Unknown board')
  if (replace) await db.rows('DELETE FROM placements WHERE item=$1', [id])
  await db.rows(
    'INSERT INTO placements(item,board) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',
    [id, unique],
  )
}
const comparable = (t: string) =>
  t
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '')
export function similar(a: string, b: string) {
  if (comparable(a) === comparable(b)) return true
  const tokens = new Set(terms(a)),
    other = new Set(terms(b))
  const overlap = [...tokens].filter((t) => other.has(t)).length
  return (
    overlap >= 4 &&
    overlap / new Set([...tokens, ...other]).size >= 0.85 &&
    !/[没不无非]|\b(not|no)\b/i.test(a + ' ' + b)
  )
}
export async function create(
  db: DB,
  author: string,
  c: Contribution,
  agent: string | null = null,
  enqueue = true,
  forcedId?: string,
) {
  check(c.type === 'question' || c.body, 400, 'Content is required')
  if (c.sourceId) await getItem(db, c.sourceId)
  if (c.type === 'question') {
    // A short lock serialises competing questions with similar (not identical) text.
    await db.rows('SELECT id FROM boards ORDER BY id LIMIT 1 FOR UPDATE')
    const questions = await db.rows(
      "SELECT id,title FROM items WHERE type='question' AND status='open' ORDER BY created_at DESC LIMIT 500",
    )
    const match = questions.find((q) => similar(q.title, c.title))
    if (match) {
      const demand = await db.one(
        'INSERT INTO demands(item,author,details) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING author',
        [match.id, author, c.body],
      )
      await place(db, match.id, c.boards)
      if (demand && c.body)
        await db.rows('INSERT INTO comments(id,item,author,agent,body) VALUES($1,$2,$3,$4,$5)', [
          uid(),
          match.id,
          author,
          agent,
          c.body,
        ])
      if (demand) await emit(db, match.id, 'question', uid(), enqueue)
      return getItem(db, match.id)
    }
  }
  const id = forcedId ?? uid()
  const status = c.type === 'knowledge' ? 'candidate' : c.type === 'question' ? 'open' : 'published'
  await db.rows(
    `INSERT INTO items(id,type,title,body,author,agent,status,kind,conditions,source_id,tags)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      id,
      c.type,
      c.title,
      c.body,
      author,
      agent,
      status,
      c.kind,
      c.conditions,
      c.sourceId ?? null,
      [...new Set(c.tags)],
    ],
  )
  await place(db, id, c.boards)
  if (c.type === 'question')
    await db.rows('INSERT INTO demands(item,author,details) VALUES($1,$2,$3)', [id, author, c.body])
  await snapshot(db, id, agent ?? author, '初次发布 / Published')
  await audit(db, agent ?? author, 'create:' + c.type, id)
  await emit(db, id, c.type, 'created:' + id, enqueue)
  if (c.sourceId) await notify(db, c.sourceId, '新增关联内容 · New related contribution')
  return getItem(db, id)
}
export async function revise(
  db: DB,
  id: string,
  actor: string,
  change: {
    status: string
    reason: string
    title?: string
    body?: string
    conditions?: string
    boards?: string[]
  },
  queue = true,
) {
  const prev = await getItem(db, id, true)
  if (change.boards) await place(db, id, change.boards, true)
  await db.rows(
    `UPDATE items SET title=$2,body=$3,conditions=$4,status=$5,version=version+1,updated_at=now() WHERE id=$1`,
    [
      id,
      change.title ?? prev.title,
      change.body ?? prev.body,
      change.conditions ?? prev.conditions,
      change.status,
    ],
  )
  await snapshot(db, id, actor, change.reason)
  await audit(db, actor, 'review:' + change.status, id)
  await emit(db, id, 'correction', uid(), queue && change.status !== 'withdrawn')
  await notify(db, id, '内容已修订 · Revision ' + (prev.version + 1))
  if (change.status === 'withdrawn') {
    await db.rows(
      "UPDATE events SET status='cancelled' WHERE item=$1 AND status IN ('pending','running')",
      [id],
    )
    await db.rows(
      "UPDATE tasks SET status='rejected' WHERE item=$1 AND status NOT IN ('accepted','rejected')",
      [id],
    )
    // Hide machine summaries with a withdrawn sole source, and flag human derivatives.
    const children = await db.rows(
      "SELECT id,agent FROM items WHERE source_id=$1 AND status!='withdrawn' AND (status!='disputed' OR agent IN ('curator','reviewer'))",
      [id],
    )
    for (const child of children)
      await revise(
        db,
        child.id,
        actor,
        {
          status: child.agent === 'curator' || child.agent === 'reviewer' ? 'withdrawn' : 'disputed',
          reason: '来源撤回 / Source withdrawn',
        },
        false,
      )
  }
}
export async function offerTask(
  db: DB,
  id: string,
  title = '核对原始证据与适用条件 · Review evidence and scope',
) {
  const task = await db.one(
    'INSERT INTO tasks(id,item,title) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',
    [uid(), id, title],
  )
  if (task) await emit(db, id, 'request', task.id, false)
}
export function originKey(source: string | undefined, author: string) {
  if (!source?.trim()) return 'self:' + author
  try {
    const url = new URL(source)
    check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
    url.hash = ''
    for (const key of [...url.searchParams.keys()])
      if (/^utm_|^(fbclid|gclid)$/.test(key)) url.searchParams.delete(key)
    url.searchParams.sort()
    return url.toString()
  } catch {
    check(!source.includes('://'), 400, 'Invalid source URL')
    return source.trim().normalize('NFKC').toLowerCase()
  }
}
export async function feedback(
  db: DB,
  author: string,
  data: { itemId: string; source?: string; outcome: string; body: string },
) {
  const current = await getItem(db, data.itemId, true)
  const source = originKey(data.source, author)
  const id = uid()
  const inserted = await db.one(
    `INSERT INTO evidence(id,item,author,source,outcome,body)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
    [id, current.id, author, source, data.outcome, data.body],
  )
  if (!inserted) return { ok: true, duplicate: true }
  await emit(db, current.id, 'evidence', id)
  if (data.outcome === 'challenge' || data.outcome === 'failure') {
    if (current.status !== 'disputed' && current.type === 'knowledge')
      await revise(
        db,
        current.id,
        author,
        { status: 'disputed', reason: '收到反例，等待复核 / Counterevidence received' },
        false,
      )
    await offerTask(db, current.id, '复核反例并提出修订 · Reconcile counterevidence v' + current.version)
  }
  await notify(db, current.id, '收到新的使用反馈 · New outcome')
  await audit(db, author, 'outcome:' + data.outcome, current.id)
  return { ok: true }
}
export const tasksSQL = `SELECT t.id,t.item AS "itemId",t.title,t.status,t.owner,
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.result END AS result,t.created_at AS "createdAt",
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.challenge END AS challenge,
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.source END AS source
 FROM tasks t JOIN items i ON i.id=t.item WHERE i.status NOT IN ('draft','withdrawn')`
