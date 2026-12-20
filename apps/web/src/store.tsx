import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from 'react'
import {
  translator,
  relative,
  label,
  type Lang,
  type Translate,
} from '../../../packages/i18n/index.ts'
import { Leaf, RefreshCcw } from 'lucide-react'
import type { ExperienceMode, Experience } from '../../../packages/protocol/index.ts'
import type { ModelState } from './connections'

export type User = {
  id: string
  name: string
  role: 'admin' | 'member'
  avatar: string | null
  banned: boolean
}
export type Board = {
  id: string
  name: string
  en: string
  description: string
  descriptionEn: string
}
export type Kind = 'post' | 'question' | 'knowledge'
export type Item = {
  id: string
  type: Kind
  title: string
  body: string
  boards: string[]
  author: string
  agent: string | null
  status: string
  kind: string
  conditions: string
  sourceId: string | null
  tags: string[]
  createdAt: string
  updatedAt: string
  version: number
  comments: number
  bookmarks: number
  evidence: number
  demands: number
  likes: number
  invite: string
  analyze: boolean
  images: { id: string; caption: string }[]
  reports: Record<
    'sources' | 'total' | 'success' | 'partial' | 'failure' | 'challenge' | 'unverified',
    number
  >
}
export type Task = {
  id: string
  itemId: string
  title: string
  status: string
  owner: string | null
  result: string | null
  createdAt: string
}
export type Practice = {
  id: string
  author: string
  entry: Experience
  source: string
  boards: string[]
  createdAt: string
  links: {
    id: string
    title: string
    type: Kind
    version: number
    linkedVersion: number
    usedVersion: number | null
    evidenceId: string | null
    status: string
  }[]
}
export type PublicAnswer = {
  id: string
  questionId: string
  version: number
  requestedBy: string
  answer: string
  createdAt: string
  sources: {
    id: string
    title: string
    type: Kind | 'practice'
    version?: number
    conditions: string
    outcome?: string
    supplementId?: string
  }[]
}
export type Details = {
  answers: PublicAnswer[]
  practices: Practice[]
  item: Item
  related: Item[]
  source: Item | null
  comments: {
    parent: string | null
    id: string
    body: string
    author: string
    agent: string | null
    boardId: string | null
    createdAt: string
  }[]
  evidence: {
    id: string
    author: string
    source: string
    outcome: string
    usedVersion: number | null
    linkedVersion: number | null
    body: string
    createdAt: string
  }[]
  revisions: {
    version: number
    title: string
    body: string
    conditions: string
    reason: string
    status: string
    createdAt: string
  }[]
}
type Mark = 'like' | 'creator' | 'bookmark' | 'subscribe' | 'follow'
export type State = ModelState & {
  demo: boolean
  user: User | null
  users: User[]
  boards: Board[]
  items: Item[]
  tasks: Task[]
  marks: { kind: Mark; target: string }[]
  notifications: {
    id: string
    itemId: string
    title: string
    commentId: string | null
    text: string
    read: boolean
    createdAt: string
  }[]
  tokens: { id: string; name: string; scopes: string[] }[]
  models: string[]
  modelsEnabled: boolean
  personalReady: boolean
  githubReady: boolean
  publicReady: boolean
  consent: { questions: boolean; outcomes: boolean }
  experienceMode: ExperienceMode
  agents: { id: string; name: string; role: string; enabled: boolean; owner: string | null }[]
}
export type Reply = {
  privateCount: number
  practiceSources: { id: string; title: string }[]
  answer: string
  sources: Item[]
  draft: string
  sharedId: string | null
  experienceSaved: boolean
  experienceSaveFailed: boolean
  needsReview: boolean
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function request<T>(
  path: string,
  body?: unknown,
  method?: string,
  idempotencyKey?: string,
): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok)
    throw new RequestError(response.status, data?.error ?? 'HTTP ' + response.status)
  return data ?? {}
}

type Store = {
  s: State
  lang: Lang
  t: Translate
  name: (key: string) => string
  date: (iso: string) => string
  board: (id: string) => string
  setLang: (lang: Lang) => void
  dark: boolean
  setDark: (x: boolean) => void
  notice: (text: string) => void
  load: () => Promise<void>
  send: <R = object>(path: string, body?: unknown, method?: string) => Promise<R | undefined>
  marked: (kind: Mark, target: string) => boolean
  toggle: (kind: Mark, target: string) => void
}
const Context = createContext<Store | null>(null)
export const useStore = () => useContext(Context)!
export const loginPath = '/api/v1/auth/github'

export function Provider({ children }: { children: ReactNode }) {
  const [s, setState] = useState<State>()
  const [error, setError] = useState('')
  const [lang, setLang] = useState<Lang>(localStorage.getItem('symbia-lang') === 'en' ? 'en' : 'zh')
  const [dark, setDark] = useState(localStorage.getItem('symbia-theme') === 'dark')
  const [message, notice] = useState('')
  const version = useRef(0)
  const t = translator(lang)
  useEffect(() => {
    localStorage.setItem('symbia-lang', lang)
    localStorage.setItem('symbia-theme', dark ? 'dark' : 'light')
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [lang, dark])
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => notice(''), 3800)
    return () => clearTimeout(timer)
  }, [message])
  const load = useCallback(async () => {
    const current = ++version.current
    try {
      const next = await request<State>('/state')
      if (current === version.current) {
        setState(next)
        setError('')
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    void load()
    const refresh = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [load])
  async function send<R = object>(path: string, body: unknown = {}, method?: string) {
    try {
      const result = await request<R>(
        path,
        method === 'DELETE' ? undefined : body,
        method,
        path === '/ask' ? crypto.randomUUID() : undefined,
      )
      await load()
      return result
    } catch (e) {
      notice((e as Error).message)
    }
  }
  if (!s)
    return (
      <main className="splash">
        <Leaf size={38} />
        <h1>Symbia 共栖</h1>
        {error ? (
          <button className="btn" onClick={load}>
            <RefreshCcw />
            {t('重试', 'Retry')} · {error}
          </button>
        ) : (
          <p>
            {t(
              '正在连接社区，首次唤醒可能需要一分钟…',
              'Connecting… waking the community can take a minute.',
            )}
          </p>
        )}
      </main>
    )
  const board = (id: string) => {
    const b = s.boards.find((x) => x.id === id)
    return b ? t(b.name, b.en) : id
  }
  const marked = (kind: Mark, target: string) =>
    s.marks.some((x) => x.kind === kind && x.target === target)
  const toggle = (kind: Mark, target: string) => {
    if (!s.user) {
      notice(t('请先登录社区', 'Sign in first'))
      return
    }
    void send('/marks', { kind, target, enabled: !marked(kind, target) })
  }
  return (
    <Context.Provider
      value={{
        s,
        lang,
        t,
        board,
        name: (k) => label(k, lang),
        date: (d) => relative(d, lang),
        dark,
        setDark,
        setLang,
        notice,
        send,
        load,
        marked,
        toggle,
      }}
    >
      {children}
      {(message || error) && (
        <button
          className="toast"
          role="status"
          onClick={() => {
            notice('')
            setError('')
          }}
        >
          {message || error}
        </button>
      )}
    </Context.Provider>
  )
}

export function useResource<T>(path: string, refresh = 0): { data?: T; error?: string } {
  const { s } = useStore()
  const [record, setRecord] = useState<{ path: string; data?: T; error?: string }>()
  useEffect(() => {
    let ignore = false
    request<T>(path)
      .then((data) => {
        if (!ignore) setRecord({ path, data })
      })
      .catch((e) => {
        if (!ignore) setRecord({ path, error: e.message })
      })
    return () => {
      ignore = true
    }
  }, [s, path, refresh])
  return record?.path === path ? record : {}
}
