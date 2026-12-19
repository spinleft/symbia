import type { DB } from '../database/index.ts'
import { expanded, rankedSQL } from '../database/search.ts'
import type { ExperienceQuery } from '../protocol/index.ts'

// Public copies have their own identity and lifecycle. No path in these
// queries joins the owner's private experience library.
const projection = `SELECT p.id,p.author,p.entry,p.source,p.boards,p.created_at AS "createdAt",
   COALESCE((SELECT json_agg(json_build_object('id',i.id,'title',i.title,'type',i.type,
     'version',i.version,'linkedVersion',l.version,'usedVersion',l.used_version,
     'evidenceId',l.evidence_id,'status',i.status) ORDER BY i.created_at DESC)
     FROM practice_links l JOIN items i ON l.item=i.id
     WHERE l.practice=p.id AND i.status NOT IN ('withdrawn','draft')),'[]'::json) AS links
   FROM practices p WHERE NOT p.withdrawn`

export async function publicPractices(db: DB, ids: string[]) {
  if (!ids.length) return []
  return db.rows(
    projection + ' AND p.id=ANY($1::text[]) ORDER BY array_position($1::text[],p.id)',
    [ids],
  )
}

export function practicesFor(db: DB, id: string) {
  return db.rows(
    projection +
      ` AND EXISTS(SELECT FROM practice_links l WHERE l.practice=p.id AND l.item=$1)
    ORDER BY p.created_at DESC,p.id`,
    [id],
  )
}

export async function findPractices(
  db: DB,
  { query, conditions, alternatives, offset, author }: ExperienceQuery & { author?: string },
) {
  const hits = await db.rows(
    rankedSQL(
      `SELECT id,created_at,entry->>'title' AS title,
    entry->>'conditions' AS conditions,entry::text AS document FROM practices
    WHERE NOT withdrawn AND ($1::text IS NULL OR author=$1)`,
      2,
    ) + ' LIMIT 21 OFFSET $4',
    [author ?? null, expanded(query, alternatives), expanded(conditions), offset],
  )
  return {
    practices: await publicPractices(
      db,
      hits.slice(0, 20).map((r) => r.id),
    ),
    nextOffset: hits.length > 20 ? offset + 20 : null,
  }
}

// Show report and source counts separately. Several attempts by one author
// and several citations of the same reference do not establish independence.
// An expansion of an existing public result is counted by its evidence row.
export const reportSummary = `(SELECT json_build_object(
    'sources',count(DISTINCT source),'total',count(*),
    'success',count(*) FILTER(WHERE outcome='success'),
    'partial',count(*) FILTER(WHERE outcome='partial'),
    'failure',count(*) FILTER(WHERE outcome='failure'),
    'challenge',count(*) FILTER(WHERE outcome='challenge'),
    'unverified',count(*) FILTER(WHERE outcome='unverified')
  ) FROM (
    SELECT e.source,e.outcome FROM evidence e WHERE e.item=i.id
    UNION ALL SELECT p.source,p.entry->>'outcome' FROM practice_links l JOIN practices p ON p.id=l.practice
      WHERE l.item=i.id AND NOT p.withdrawn AND l.evidence_id IS NULL
  ) reports) AS "reports"`
