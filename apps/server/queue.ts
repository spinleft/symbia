import type { DB } from '../../packages/database/index.ts'
import {
  check,
  Problem,
  uid,
  create,
  getItems,
  notify,
  offerTask,
  place,
  emit,
  audit,
} from '../../packages/domain/index.ts'
import { item } from '../../packages/protocol/index.ts'
import type { Runtime } from './budget.ts'
import { expireInterruptedRuns, prepareMaintenance } from './execution.ts'

// A bounded work burst on startup, writes and real visits. No keepalive or idle polling.
export function scheduler(db: DB, config: Runtime) {
  let busy: Promise<void> | undefined
  let stopping = false
  let again = false
  let nextCleanup = 0
  async function step() {
    if (!config.demo && !config.publicKey) return false
    const job = await db.tx(async (t) => {
      await t.rows(
        "UPDATE events SET status='failed' WHERE status='running' AND attempts>=3 AND updated_at<now()-interval '3 minutes'",
      )
      const event = await t.one(`SELECT id,item,kind,attempts FROM events WHERE
    (status='pending' AND run_at<=now() OR status='running' AND updated_at<now()-interval '3 minutes') AND attempts<3
    ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED`)
      if (!event) return null
      const row = (await getItems(t, [event.item]))[0]
      const cancel = async () => {
        await t.rows("UPDATE events SET status='cancelled' WHERE id=$1", [event.id])
        return { skip: true } as const
      }
      if (!row || row.status === 'superseded' || (row.type === 'post' && !row.analyze))
        return cancel()
      const comments = await t.rows(
        `SELECT body,practice FROM (
    SELECT created_at,body,NULL::text AS practice FROM comments WHERE item=$1 UNION ALL
    SELECT created_at,'v'||coalesce(used_version::text,'?')||' '||outcome||' '||body,NULL
    FROM evidence e WHERE item=$1 AND NOT EXISTS(
      SELECT FROM practice_links l JOIN practices p ON p.id=l.practice WHERE l.evidence_id=e.id AND NOT p.withdrawn
    ) UNION ALL
    SELECT p.created_at,'v'||coalesce(l.used_version::text,'?')||' '||(p.entry->>'outcome')||' '||(p.entry->>'conditions')||' '||(p.entry->>'summary'),p.id
    FROM practices p JOIN practice_links l ON p.id=l.practice WHERE l.item=$1 AND NOT p.withdrawn) c ORDER BY created_at DESC LIMIT 4`,
        [row.id],
      )
      const boardIds = (await t.rows('SELECT id FROM boards')).map((r) => r.id)
      const execution = await prepareMaintenance(t, config, event.id, {
        item: row,
        practices: comments.map((r) => r.practice).filter(Boolean),
        boardIds,
        comments: comments.reverse().map((r) => r.body),
      })
      if (execution === 'disabled') return cancel()
      if (!execution) return null
      await t.rows(
        "UPDATE events SET status='running',attempts=attempts+1,updated_at=now() WHERE id=$1",
        [event.id],
      )
      return {
        skip: false,
        event,
        row,
        execution,
      } as const
    })
    if (!job) return false
    if (job.skip) return true
    const { event, row } = job
    // The locked claim incremented attempts. A later claim owns the event even
    // while this attempt still needs to settle its own provider charge.
    const attempt = event.attempts + 1
    try {
      await job.execution.run(db, async (t, result, active) => {
        const live = await t.one(
          "SELECT id FROM events WHERE id=$1 AND status='running' AND attempts=$2 FOR UPDATE SKIP LOCKED",
          [event.id, attempt],
        )
        check(live, 409, 'Maintenance claim changed')
        const boards = active.has('connector') ? result.boards : row.boards
        if (boards.length > row.boards.length) {
          await place(t, row.id, boards)
          await emit(t, row.id, 'association', event.id, false)
          await audit(t, 'connector', 'associate', row.id)
        }
        if (result.warning && active.has('moderator')) {
          await t.rows("INSERT INTO reports(id,item,actor,reason) VALUES($1,$2,'symbia',$3)", [
            uid(),
            row.id,
            result.warning,
          ])
          await audit(t, 'moderator', 'flag', row.id)
        }
        if (event.kind === 'post' && active.has('curator')) {
          const knowledge = await create(
            t,
            'symbia',
            item.parse({
              type: 'knowledge',
              title: result.title,
              body: result.body,
              boards,
              sourceId: row.id,
              kind: result.kind,
              tags: row.tags,
              conditions: result.conditions,
            }),
            'curator',
            false,
          )
          if (active.has('reviewer')) await offerTask(t, knowledge.id)
        }
        if (active.has('reviewer')) {
          if (event.kind === 'post' && result.question)
            await create(
              t,
              'symbia',
              item.parse({
                type: 'question',
                title: result.question.slice(0, 180),
                boards,
                sourceId: row.id,
                tags: row.tags,
              }),
              'reviewer',
              false,
            )
          if (event.kind === 'knowledge' || event.kind === 'question') await offerTask(t, row.id)
          if (['evidence', 'comment', 'correction'].includes(event.kind)) {
            const body = result.body + (result.conditions ? '\n\n' + result.conditions : '')
            await t.rows(
              "INSERT INTO comments(id,item,body,author,agent) VALUES($1,$2,$3,'symbia','reviewer')",
              [uid(), row.id, body],
            )
            await audit(t, 'reviewer', 'propose', row.id)
            await notify(t, row.id, '新增复核建议 · Review suggestion')
          }
        }
        await t.rows("UPDATE events SET status='done' WHERE id=$1", [event.id])
      })
    } catch (error) {
      // Lost claims and withdrawn inputs are terminal. Only the current owner
      // may cancel or schedule another try, even if a late provider call failed.
      const discard = error instanceof Problem && (error.status === 409 || error.status === 403)
      await db.rows(
        `UPDATE events SET
           status=CASE WHEN $3 THEN 'cancelled' WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,
           run_at=now()+interval '1 minute'*attempts
         WHERE id=$1 AND status='running' AND attempts=$2`,
        [event.id, attempt, discard],
      )
    }
    return true
  }
  return {
    kick() {
      if (stopping) return
      if (busy) {
        again = true
        return
      }
      busy = (async () => {
        if (Date.now() >= nextCleanup) {
          await expireInterruptedRuns(db)
          nextCleanup = Date.now() + 60_000
        }
        for (let i = 0; i < 5 && !stopping; i++) {
          if (!(await step())) break
        }
      })()
        .catch(() => console.error('Queue unavailable, retry on next visit'))
        .finally(() => {
          busy = undefined
          if (again) {
            again = false
            this.kick()
          }
        })
    },
    async drain() {
      while (busy) await busy
    },
    async stop() {
      stopping = true
      await busy
    },
  }
}
