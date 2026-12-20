import { createHash } from 'node:crypto'
import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import type { AutomationSource, RuleInput } from '../../packages/protocol/automation.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'
import { lockOwner } from './account.ts'

export const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function experienceBody(note: { outcome: string; summary: string; conditions: string }) {
  const text = [note.outcome, note.summary, note.conditions].filter(Boolean).join('\n')
  return text.length > 2400 ? text.slice(0, 2399).replace(/[\uD800-\uDBFF]$/, '') + '…' : text
}

// One projection for the preview, the model and verification. Only the selected
// summary and conditions leave the database. Detailed steps require an excerpt.
export async function projectSources(t: DB, owner: string, project?: string, ids?: string[]) {
  const rows = await t.rows(
    `SELECT s.id,s.kind,s.project_id,s.expires_at,coalesce(e.title,s.title) AS title,
    s.body,e.summary,e.conditions,e.outcome
    FROM automation_sources s LEFT JOIN experiences e ON e.id=s.experience_id AND e.owner=s.owner
    WHERE s.owner=$1 AND ($2::text IS NULL OR s.project_id=$2) AND ($3::text[] IS NULL OR s.id=ANY($3))
    AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp())
    AND (s.kind!='experience' OR e.id IS NOT NULL) ORDER BY s.created_at,s.id FOR SHARE OF s`,
    [owner, project ?? null, ids ?? null],
  )
  const grouped = new Map<string, AutomationSource[]>()
  for (const row of rows) {
    const body = row.kind === 'experience' ? experienceBody(row) : row.body
    const list = grouped.get(row.project_id) ?? []
    list.push({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body,
      expiresAt: row.expires_at?.toISOString() ?? null,
    })
    grouped.set(row.project_id, list)
  }
  return grouped
}

export async function sourcesFor(t: DB, owner: string, project: string, ids?: string[]) {
  return (await projectSources(t, owner, project, ids)).get(project) ?? []
}

export function validSources(action: RuleInput['action'], sources: AutomationSource[]) {
  check(
    sources.length >= (action === 'merge' ? 2 : 1) && sources.length <= 4,
    409,
    'Check project sources',
  )
  for (const s of sources)
    check(!unsafeSummary({ title: s.title, summary: s.body }), 422, 'Remove sensitive details')
}

export async function verifyDraftSources(t: DB, owner: string, jobId: string) {
  const user = await lockOwner(t, owner)
  check(user.mode !== 'off', 403, 'Experience saving disabled')
  const job = await t.one(
    `SELECT r.project_id,j.source_ids,j.source_hash FROM automation_jobs j
    JOIN automation_rules r ON r.id=j.rule_id WHERE j.id=$1 AND j.owner=$2 FOR SHARE OF j`,
    [jobId, owner],
  )
  check(job, 404, 'Automation unavailable')
  const sources = await sourcesFor(t, owner, job.project_id, job.source_ids)
  check(hash(sources) === job.source_hash, 409, 'Project sources changed')
  return sources
}

// caller holds the owner's lock. Keep the event in the same transaction as
// the source/activation or due date. No model-generated result self-triggers.
export async function enqueue(
  t: DB,
  owner: string,
  project: string,
  trigger: 'enabled' | 'changed' | 'weekly',
  ruleId?: string,
) {
  const rules = await t.rows(
    `SELECT id,action,next_run_at FROM automation_rules WHERE owner=$1 AND project_id=$2
    AND reason IS NULL AND expires_at>clock_timestamp() AND ($3::text IS NULL OR id=$3)
    AND (action='weekly')=$4`,
    [owner, project, ruleId ?? null, trigger === 'weekly'],
  )
  if (!rules.length) return
  const sources = await sourcesFor(t, owner, project)
  const fingerprint = hash(sources)
  for (const rule of rules) {
    if (sources.length < (rule.action === 'merge' ? 2 : 1)) continue
    const event = trigger === 'weekly' ? rule.next_run_at.toISOString() : fingerprint
    // Supersede unsent snapshots without cancelling a previously reviewed draft.
    await t.rows(
      `UPDATE automation_jobs SET status='cancelled',error='sources'
       WHERE rule_id=$1 AND status='queued' AND event_key!=$2`,
      [rule.id, event],
    )
    await t.rows(
      `INSERT INTO automation_jobs(id,owner,rule_id,trigger,source_ids,source_hash,event_key)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(rule_id,event_key) DO NOTHING`,
      [uid(), owner, rule.id, trigger, sources.map((s) => s.id), fingerprint, event],
    )
  }
}

export async function noteChanged(t: DB, owner: string, id: string) {
  const affected = await t.rows(
    'SELECT id,project_id FROM automation_sources WHERE owner=$1 AND experience_id=$2',
    [owner, id],
  )
  for (const source of affected) {
    // Edits can be redactions. Drop copies of the old material, even if paused.
    await t.rows('DELETE FROM automation_jobs WHERE owner=$1 AND $2=ANY(source_ids)', [
      owner,
      source.id,
    ])
    await enqueue(t, owner, source.project_id, 'changed')
  }
}

export async function pauseRules(
  t: DB,
  owner: string,
  reason: string,
  ruleId?: string,
  connectionId?: string,
) {
  const rows = await t.rows(
    `UPDATE automation_rules SET reason=$2 WHERE owner=$1
    AND ($3::text IS NULL OR id=$3) AND ($4::text IS NULL OR connection_id=$4) RETURNING id`,
    [owner, reason, ruleId ?? null, connectionId ?? null],
  )
  if (rows.length)
    await t.rows(
      `UPDATE automation_jobs SET status='cancelled',error=$2,lease_until=NULL
    WHERE rule_id=ANY($1::text[]) AND status IN ('queued','running')`,
      [rows.map((r) => r.id), reason],
    )
}

// Local Monday at 09:00. Converting the next local date back to an instant
// separately lets PostgreSQL apply the correct offset after DST transitions.
export async function nextWeekly(t: DB, zone: string) {
  const row = await t.one(
    `WITH local_week AS (SELECT date_trunc('week',now() AT TIME ZONE $1)+interval '9 hours' AS start)
   SELECT (CASE WHEN start AT TIME ZONE $1 > now() THEN start ELSE start+interval '7 days' END)
     AT TIME ZONE $1 AS due FROM local_week`,
    [zone],
  )
  return (row!.due as Date).toISOString()
}
