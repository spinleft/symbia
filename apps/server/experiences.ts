import { createHash } from 'node:crypto'
import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import type { Experience, ExperienceMode, ExperienceQuery } from '../../packages/protocol/index.ts'
import { expanded, rankedSQL } from '../../packages/database/search.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'
import { experienceBody, noteChanged, pauseRules } from './automation-data.ts'

export async function modeFor(db: DB, owner: string, lock = false): Promise<ExperienceMode> {
  const row = await db.one(
    'SELECT experience_mode AS mode FROM users WHERE id=$1' + (lock ? ' FOR UPDATE' : ''),
    [owner],
  )
  return row?.mode ?? 'off'
}

// All writes run inside a transaction. Locking the same row as the mode
// change prevents a delayed model response from bypassing a privacy change.
export async function setMode(db: DB, owner: string, mode: ExperienceMode) {
  await db.rows(
    'UPDATE users SET experience_mode=$2,model_policy_revision=model_policy_revision+1 WHERE id=$1',
    [owner, mode],
  )
  if (mode !== 'manual') {
    await db.rows('UPDATE consents SET questions=false,outcomes=false WHERE owner=$1', [owner])
  }
  if (mode === 'off') await pauseRules(db, owner, 'privacy')
  return { mode }
}

export async function saveExperience(
  db: DB,
  owner: string,
  note: Experience,
  origin: 'manual' | 'mcp' | 'agent',
  editId?: string,
) {
  const mode = await modeFor(db, owner, true)
  check(
    mode === 'private' || (mode === 'manual' && origin === 'manual'),
    403,
    'Experience saving disabled',
  )
  check(!unsafeSummary(note), 422, 'Remove credentials, personal paths and contact details')
  const { title, summary, conditions, outcome } = note
  const details = note.details ?? {}
  const fields: unknown[] = [title, summary, conditions, outcome]
  if (Object.keys(details).length) fields.push(details)
  const fingerprint = createHash('sha256').update(JSON.stringify(fields)).digest('hex')
  if (editId) {
    const existing = await db.one('SELECT id FROM experiences WHERE owner=$1 AND fingerprint=$2', [
      owner,
      fingerprint,
    ])
    check(!existing || existing.id === editId, 409, 'Experience already exists')
    if (existing) return { saved: true, duplicate: false }
    const before = await db.one(
      'SELECT title,summary,conditions,outcome FROM experiences WHERE owner=$1 AND id=$2',
      [owner, editId],
    )
    check(before, 404, 'Experience unavailable')
    const edited = await db.one(
      `UPDATE experiences SET title=$3,summary=$4,conditions=$5,outcome=$6,fingerprint=$7,origin='manual',details=$8::jsonb
       WHERE owner=$1 AND id=$2 RETURNING id`,
      [owner, editId, title, summary, conditions, outcome, fingerprint, JSON.stringify(details)],
    )
    check(edited, 404, 'Experience unavailable')
    // Updating private detail fields alone does not change any authorized input.
    if (before.title !== title || experienceBody(before) !== experienceBody(note))
      await noteChanged(db, owner, editId)
    return { saved: true, duplicate: false }
  }
  const added = await db.one(
    `INSERT INTO experiences(id,owner,title,summary,conditions,outcome,origin,fingerprint,details)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) ON CONFLICT(owner,fingerprint) DO NOTHING RETURNING id`,
    [
      uid(),
      owner,
      title,
      summary,
      conditions,
      outcome,
      origin,
      fingerprint,
      JSON.stringify(details),
    ],
  )
  return { saved: true, duplicate: !added }
}

// A POST search keeps private search terms out of URLs and access logs.
export async function searchExperiences(
  db: DB,
  owner: string,
  { query, conditions, alternatives, offset }: ExperienceQuery,
) {
  const limit = 20
  const ids = (
    await db.rows(
      rankedSQL(
        `SELECT id,title,created_at,conditions,
      summary || ' ' || conditions || ' ' || details::text AS document FROM experiences WHERE owner=$1`,
        2,
      ) + ' LIMIT $4 OFFSET $5',
      [owner, expanded(query, alternatives), expanded(conditions), limit + 1, offset],
    )
  ).map((r) => r.id)
  const entries = ids.length
    ? await db.rows(
        `SELECT id,title,summary,conditions,outcome,origin,details,created_at AS "createdAt"
     FROM experiences WHERE owner=$1 AND id=ANY($2::text[]) ORDER BY array_position($2::text[],id)`,
        [owner, ids],
      )
    : []
  return {
    experiences: entries.slice(0, limit),
    nextOffset: entries.length > limit ? offset + limit : null,
  }
}
