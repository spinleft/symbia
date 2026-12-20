import type { Store } from '../../packages/database/index.ts'
import { experienceSearch, item, type PersonalQuestion } from '../../packages/protocol/index.ts'
import { check, Problem, getItems, getItem } from '../../packages/domain/index.ts'
import { practicesFor, findPractices } from '../../packages/domain/practices.ts'
import { isSensitive } from '../../packages/agents/index.ts'
import { mutate, consent, type Member } from './actions.ts'
import type { Auth } from './auth.ts'
import { searchExperiences, saveExperience } from './experiences.ts'
import { readAnswer } from './public-answers.ts'
import { preparePersonal } from './execution.ts'

export async function personalAnswer(
  db: Store,
  connections: Auth['connections'],
  m: Member,
  data: PersonalQuestion,
  requestKey?: string,
) {
  let task: string | undefined
  let claim: { id: string; revision: string } | undefined
  let sources: Awaited<ReturnType<typeof getItems>>
  check(
    !(data.taskId && (data.itemId || data.useExperiences)) &&
      (!data.answerId || !!data.itemId) &&
      !(data.temporary && data.useExperiences),
    400,
    'Incompatible context',
  )
  if (data.taskId) {
    const job = await db.one(
      "SELECT title,item,claim_revision FROM tasks WHERE id=$1 AND owner=$2 AND status='claimed'",
      [data.taskId, m.user.id],
    )
    check(job, 403, 'Claim this task first')
    task = job.title
    claim = { id: data.taskId, revision: job.claim_revision }
    const row = await getItem(db, job.item)
    sources = await getItems(db, [row.id, ...(row.sourceId ? [row.sourceId] : [])])
    sources.sort((a, b) => Number(b.id === row.id) - Number(a.id === row.id))
  } else {
    const focus = data.itemId ? await getItem(db, data.itemId) : undefined
    const hits = await db.search(focus?.title ?? data.message)
    sources = await getItems(db, [...new Set([...(focus ? [focus.id] : []), ...hits])].slice(0, 6))
    if (focus) sources.sort((a, b) => Number(b.id === focus.id) - Number(a.id === focus.id))
  }
  const answer = data.answerId ? await readAnswer(db, data.answerId) : undefined
  check(!answer || answer.questionId === data.itemId, 400, 'Answer belongs to another question')
  const query = experienceSearch.parse({
    query: (data.itemId || task ? sources[0].title : data.message).slice(0, 240),
    conditions: data.itemId ? data.message.slice(0, 240) : '',
  })
  const linked = sources.length ? await practicesFor(db, sources[0].id) : []
  const matches = task ? [] : (await findPractices(db, query)).practices
  const reports = [...new Map([...linked, ...matches].map((p) => [p.id, p])).values()].slice(0, 6)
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
        .map((x) => 'v' + (x.used_version ?? '?') + ' ' + x.outcome + ' ' + x.body.slice(0, 180)),
      s.body,
    ]
      .filter(Boolean)
      .join('\n'),
  }))

  const notes = data.useExperiences
    ? (await searchExperiences(db, m.user.id, query)).experiences.slice(0, 3)
    : []
  const privateNotes = notes.map(({ title, summary, conditions, outcome, details }) => ({
    title,
    summary,
    conditions,
    outcome,
    details,
  }))
  const noSharing = Boolean(data.temporary || data.taskId || data.itemId || data.useExperiences)
  const { execution, mode } = await db.tx((t) =>
    preparePersonal(t, {
      member: m,
      connections,
      connectionId: data.connectionId,
      settingsVersion: data.settingsVersion,
      model: data.model,
      requestKey,
      claim,
      sources: { items: sources, practices: reports.map((p) => p.id) },
      noteIds: notes.map((n) => n.id),
      answerId: data.answerId,
      allowCapture: !noSharing,
      input: {
        message: task ?? data.message,
        history: task ? [] : data.history,
        sources: contextual,
        publicAnswer: answer && {
          text: answer.answer,
          conditions: answer.sources[0].conditions,
          references: answer.sources.map((r: { title: string }) => r.title),
        },
        practices: reports.map((p) => ({ entry: p.entry, source: p.source, links: p.links })),
        privateNotes,
        task,
      },
    }),
  )
  return execution.run(db, async (t, result) => {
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

    if (mode === 'private' && experience) {
      try {
        await saveExperience(t, m.user.id, experience, 'agent')
        experienceSaved = true
      } catch (error) {
        if (!(error instanceof Problem && error.status === 422)) throw error
      }
    }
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
  })
}
