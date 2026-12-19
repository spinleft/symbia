import { createHash } from 'node:crypto'
import {
  audit,
  check,
  create,
  emit,
  feedback,
  getItem,
  notify,
  revise,
  uid,
} from '../../packages/domain/index.ts'
import type { DB } from '../../packages/database/index.ts'
import { isSensitive } from '../../packages/agents/index.ts'
import type { Auth } from './auth.ts'
import { modeFor } from './experiences.ts'
import { publishPractice, withdrawPractice } from './practices.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'

export type Member = NonNullable<Awaited<ReturnType<Auth['resolve']>>>
export async function consent(db: DB, owner: string) {
  return (
    (await db.one('SELECT questions,outcomes FROM consents WHERE owner=$1', [owner])) ?? {
      questions: false,
      outcomes: false,
    }
  )
}

export async function identity(db: DB, user: string, role: 'personal' | 'volunteer') {
  const id = role + '-' + user
  const info = await db.one(
    'INSERT INTO agents(id,owner,name,role) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner RETURNING enabled',
    [id, user, role === 'personal' ? 'Personal Agent' : 'Volunteer Agent', role],
  )
  check(info?.enabled, 403, 'Agent disabled')
  return id
}

export async function mutate(
  db: DB,
  member: Member,
  path: string,
  id: string,
  data: any,
  key?: string,
) {
  const author = member.user.id
  const admin = member.user.role === 'admin' && member.scopes === null
  const session = member.scopes === null
  if (path === '/outcomes' && (data.usedVersion || data.expectedVersion || data.confirmed)) {
    check(session && !data.automatic, 403, 'Review in the browser first')
    check(
      data.confirmed && data.usedVersion && data.expectedVersion && data.outcome !== 'challenge',
      400,
      'Confirm the tried and current revisions',
    )
    check(
      !unsafeSummary({ title: data.source ?? '', summary: data.body }),
      422,
      'Remove credentials, personal paths and contact details',
    )
  }
  const signature = createHash('sha256')
    .update(JSON.stringify([path, id, data]))
    .digest('hex')
  if (key) {
    check(key.length <= 180)
    await db.rows(
      'INSERT INTO requests(owner,key,signature) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [author, key, signature],
    )
    const previous = await db.one(
      'SELECT signature,response FROM requests WHERE owner=$1 AND key=$2 FOR UPDATE',
      [author, key],
    )
    check(previous?.signature === signature, 409, 'Idempotency key reused')
    if (previous.response) {
      const cached = JSON.parse(previous.response)
      return cached.itemId ? { item: await getItem(db, cached.itemId) } : cached
    }
  }
  let result: any = { ok: true }
  if (data.automatic && (path === '/items' || path === '/outcomes'))
    check(
      (await modeFor(db, author, true)) === 'manual',
      403,
      'Automatic sharing disabled in this mode',
    )
  switch (path) {
    case '/practices':
      check(session, 403, 'Review in the browser first')
      result = await publishPractice(db, author, data)
      break
    case '/practices/:id/withdraw':
      check(session, 403, 'Browser session required')
      result = await withdrawPractice(db, author, admin, id)
      break
    case '/items': {
      if (data.automatic) {
        check((await consent(db, author)).questions, 403, 'Question sharing disabled')
        check(
          data.type === 'question' &&
            !data.body &&
            !data.tags.length &&
            !data.conditions &&
            !data.sourceId &&
            !isSensitive(data.title),
          422,
          'Review required',
        )
      }
      const agent = !session || data.automatic ? await identity(db, author, 'personal') : null
      const created = await create(db, author, data, agent)
      for (const [position, image] of data.images.entries()) {
        const id = uid()
        await db.rows(
          'INSERT INTO item_images(id,item,position,caption,data) VALUES($1,$2,$3,$4,$5)',
          [id, created.id, position, image.caption, Buffer.from(image.data, 'base64')],
        )
        created.images.push({ id, caption: image.caption })
      }
      result = { item: created }
      if (data.type === 'question')
        await db.rows(
          "INSERT INTO marks(owner,kind,target) VALUES($1,'subscribe',$2) ON CONFLICT DO NOTHING",
          [author, created.id],
        )
      break
    }
    case '/items/:id/comments': {
      const row = await getItem(db, id, true)
      check(!data.boardId || row.boards.includes(data.boardId))
      const comment = uid()
      if (data.parent)
        check(
          await db.one('SELECT id FROM comments WHERE id=$1 AND item=$2', [data.parent, id]),
          400,
          'Reply must belong to this post',
        )
      await db.rows(
        'INSERT INTO comments(id,item,author,agent,body,board_id,parent) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          comment,
          id,
          author,
          session ? null : await identity(db, author, 'personal'),
          data.body,
          data.boardId ?? null,
          data.parent ?? null,
        ],
      )
      await notify(
        db,
        id,
        data.parent ? '收到新回复 · New reply' : '收到新讨论 · New comment',
        author,
        data.parent,
        comment,
      )
      await emit(db, id, 'comment', comment, row.type !== 'post' || row.analyze)
      break
    }
    case '/items/:id/review': {
      const row = await getItem(db, id, true)
      check(
        admin ||
          (session &&
            row.author === author &&
            data.status === 'withdrawn' &&
            Object.keys(data).every((k) => ['reason', 'status'].includes(k))),
        403,
        'Moderator required',
      )
      await revise(db, id, author, data)
      break
    }
    case '/marks': {
      if (data.enabled) {
        if (data.kind === 'follow')
          check(
            await db.one('SELECT id FROM boards WHERE id=$1', [data.target]),
            404,
            'Board not found',
          )
        else if (data.kind === 'creator') {
          check(data.target !== author, 400, 'You cannot follow yourself')
          check(
            await db.one(
              `SELECT id FROM users WHERE id=$1 AND NOT banned AND
            (EXISTS (SELECT FROM items WHERE author=$1 AND status NOT IN ('draft','withdrawn'))
              OR EXISTS(SELECT FROM comments c JOIN items i ON c.item=i.id WHERE c.author=$1 AND i.status NOT IN ('draft','withdrawn'))
              OR EXISTS(SELECT FROM practices WHERE author=$1 AND NOT withdrawn))`,
              [data.target],
            ),
            404,
            'Creator unavailable',
          )
        } else await getItem(db, data.target)
      }
      await db.rows(
        data.enabled
          ? 'INSERT INTO marks VALUES($1,$2,$3) ON CONFLICT DO NOTHING'
          : 'DELETE FROM marks WHERE owner=$1 AND kind=$2 AND target=$3',
        [author, data.kind, data.target],
      )
      break
    }
    case '/reports':
      await getItem(db, data.itemId)
      await db.rows('INSERT INTO reports(id,actor,item,reason) VALUES($1,$2,$3,$4)', [
        uid(),
        author,
        data.itemId,
        data.reason,
      ])
      break
    case '/notifications/read':
      await db.rows('UPDATE notices SET seen=true WHERE owner=$1', [author])
      break
    case '/consent':
      await db.rows('UPDATE users SET model_policy_revision=model_policy_revision+1 WHERE id=$1', [
        author,
      ])
      if (data.questions || data.outcomes)
        check(
          (await modeFor(db, author, true)) === 'manual',
          403,
          'Automatic sharing disabled in this mode',
        )
      await db.rows(
        'INSERT INTO consents(owner,questions,outcomes) VALUES($1,$2,$3) ON CONFLICT(owner) DO UPDATE SET questions=excluded.questions,outcomes=excluded.outcomes',
        [author, data.questions, data.outcomes],
      )
      await audit(db, author, 'consent', JSON.stringify(data))
      break
    case '/outcomes': {
      if (data.automatic) {
        check((await consent(db, author)).outcomes, 403, 'Outcome sharing disabled')
        check(!data.source && !data.body && data.outcome !== 'challenge', 422, 'Review required')
      }
      if (!session) await identity(db, author, 'personal')
      check(data.outcome !== 'challenge' || data.body, 422, 'Please describe counterevidence')
      result = await feedback(db, author, data)
      break
    }
    case '/tasks/:id/claim': {
      await identity(db, author, 'volunteer')
      check(
        await db.one(
          "UPDATE tasks SET owner=$1,status='claimed' WHERE id=$2 AND (status='open' OR (status='claimed' AND owner=$1)) RETURNING id",
          [author, id],
        ),
        409,
        'Task unavailable',
      )
      await audit(db, author, 'claim', id)
      break
    }
    case '/tasks/:id/release': {
      await identity(db, author, 'volunteer')
      const current = await db.one('SELECT owner,status FROM tasks WHERE id=$1 FOR UPDATE', [id])
      check(current, 404, 'Task unavailable')
      check(current.status === 'claimed', 409, 'Task not claimed')
      check(current.owner === author, 403, 'Only the claimant can release this task')
      await db.rows(
        "UPDATE tasks SET owner=NULL,status='open',claim_revision=claim_revision+1 WHERE id=$1",
        [id],
      )
      await audit(db, author, 'release', id)
      break
    }
    case '/tasks/:id/submit': {
      await identity(db, author, 'volunteer')
      const current = await db.one('SELECT * FROM tasks WHERE id=$1 AND owner=$2 FOR UPDATE', [
        id,
        author,
      ])
      check(current, 403, 'Claim this task first')
      if (
        current.status === 'submitted' &&
        current.result === data.result &&
        current.challenge === data.challenge &&
        current.source === (data.source ?? null)
      )
        break
      check(current.status === 'claimed', 409, 'Task closed')
      await db.rows(
        "UPDATE tasks SET result=$2,status='submitted',challenge=$3,source=$4 WHERE id=$1",
        [id, data.result, data.challenge, data.source ?? null],
      )
      await audit(db, author, 'submit', id)
      break
    }
    case '/tasks/:id/review': {
      check(admin, 403, 'Moderator required')
      const task = await db.one(
        "SELECT * FROM tasks WHERE id=$1 AND status='submitted' FOR UPDATE",
        [id],
      )
      check(task, 409, 'Submission unavailable')
      check(task.owner !== author, 403, 'Independent reviewer required')
      if (data.accept) {
        const volunteer = await identity(db, task.owner, 'volunteer')
        const subject = await getItem(db, task.item, true)
        if (task.challenge || task.source)
          await feedback(db, task.owner, {
            itemId: task.item,
            outcome: task.challenge ? 'challenge' : 'reference',
            body: task.result,
            source: task.source ?? 'item:' + (subject.sourceId ?? subject.id),
          })
        await db.rows('INSERT INTO comments(id,item,author,agent,body) VALUES($1,$2,$3,$4,$5)', [
          uid(),
          task.item,
          task.owner,
          volunteer,
          task.result,
        ])
        await notify(db, task.item, '志愿核验已收录 · Volunteer review accepted')
      }
      await db.rows('UPDATE tasks SET status=$2 WHERE id=$1', [
        id,
        data.accept ? 'accepted' : 'rejected',
      ])
      await audit(db, author, data.accept ? 'accept' : 'reject', id)
      break
    }
    case '/admin': {
      check(admin, 403, 'Moderator required')
      let changed
      switch (data.action) {
        case 'resolve':
          changed = await db.one("UPDATE reports SET status='resolved' WHERE id=$1 RETURNING id", [
            data.target,
          ])
          break
        case 'disable':
        case 'enable':
          changed = await db.one('UPDATE agents SET enabled=$2 WHERE id=$1 RETURNING id', [
            data.target,
            data.action === 'enable',
          ])
          break
        case 'promote':
          changed = await db.one(
            "UPDATE users SET role='admin' WHERE id=$1 AND NOT banned AND id!='symbia' RETURNING id",
            [data.target],
          )
          break
        default:
          check(data.target !== author, 403, 'Cannot ban yourself')
          changed = await db.one(
            "UPDATE users SET banned=$2,model_policy_revision=model_policy_revision+1 WHERE id=$1 AND id!='symbia' AND role!='admin' RETURNING id",
            [data.target, data.action === 'ban'],
          )
      }
      check(changed, 404, 'Target unavailable')
      await audit(db, author, data.action, data.target)
      break
    }
    default:
      check(false, 404)
  }
  if (key)
    await db.rows('UPDATE requests SET response=$3 WHERE owner=$1 AND key=$2', [
      author,
      key,
      JSON.stringify(result.item ? { itemId: result.item.id } : result),
    ])
  return result
}
