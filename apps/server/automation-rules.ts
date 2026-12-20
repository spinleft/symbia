import type { DB } from '../../packages/database/index.ts'
import { check, uid } from '../../packages/domain/index.ts'
import type { RuleInput, SourceInput, RulePreview } from '../../packages/protocol/automation.ts'
import { unsafeSummary } from '../../packages/protocol/experience-safety.ts'
import type { Auth } from './auth.ts'
import { grantVersion } from './execution.ts'
import { connectionBudget } from './connections.ts'
import {
  enqueue,
  hash,
  nextWeekly,
  pauseRules,
  sourcesFor,
  validSources,
  verifyDraftSources,
} from './automation-data.ts'

function validExpiry(value: string) {
  const remaining = Date.parse(value) - Date.now()
  check(remaining > 0 && remaining <= 365 * 86400000, 400, 'Choose an expiry within one year')
}

export async function addSource(t: DB, owner: string, project: string, data: SourceInput) {
  check(
    await t.one('SELECT id FROM automation_projects WHERE id=$1 AND owner=$2', [project, owner]),
    404,
    'Project unavailable',
  )
  const selected = await sourcesFor(t, owner, project)
  const id = uid()
  if (data.kind === 'experience') {
    const note = await t.one('SELECT id FROM experiences WHERE owner=$1 AND id=$2 FOR SHARE', [
      owner,
      data.experienceId,
    ])
    check(note, 404, 'Experience unavailable')
    const existing = await t.one(
      'SELECT id FROM automation_sources WHERE project_id=$1 AND experience_id=$2',
      [project, note.id],
    )
    if (existing) return existing
    check(selected.length < 4, 409, 'Project source limit reached')
    await t.rows(
      `INSERT INTO automation_sources(id,owner,project_id,kind,experience_id)
        VALUES($1,$2,$3,'experience',$4)`,
      [id, owner, project, note.id],
    )
  } else {
    validExpiry(data.expiresAt)
    check(
      !unsafeSummary({ title: data.title, summary: data.body }),
      422,
      'Remove sensitive details',
    )
    const existing = await t.one(
      `SELECT id FROM automation_sources WHERE project_id=$1 AND kind=$2
      AND title=$3 AND body=$4 AND expires_at>now()`,
      [project, data.kind, data.title, data.body],
    )
    if (existing) return existing
    check(selected.length < 4, 409, 'Project source limit reached')
    await t.rows(
      `INSERT INTO automation_sources(id,owner,project_id,kind,title,body,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [id, owner, project, data.kind, data.title, data.body, data.expiresAt],
    )
  }
  await enqueue(t, owner, project, 'changed')
  return { id }
}

// Reconstruct the preview on activation. The proof binds the owner's policy,
// exact grant, cost ceiling, time, configuration and ordered source projection.
async function plan(t: DB, auth: Auth, owner: string, revision: string, data: RuleInput) {
  const { projectId, connectionId, model, action, timeZone, monthlyLimit, expiresAt } = data
  validExpiry(expiresAt)
  check(
    await t.one('SELECT id FROM automation_projects WHERE id=$1 AND owner=$2', [projectId, owner]),
    404,
    'Project unavailable',
  )
  check(
    await t.one('SELECT name FROM pg_timezone_names WHERE name=$1', [timeZone]),
    400,
    'Unknown time zone',
  )
  const grant = await auth.connections.load(t, owner, connectionId, true)
  check(grant && grant.provider.models.includes(model), 409, 'Personal connection unavailable')
  const enabled = await t.one('SELECT enabled FROM agents WHERE id=$1', ['personal-' + owner])
  check(enabled?.enabled !== false, 403, 'Agent disabled')
  const { reservation, unit } = connectionBudget(grant)
  check((data.unit ?? 'usd') === unit, 400, 'Select the connection budget unit')
  if (unit === 'tokens') {
    check(
      Number.isSafeInteger(monthlyLimit) &&
        grant.monthlyLimit !== null &&
        monthlyLimit <= grant.monthlyLimit,
      400,
      'Invalid rule Token limit',
    )
  } else check(monthlyLimit <= 10000, 400, 'Invalid rule USD limit')
  check(monthlyLimit >= reservation, 400, 'Limit below a single reservation')
  const sources = await sourcesFor(t, owner, projectId)
  validSources(action, sources)
  const nextRunAt = action === 'weekly' ? await nextWeekly(t, timeZone) : null
  if (nextRunAt)
    check(Date.parse(nextRunAt) < Date.parse(expiresAt), 400, 'Rule expires before first recap')
  const version = grantVersion(grant)
  const signature = hash([
    owner,
    revision,
    projectId,
    connectionId,
    model,
    action,
    timeZone,
    monthlyLimit,
    expiresAt,
    version,
    unit,
    grant.monthlyLimit,
    grant.revision,
    sources,
    nextRunAt,
  ])
  const provider = grant.provider.endpoint
    ? grant.provider.name + ' (' + new URL(grant.provider.endpoint).host + ')'
    : grant.provider.name
  return { signature, version, preview: { unit, reservation, sources, provider, nextRunAt } }
}

export async function previewRule(
  t: DB,
  auth: Auth,
  owner: string,
  revision: string,
  data: RuleInput,
): Promise<RulePreview> {
  const { signature, preview } = await plan(t, auth, owner, revision, data)
  const previewId = uid()
  await t.rows(
    'INSERT INTO automation_previews(id,owner,project_id,signature) VALUES($1,$2,$3,$4)',
    [previewId, owner, data.projectId, signature],
  )
  return { ...preview, previewId }
}

export async function activateRule(
  t: DB,
  auth: Auth,
  owner: string,
  revision: string,
  data: RuleInput & { previewId: string },
) {
  const { signature, version, preview } = await plan(t, auth, owner, revision, data)
  const {
    previewId: id,
    projectId,
    action,
    model,
    connectionId,
    monthlyLimit,
    timeZone,
    expiresAt,
  } = data
  const proof = await t.one(
    `SELECT signature FROM automation_previews WHERE id=$1 AND owner=$2
    AND project_id=$3 AND expires_at>clock_timestamp() FOR UPDATE`,
    [id, owner, projectId],
  )
  check(proof?.signature === signature, 409, 'Preview expired or changed')
  const added = await t.one(
    `INSERT INTO automation_rules(id,owner,project_id,action,model,connection_id,grant_version,
    monthly_limit,time_zone,expires_at,next_run_at,unit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT(id) DO NOTHING RETURNING id`,
    [
      id,
      owner,
      projectId,
      action,
      model,
      connectionId,
      version,
      monthlyLimit,
      timeZone,
      expiresAt,
      preview.nextRunAt,
      preview.unit,
    ],
  )
  if (added && action !== 'weekly') await enqueue(t, owner, projectId, 'enabled', id)
  return { id }
}

export async function setPaused(t: DB, auth: Auth, owner: string, id: string, paused: boolean) {
  const rule = await t.one('SELECT * FROM automation_rules WHERE owner=$1 AND id=$2 FOR UPDATE', [
    owner,
    id,
  ])
  check(rule, 404, 'Rule unavailable')
  if (paused) await pauseRules(t, owner, 'paused', id)
  else if (rule.reason) {
    const grant = await auth.connections.load(t, owner, rule.connection_id, true)
    check(
      grant &&
        grantVersion(grant) === rule.grant_version &&
        connectionBudget(grant).unit === rule.unit &&
        grant.provider.models.includes(rule.model),
      409,
      'Personal connection changed',
    )
    validSources(rule.action, await sourcesFor(t, owner, rule.project_id))
    const nextRun = rule.action === 'weekly' ? await nextWeekly(t, rule.time_zone) : null
    const active = await t.one(
      `UPDATE automation_rules SET reason=NULL,next_run_at=$2 WHERE id=$1 AND
        expires_at>coalesce($2::timestamptz,clock_timestamp()) RETURNING id`,
      [id, nextRun],
    )
    check(active, 409, 'Rule expired')
  }
  return { id, paused }
}

export async function retry(t: DB, owner: string, id: string) {
  await verifyDraftSources(t, owner, id)
  const job = await t.one(
    `UPDATE automation_jobs j SET status='queued',error=NULL FROM automation_rules r
    WHERE j.owner=$1 AND j.id=$2 AND j.rule_id=r.id AND r.reason IS NULL AND r.expires_at>clock_timestamp()
    AND j.status IN ('failed','blocked') AND j.attempts<3
    AND (j.debit IS NULL OR EXISTS(SELECT 1 FROM usage_ledger l WHERE l.id=j.debit AND l.status='charged'))
    RETURNING j.id`,
    [owner, id],
  )
  check(job, 409, 'Check rule status or retry limit')
  return { id }
}
