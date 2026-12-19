// Query expansion stays in the instance. Hosts may add task-specific paraphrases.
const synonyms = [
  ['横纹', '黑条', '条纹', '横条', '暗条', '明暗带', '条带', 'banding', 'stripes'],
  ['闪烁', '频闪', 'flicker', '光源调制'],
  ['快门', '曝光时间', 'shutter', 'exposure time'],
  ['丢帧', '掉帧', '漏帧', 'frame loss', 'dropped frames', 'frame drop'],
  ['相机', '摄像头', 'camera'],
  ['延迟', '时延', 'latency'],
  ['超时', 'timeout', 'timed out'],
  ['内存不足', '显存不足', 'oom', 'out of memory'],
  ['复现', '重现', 'reproduce'],
  ['随机种子', 'random seed'],
  ['波前', 'wavefront'],
  ['拍照', '摄影', '拍摄', 'photography'],
  ['苔藓', '青苔', 'moss'],
]
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const ignored = new Set([
  '怎么',
  '为什么',
  '出现',
  '什么',
  '一个',
  '这个',
  '可以',
  '如何',
  '时候',
  '问题',
  '怎么办',
  'the',
  'how',
  'what',
  'are',
  'and',
  'for',
  'with',
  'when',
  'this',
  'does',
  'can',
  'was',
  'that',
  'from',
])
export function terms(text: string) {
  const words = Array.from(segmenter.segment(text.toLowerCase()))
    .filter((x) => x.isWordLike)
    .map((x) => x.segment)
    .filter((x) => x.length > 1 && !ignored.has(x))
  return [...new Set(words.length ? words : [text.trim().toLowerCase()].filter(Boolean))].slice(0, 12)
}

export function expanded(text: string, alternatives: string[] = []) {
  const inputs = [text, ...alternatives].map((s) => s.trim().toLowerCase()).filter(Boolean)
  const simple = inputs.flatMap((s) => [s, ...terms(s).slice(0, 8)])
  const matches = synonyms.filter((group) => group.some((key) => inputs.some((q) => q.includes(key))))
  return [...new Set([...simple, ...matches.flat()])].slice(0, 48)
}

// Field names are static SQL supplied by the caller. All terms are bound
// parameters. An environment match boosts a result but cannot replace a topic.
export function rankedSQL(base: string, param: number) {
  return `WITH candidates AS (${base}), scored AS (
    SELECT id,created_at,
      (SELECT COALESCE(sum(CASE WHEN strpos(lower(title),word)>0 THEN 4
         WHEN strpos(lower(document),word)>0 THEN 1 ELSE 0 END),0) FROM unnest($${param}::text[]) word) AS score,
      (SELECT count(*) FROM unnest($${param + 1}::text[]) word
        WHERE strpos(lower(conditions),word)>0) AS env
    FROM candidates
  ) SELECT id FROM scored WHERE (score>0 OR cardinality($${param}::text[])=0)
    AND (score>0 OR env>0 OR cardinality($${param + 1}::text[])=0)
    ORDER BY env DESC,score DESC,created_at DESC,id DESC`
}
