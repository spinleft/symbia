import type { DB } from '../../packages/database/index.ts'
import {
  check,
  checkTrialVersion,
  getItem,
  notify,
  offerTask,
  originKey,
  reviewOutcome,
  uid,
} from '../../packages/domain/index.ts'
import type { PracticeInput } from '../../packages/protocol/index.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'

// A public report is made only from the reviewed payload, never by looking up
// a private ID. Links are explicit; similar wording does not establish evidence.
export async function publishPractice(db: DB, author: string, data: PracticeInput) {
  const { entry, itemIds, boards } = data
  const versions = new Map(data.versions?.map((v) => [v.itemId, v]))
  check(
    versions.size === (data.versions?.length ?? 0) &&
      [...versions.keys()].every((id) => itemIds.includes(id)),
    400,
    'Invalid trial targets',
  )
  check(
    !unsafeSummary(entry) && !unsafeSummary({ title: '', summary: data.source ?? '' }),
    422,
    'Remove credentials, personal paths and contact details',
  )
  const valid = await db.rows('SELECT id FROM boards WHERE id=ANY($1::text[])', [boards])
  check(valid.length === new Set(boards).size, 400, 'Unknown board')
  const source = originKey(data.source, author)
  check(!data.source || !/^self:/i.test(source), 400, 'Reserved source')
  const id = uid()
  await db.rows(
    'INSERT INTO practices(id,author,entry,boards,source) VALUES($1,$2,$3::jsonb,$4,$5)',
    [id, author, JSON.stringify(entry), [...new Set(boards)], source],
  )
  for (const target of [...new Set(itemIds)].sort()) {
    const item = await getItem(db, target, true)
    const trial = versions.get(target)
    if (trial) {
      await checkTrialVersion(db, item, trial.usedVersion, trial.expectedVersion)
      if (trial.evidenceId)
        check(
          await db.one(
            `SELECT id FROM evidence
             WHERE id=$1 AND item=$2 AND author=$3 AND used_version=$4 AND outcome=$5`,
            [trial.evidenceId, target, author, trial.usedVersion, entry.outcome],
          ),
          400,
          'Feedback must match the author, item, trial revision and outcome',
        )
    }
    await db.rows(
      'INSERT INTO practice_links(practice,item,version,used_version,evidence_id) VALUES($1,$2,$3,$4,$5)',
      [id, target, item.version, trial?.usedVersion ?? null, trial?.evidenceId ?? null],
    )
    if (!trial?.evidenceId) await reviewOutcome(db, item, author, entry.outcome, trial?.usedVersion)
  }
  return { id }
}

export async function withdrawPractice(db: DB, user: string, admin: boolean, id: string) {
  const row = await db.one(
    'UPDATE practices SET withdrawn=true WHERE id=$1 AND (author=$2 OR $3) AND NOT withdrawn RETURNING id',
    [id, user, admin],
  )
  check(row, 404, 'Public experience unavailable')
  const targets = await db.rows(
    `SELECT i.id,i.type,i.version FROM items i JOIN practice_links l ON i.id=l.item
    WHERE l.practice=$1 AND i.status NOT IN ('withdrawn','draft') ORDER BY i.id`,
    [id],
  )
  for (const target of targets) {
    await notify(db, target.id, '关联实践已撤回 · Linked experience withdrawn', user)
    if (target.type === 'knowledge')
      await offerTask(
        db,
        target.id,
        '复核撤回实践的影响 · Recheck withdrawn evidence v' + target.version,
      )
  }
  return { ok: true }
}
