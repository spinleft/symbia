import { createHash } from 'node:crypto'
import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import {
  type AttemptRecord,
  type AttemptSearch,
  type AttemptStart,
  unsafeAttempt,
} from '../../packages/protocol/attempts.ts'
import { modeFor } from './experiences.ts'

// Keep the method pinned to the revision the member actually chose. A later
// withdrawal hides the public snapshot but leaves their own observations intact.
export async function findAttempts(db: DB, owner: string, query: AttemptSearch) {
  const rows = await db.rows(
    `SELECT a.id,a.item AS "itemId",a.used_version AS "usedVersion",a.revision,a.status,
       a.conditions,a.expected,a.control,a.steps,a.outcome,
       a.created_at AS "createdAt",a.updated_at AS "updatedAt",
       i.version AS "currentVersion",COALESCE(r.title,'') AS title,
       COALESCE(r.body,'') AS "usedBody",COALESCE(r.conditions,'') AS "usedConditions"
     FROM attempts a
     LEFT JOIN items i ON i.id=a.item AND i.status NOT IN ('withdrawn','draft')
     LEFT JOIN revisions r ON r.item=i.id AND r.version=a.used_version
       AND r.status NOT IN ('withdrawn','draft')
     WHERE a.owner=$1 AND ($2::text IS NULL OR a.id=$2) AND ($3::text IS NULL OR a.item=$3)
       AND ($4::text='' OR strpos(lower(concat_ws(' ',r.title,a.conditions,a.expected,
         a.control,a.steps::text)),lower($4))>0)
     ORDER BY a.updated_at DESC,a.id LIMIT 21 OFFSET $5`,
    [owner, query.id ?? null, query.itemId ?? null, query.query, query.offset],
  )
  return { attempts: rows.slice(0, 20), nextOffset: rows.length > 20 ? query.offset + 20 : null }
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Called inside a transaction. Serialize with changes to retention mode, and
// keep replay tokens and responses entirely out of the public requests table.
export async function saveAttempt(
  db: DB,
  owner: string,
  id: string | undefined,
  input: AttemptStart | AttemptRecord,
  key?: string,
) {
  check((await modeFor(db, owner, true)) !== 'off', 403, 'Private saving disabled')
  check(!unsafeAttempt(input), 422, 'Remove credentials, personal paths and contact details')
  const signature = digest([id, input])
  if (key !== undefined) {
    check(typeof key === 'string' && key.length > 0 && key.length <= 180)
    const previous = await db.one(
      'SELECT signature,attempt,revision FROM attempt_requests WHERE owner=$1 AND key_hash=$2',
      [owner, digest(key)],
    )
    if (previous) {
      check(previous.signature === signature, 409, 'Idempotency key reused')
      check(previous.attempt, 409, 'Attempt was deleted')
      return { id: previous.attempt, revision: previous.revision }
    }
  }

  let saved
  if ('itemId' in input) {
    const target = await db.one(
      `SELECT i.id FROM items i JOIN revisions r ON r.item=i.id AND r.version=$2
       WHERE i.id=$1 AND i.status NOT IN ('draft','withdrawn')
       AND r.status NOT IN ('draft','withdrawn') FOR SHARE OF i`,
      [input.itemId, input.usedVersion],
    )
    check(target, 404, 'Method revision unavailable')
    saved = await db.one(
      `INSERT INTO attempts(id,owner,item,used_version,conditions,expected,control,steps)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id,revision`,
      [
        uid(),
        owner,
        input.itemId,
        input.usedVersion,
        input.conditions ?? '',
        input.expected ?? '',
        input.control ?? '',
        JSON.stringify(input.steps ?? []),
      ],
    )
  } else {
    const current = await db.one(
      'SELECT revision,status FROM attempts WHERE owner=$1 AND id=$2 FOR UPDATE',
      [owner, id],
    )
    check(current, 404, 'Attempt unavailable')
    check(
      current.revision === input.expectedRevision,
      409,
      'Attempt changed. Refresh before saving.',
    )
    check(Object.keys(input).length > 1, 400, 'Provide an update')
    const status =
      input.status ?? (input.outcome || current.status === 'recorded' ? 'recorded' : 'in_progress')
    check(
      current.status !== 'cancelled' && (current.status !== 'recorded' || status === 'recorded'),
      409,
      'Attempt already closed',
    )
    check(
      !input.outcome || status === 'recorded',
      400,
      'Only completed attempts can have an outcome',
    )
    saved = await db.one(
      `UPDATE attempts SET status=$3,conditions=COALESCE($4,conditions),
         expected=COALESCE($5,expected),control=COALESCE($6,control),steps=COALESCE($7::jsonb,steps),
         outcome=COALESCE($8,outcome),revision=revision+1,updated_at=now()
       WHERE owner=$1 AND id=$2 RETURNING id,revision`,
      [
        owner,
        id,
        status,
        input.conditions ?? null,
        input.expected ?? null,
        input.control ?? null,
        input.steps ? JSON.stringify(input.steps) : null,
        input.outcome ?? null,
      ],
    )
  }
  check(saved, 409, 'Attempt unavailable')
  if (key)
    await db.rows(
      'INSERT INTO attempt_requests(owner,key_hash,signature,attempt,revision) VALUES($1,$2,$3,$4,$5)',
      [owner, digest(key), signature, saved.id, saved.revision],
    )
  return saved
}
