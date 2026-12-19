import { analyze } from '../../packages/agents/index.ts'
import type { DB } from '../../packages/database/index.ts'
import {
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
import { reserveOfficial, settle, type Runtime } from './budget.ts'

// A bounded work burst on startup, writes and real visits. No keepalive or idle polling.
export function scheduler(db: DB, config: Runtime) {
  let busy: Promise<void> | undefined
  let stopping = false
  let again = false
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
      const active = new Set(
        (await t.rows('SELECT id FROM agents WHERE enabled AND owner IS NULL')).map((r) => r.id),
      )
      if (!row || !active.size || (row.type === 'post' && !row.analyze)) {
        await t.rows("UPDATE events SET status='cancelled' WHERE id=$1", [event.id])
        return { skip: true } as const
      }
      const debit = await reserveOfficial(t, config, event.id, 'maintenance')
      if (!debit) return null
      await t.rows(
        "UPDATE events SET status='running',attempts=attempts+1,updated_at=now() WHERE id=$1",
        [event.id],
      )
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
      return {
        skip: false,
        event,
        row,
        debit,
        boardIds,
        practices: comments.map((r) => r.practice).filter(Boolean),
        comments: comments.reverse().map((r) => r.body),
      } as const
    })
    if (!job) return false
    if (job.skip) return true
    const { event, row, debit, boardIds, comments } = job
    // The locked claim incremented attempts. A later claim owns the event even
    // while this attempt still needs to settle its own provider charge.
    const attempt = event.attempts + 1
    try {
      const result = await analyze({
        key: config.publicKey || null,
        demo: config.demo,
        item: row,
        comments,
        boardIds,
      })
      await db.tx(async (t) => {
        const reports = await t.rows(
          'SELECT id FROM practices WHERE id=ANY($1::text[]) AND NOT withdrawn ORDER BY id FOR SHARE',
          [job.practices],
        )
        const current = await t.one('SELECT status,version FROM items WHERE id=$1 FOR UPDATE', [
          row.id,
        ])
        const active = new Set(
          (await t.rows('SELECT id FROM agents WHERE enabled AND owner IS NULL')).map((r) => r.id),
        )
        await settle(t, debit, 'maintenance', result.costKnown ? result.cost : undefined)
        const live = await t.one(
          "UPDATE events SET status='done' WHERE id=$1 AND status='running' AND attempts=$2 RETURNING id",
          [event.id, attempt],
        )
        if (
          !live ||
          reports.length !== job.practices.length ||
          !current ||
          current.status === 'withdrawn' ||
          row.version !== current.version
        )
          return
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
      })
    } catch {
      // A timeout may still be billable. Keep the reservation until the monthly window ends.
      await db.tx(async (t) => {
        await settle(t, debit, 'maintenance', undefined)
        await t.rows(
          `UPDATE events SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,
      run_at=now()+interval '1 minute'*attempts WHERE id=$1 AND status='running' AND attempts=$2`,
          [event.id, attempt],
        )
      })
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
