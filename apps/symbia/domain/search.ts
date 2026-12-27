import {answerHints} from './errors'

export const notices = {
  ...answerHints,
  loading: '正在阅读相关帖子…',
  empty: '没有找到相关帖子，试试更短的关键词。',
  insufficient: '帖子里的信息还不足以回答这个问题。',
  unavailable: 'AI 回答暂不可用，可以直接阅读相关帖子。',
  limited: '社区 AI 请求受限，请稍后再试。',
  changed: '来源有更新，请重新搜索。',
  offline: '搜索暂不可用，仅展示本页匹配的帖子。',
  authorization:'未获得搜索权限，请核对登录账号和站点权限。',
}

const limit = 6

type Post = {id:string,title:string,author:string,summary:string,popularity:number,human?:boolean}
function terms(text:string) {
  const keywords = text.toLowerCase().replace(/怎么办|怎么|如何|为什么|什么|怎样|帮我|查找|相关|关于|帖子|社区|有没有|哪些|一个|这个|我的|自己|可以|问题|\b(the|how|can|what|for|and|with|from)\b/g, ' ')
  const words = new Set<string>()
  for (const [word, pair] of keywords.matchAll(/(?=(\p{Script=Han}{2}))|[a-z0-9][a-z0-9+#._-]*/gu)) {
    const part = pair || word
    if (part.length > 1) words.add(part)
  }
  return words
}

// hot already includes freshness and engagement. Use only the current tab's
// recent public reads to boost related titles, with less weight for older reads.
export function suggestions(hot:Post[], recent:Post[] = []) {
  const interests = new Map()
  for (const [i, post] of recent.entries()) {
    // A shared headline term is a better signal than a passing mention
    // in a summary, especially for common phrases in personal stories.
    for (const [text, weight] of [[post.title, 2], [post.summary, 1]] as const) {
      for (const word of terms(text || '')) {
        interests.set(word, Math.max(interests.get(word) || 0, weight / (i + 1)))
      }
    }
  }
  const seen = new Set(recent.map(post => post.id))
  const ranked = hot.flatMap((post, rank) => {
    const title = post.title.trim().replace(/\s+/g,' ')
    if (!title || title.length > 80 || post.human === false || seen.has(post.id)) return []
    let score = 1 / (1 + rank / 4)
    if (/[?？]$/.test(title)) score += .7
    if (interests.size) {
      const headline = terms(title)
      for (const word of headline) score += 1.5 * (interests.get(word) || 0)
      for (const word of terms(post.summary || '')) {
        if (!headline.has(word)) score += .45 * (interests.get(word) || 0)
      }
    }
    return [{title, score}]
  })
  ranked.sort((a,b) => b.score - a.score)
  return [...new Set(ranked.map(p => p.title))]
}

// Instant suggestions while typing. No queries or reading history leave the page.
export function matchPosts(q:string, posts:Post[]) {
  const query = q.trim().toLowerCase()
  if (!query) return []
  const words = terms(query)
  words.add(query)
  return posts.map(post => {
    const title = post.title.toLowerCase()
    const author = post.author.toLowerCase()
    const summary = post.summary.toLowerCase()
    let score = 0
    for (const term of words) {
      score += title.includes(term) ? 5 : author.includes(term) ? 3 : summary.includes(term) ? 1 : 0
    }
    return { post, score }
  }).filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score || b.post.popularity - a.post.popularity)
    .slice(0, limit)
    .map(({ post }) => ({ id: post.id, title: post.title, excerpt: post.summary }))
}
