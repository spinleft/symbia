import { randomUUID } from 'node:crypto'
import { terms, type DB } from '../database/index.ts'
import type { Contribution } from '../protocol/index.ts'
import { practicesFor, reportSummary } from './practices.ts'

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

const projection = `SELECT i.id,i.title,i.type,i.body,i.status,CASE WHEN i.type='knowledge' THEN i.kind ELSE i.type END AS kind,i.author,i.agent,i.conditions,i.source_id AS "sourceId",
 i.tags,i.version,i.invite,i.analyze_post AS analyze,i.created_at AS "createdAt",i.updated_at AS "updatedAt",
 COALESCE((SELECT json_agg(json_build_object('id',im.id,'caption',im.caption) ORDER BY im.position)
    FROM item_images im WHERE im.item=i.id),'[]'::json) AS images,
 ${reportSummary},
 (SELECT count(*)::int FROM marks WHERE target=i.id AND kind='like') AS likes,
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
    'SELECT id,body,author,agent,parent,board_id AS "boardId",created_at AS "createdAt" FROM comments WHERE item=$1 ORDER BY created_at,id',
    [id],
  )
  const evidence = await db.rows(
    `SELECT id,author,source,outcome,body,created_at AS "createdAt",
       used_version AS "usedVersion",linked_version AS "linkedVersion"
     FROM evidence WHERE item=$1 ORDER BY created_at DESC`,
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
  const practices = await practicesFor(db, id)
  return { item, comments, evidence, practices, revisions, related, source }
}
export async function audit(db: DB, actor: string, action: string, target: string) {
  await db.rows('INSERT INTO audit(actor,action,target) VALUES($1,$2,$3)', [actor, action, target])
}
export async function notify(
  db: DB,
  id: string,
  text: string,
  actor?: string,
  replyTo?: string,
  comment?: string,
) {
  await db.rows(
    `INSERT INTO notices(id,owner,item,message,comment_id)
 SELECT gen_random_uuid()::text,owner,$1,$2,$5 FROM (
   SELECT owner FROM marks WHERE kind='subscribe' AND
   (target=$1 OR target=(SELECT source_id FROM items WHERE id=$1) OR target IN (SELECT id FROM items WHERE source_id=$1))
   UNION SELECT author FROM items WHERE id=$1 AND $3::text IS NOT NULL
   UNION SELECT author FROM comments WHERE id=$4 AND item=$1
 ) recipients WHERE owner IS DISTINCT FROM $3::text`,
    [id, text, actor ?? null, replyTo ?? null, comment ?? null],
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
  requireNewQuestion = false,
) {
  check(c.type === 'question' || c.body, 400, 'Content is required')
  check(
    c.type === 'post' || (!c.invite && !c.analyze && !c.images.length),
    400,
    'Only posts take images and invitations',
  )
  check(
    c.type !== 'question' || !c.practiceIds.length,
    400,
    'Link a shared record to an existing question instead',
  )
  if (c.sourceId) await getItem(db, c.sourceId)
  if (c.type === 'question') {
    // A short lock serialises competing questions with similar (not identical) text.
    await db.rows('SELECT id FROM boards ORDER BY id LIMIT 1 FOR UPDATE')
    const questions = await db.rows(
      "SELECT id,title FROM items WHERE type='question' AND status='open' ORDER BY created_at DESC LIMIT 500",
    )
    const match = questions.find((q) => similar(q.title, c.title))
    if (match) {
      check(!requireNewQuestion, 409, 'Similar question exists. Review the existing question first.')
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
    `INSERT INTO items(id,type,title,body,author,agent,status,kind,conditions,source_id,tags,invite,analyze_post)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      c.type,
      c.title,
      c.body,
      author,
      agent,
      status,
      c.type === 'knowledge' ? c.kind : c.type,
      c.conditions,
      c.sourceId ?? null,
      [...new Set(c.tags)],
      c.invite,
      c.analyze,
    ],
  )
  await place(db, id, c.boards)
  let contrary = false
  for (const practice of [...new Set(c.practiceIds)].sort()) {
    const shared = await db.one(
      "SELECT id,entry->>'outcome' AS outcome FROM practices WHERE id=$1 AND NOT withdrawn FOR UPDATE",
      [practice],
    )
    check(shared, 404, 'Public experience unavailable')
    if (shared.outcome === 'failure') contrary = true
    await db.rows('INSERT INTO practice_links(practice,item,version) VALUES($1,$2,1)', [practice, id])
  }
  if (c.type === 'post' && !agent)
    await db.rows(
      `INSERT INTO notices(id,owner,item,message) SELECT gen_random_uuid()::text,owner,$1,$2
     FROM marks WHERE target=$3 AND kind='creator' AND owner<>$3`,
      [id, '关注的作者发布了新帖 · New post from a creator you follow', author],
    )
  if (c.type === 'question')
    await db.rows('INSERT INTO demands(item,author,details) VALUES($1,$2,$3)', [id, author, c.body])
  await snapshot(db, id, agent ?? author, '初次发布 / Published')
  await audit(db, agent ?? author, 'create:' + c.type, id)
  await emit(db, id, c.type, 'created:' + id, enqueue && (c.type !== 'post' || c.analyze))
  if (contrary && c.type === 'knowledge')
    await reviewOutcome(db, await getItem(db, id), author, 'failure')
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
  await emit(
    db,
    id,
    'correction',
    uid(),
    queue && change.status !== 'withdrawn' && (prev.type !== 'post' || prev.analyze),
  )
  await notify(db, id, '内容已修订 · Revision ' + (prev.version + 1))
  if (change.status === 'withdrawn') {
    await db.rows('DELETE FROM item_images WHERE item=$1', [id])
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
// The caller locks the target item before validating the public review. The
// user may have tried an older revision, but must see the current one as well.
export async function checkTrialVersion(
  db: DB,
  current: { id: string; version: number },
  usedVersion: number,
  expectedVersion: number | undefined,
) {
  check(current.version === expectedVersion, 409, 'Content changed. Review the current revision.')
  check(
    await db.one(
      "SELECT version FROM revisions WHERE item=$1 AND version=$2 AND status NOT IN ('draft','withdrawn')",
      [current.id, usedVersion],
    ),
    400,
    'Invalid trial revision',
  )
}
export async function feedback(
  db: DB,
  author: string,
  data: {
    itemId: string
    source?: string
    outcome: string
    body: string
    usedVersion?: number
    expectedVersion?: number
  },
) {
  const current = await getItem(db, data.itemId, true)
  if (data.usedVersion) await checkTrialVersion(db, current, data.usedVersion, data.expectedVersion)
  const source = originKey(data.source, author)
  check(!data.source || !/^self:/i.test(source), 400, 'Reserved source')
  const id = uid()
  const inserted = await db.one(
    `INSERT INTO evidence(id,item,author,source,outcome,body,used_version,linked_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [id, current.id, author, source, data.outcome, data.body, data.usedVersion ?? null, current.version],
  )
  if (!inserted) return { ok: true, duplicate: true }
  await emit(db, current.id, 'evidence', id, current.type !== 'post' || current.analyze)
  await reviewOutcome(db, current, author, data.outcome, data.usedVersion)
  await audit(db, author, 'outcome:' + data.outcome, current.id)
  return { ok: true, id }
}
export async function reviewOutcome(
  db: DB,
  current: { id: string; status: string; type: string; version: number },
  author: string,
  outcome: string,
  usedVersion = current.version,
) {
  if (outcome === 'challenge' || outcome === 'failure') {
    if (usedVersion === current.version && current.status !== 'disputed' && current.type === 'knowledge')
      await revise(
        db,
        current.id,
        author,
        { status: 'disputed', reason: '收到反例，等待复核 / Counterevidence received' },
        false,
      )
    await offerTask(db, current.id, '复核反例并提出修订 · Reconcile counterevidence v' + usedVersion)
  }
  await notify(db, current.id, '收到新的使用反馈 · New outcome', author)
}
export const tasksSQL = `SELECT t.id,t.item AS "itemId",t.title,t.status,t.owner,
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.result END AS result,t.created_at AS "createdAt",
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.challenge END AS challenge,
 CASE WHEN t.status='accepted' OR t.owner=$1 OR $2 THEN t.source END AS source
 FROM tasks t JOIN items i ON i.id=t.item WHERE i.status NOT IN ('draft','withdrawn')`
