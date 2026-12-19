import { useState, useEffect, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { lazy, Suspense } from 'react'
const Markdown = lazy(() => import('react-markdown'))
import remarkGfm from 'remark-gfm'
import {
  Atom,
  Camera,
  Leaf,
  Coffee,
  Cpu,
  Palette,
  Globe2,
  Boxes,
  Bot,
  MessageCircle,
  Heart,
  UsersRound,
  Bookmark,
  Share2,
  BellPlus,
  BellRing,
  BookMarked,
  ArrowRight,
  ArrowUp,
  Sparkles,
  Search,
  CircleHelp,
  BookOpen,
  Ellipsis,
  Flag,
  Settings,
  Copy,
  X,
  Plus,
  ChevronRight,
  Flame,
  Library,
  Check,
  type LucideIcon,
} from 'lucide-react'
import { Portrait, Cover, Landscape } from './Illustrations'
import { useStore, loginPath, type Item } from './store'

export const icons: Record<string, LucideIcon> = {
  science: Atom,
  tech: Cpu,
  photo: Camera,
  nature: Leaf,
  art: Palette,
  life: Coffee,
  society: Globe2,
}
export function BoardLink({ id, small = false }: { id: string; small?: boolean }) {
  const { board } = useStore()
  const Icon = icons[id] ?? Boxes
  return (
    <Link to={'/b/' + id} className={`board-link ${small ? 'sm' : ''} board-${id}`}>
      <span className="board-mark">
        <Icon size={small ? 14 : 17} />
      </span>
      {board(id)}
    </Link>
  )
}
export function Avatar({ id, size = 34 }: { id: string; size?: number }) {
  const { s } = useStore()
  const u = s.users.find((u) => u.id === id) ?? (s.user?.id === id ? s.user : null)
  return (
    <span className="avatar" style={{ width: size, height: size }}>
      {u?.avatar && /^https:\/\/avatars\.githubusercontent\.com\//.test(u.avatar) ? (
        <img width={size} height={size} src={u.avatar} referrerPolicy="no-referrer" alt="" />
      ) : ['alice', 'bob', 'carol'].includes(id) ? (
        <Portrait id={id} />
      ) : (
        (u?.name ?? 'S').slice(0, 1).toUpperCase()
      )}
    </span>
  )
}
export function Author({ id, agent }: { id: string; agent?: string | null }) {
  const { s, t } = useStore()
  const a = s.agents.find((x) => x.id === agent)
  const u = s.users.find((x) => x.id === id)
  if (agent)
    return (
      <span className="author">
        <span className="avatar bot">
          <Bot size={19} />
        </span>
        {a?.name || agent}
        <small className="ai-tag">AI</small>
        {u && (
          <Link className="tiny" to={'/u/' + id}>
            @{u.name}
          </Link>
        )}
      </span>
    )
  return (
    <Link className="author" to={'/u/' + id}>
      <Avatar id={id} />
      {u?.name ?? t('社区成员', 'Member')}
    </Link>
  )
}
export function Status({ value }: { value: string }) {
  const { name } = useStore()
  return value && <span className={`badge b-${value}`}>{name(value)}</span>
}
export function Empty({ title, children }: { title?: string; children?: ReactNode }) {
  const { t } = useStore()
  return (
    <div className="empty">
      <Leaf size={27} />
      <p>{title || t('这里还没有内容', 'Nothing here yet')}</p>
      {children}
    </div>
  )
}
export function Loading({ error }: { error?: string }) {
  const { t, load } = useStore()
  return (
    <div className="empty">
      {error ? (
        <>
          <p>{error}</p>
          <button className="btn outline" onClick={load}>
            {t('重试', 'Try again')}
          </button>
        </>
      ) : (
        t('加载中…', 'Loading…')
      )}
    </div>
  )
}
export function Login() {
  const { s, t, send } = useStore()
  if (!s.demo && !s.githubReady)
    return <small>{t('试阅中 · 登录尚未配置', 'Preview · Sign-in unavailable')}</small>
  return (
    <a
      className="btn"
      href={loginPath}
      onClick={
        s.demo
          ? (e) => {
              e.preventDefault()
              void send('/auth/demo', { userId: 'alice' })
            }
          : undefined
      }
    >
      {s.demo ? t('登录演示', 'Demo login') : t('GitHub 登录', 'Sign in with GitHub')}
    </a>
  )
}
export function Auth({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  const { t, s } = useStore()
  if (!s.user)
    return (
      <Empty title={t('登录后即可参与社区', 'Sign in to join the community')}>
        <Login />
      </Empty>
    )
  if (admin && s.user.role !== 'admin')
    return <Empty title={t('需要版主权限', 'Moderator access required')} />
  return <>{children}</>
}
export function Title({
  children,
  icon: Icon,
  action,
}: {
  children: ReactNode
  icon?: LucideIcon
  action?: ReactNode
}) {
  return (
    <div className="page-title">
      <h1>
        {Icon && <Icon size={23} />}
        {children}
      </h1>
      {action}
    </div>
  )
}
export function Tabs({
  values,
  value,
  onChange,
}: {
  values: string[]
  value: number
  onChange: (n: number) => void
}) {
  return (
    <nav className="tabs">
      {values.map((x, i) => (
        <button
          type="button"
          key={x}
          aria-pressed={value === i}
          className={value === i ? 'chosen' : ''}
          onClick={() => onChange(i)}
        >
          {x}
        </button>
      ))}
    </nav>
  )
}
export function Dialog({
  children,
  onClose,
  title,
}: {
  children: ReactNode
  onClose: () => void
  title: string
}) {
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [onClose])
  const { t } = useStore()
  return (
    <div className="overlay" onClick={onClose}>
      <section
        role="dialog"
        aria-modal
        aria-label={title}
        className="sheet panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row between">
          <h2>{title}</h2>
          <button className="ib" aria-label={t('关闭', 'Close')} onClick={onClose}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
export function Rich({ body }: { body: string }) {
  return (
    <div className="rich">
      <Suspense fallback={body}>
        <Markdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            a: (props) => (
              <a href={props.href} target="_blank" rel="noopener noreferrer nofollow">
                {props.children}
              </a>
            ),
            img: ({ alt }) => <span>[{alt}]</span>,
          }}
        >
          {body}
        </Markdown>
      </Suspense>
    </div>
  )
}
export function BoardPicker({ value, set }: { value: string[]; set: (x: string[]) => void }) {
  const { s, t, board } = useStore()
  return (
    <fieldset className="stack-sm">
      <legend>{t('选择版块（可多选）', 'Boards · select one or more')}</legend>
      <div className="row wrap">
        {s.boards.map((b) => (
          <button
            type="button"
            key={b.id}
            aria-pressed={value.includes(b.id)}
            className={`chip ${value.includes(b.id) ? 'on' : ''}`}
            onClick={() =>
              set(value.includes(b.id) ? value.filter((y) => y !== b.id) : [...value, b.id])
            }
          >
            {value.includes(b.id) && <Check size={15} />}
            {board(b.id)}
          </button>
        ))}
      </div>
    </fieldset>
  )
}
export function FollowCreator({ id }: { id: string }) {
  const { s, marked, toggle, t } = useStore()
  if (!s.user || s.user.id === id || id === 'symbia') return null
  const follows = marked('creator', id)
  return (
    <button
      type="button"
      className="follow-author push"
      aria-pressed={follows}
      onClick={() => toggle('creator', id)}
    >
      {follows ? t('已关注', 'Following') : t('＋ 关注', '＋ Follow')}
    </button>
  )
}
export function Gallery({ item, full = false }: { item: Item; full?: boolean }) {
  if (!item.images.length) return null
  return (
    <div className={'gallery ' + (full ? 'full' : 'grid-' + item.images.length)}>
      {item.images.map((im) => {
        const url = '/api/v1/images/' + im.id
        const picture = <img loading="lazy" src={url} alt={im.caption || item.title} />
        return (
          <figure key={im.id}>
            {full ? (
              <a target="_blank" rel="noopener noreferrer" href={url}>
                {picture}
              </a>
            ) : (
              picture
            )}
            {full && im.caption && <figcaption>{im.caption}</figcaption>}
          </figure>
        )
      })}
    </div>
  )
}
export function PracticeHint({ item }: { item: Item }) {
  const { t } = useStore()
  const r = item.reports
  return (
    <span className="practice-hint">
      {t('社区实践', 'Community reports')} · {r.total} {t('条', 'reports')} · {r.sources}{' '}
      {t('个来源', 'sources')}
      {r.success > 0 && (
        <span>
          {' '}
          · {r.success} {t('有效', 'worked')}
        </span>
      )}
      {r.partial > 0 && (
        <span>
          {' '}
          · {r.partial} {t('部分有效', 'partial')}
        </span>
      )}
      {r.failure + r.challenge > 0 && (
        <strong>
          {' '}
          · {r.failure + r.challenge} {t('失败或质疑', 'failures or challenges')}
        </strong>
      )}
    </span>
  )
}
export function Actions({ item }: { item: Item }) {
  const { marked, toggle, t, notice, send, s } = useStore()
  const [report, setReport] = useState(false)
  const [reason, setReason] = useState('')
  const [copy, setCopy] = useState('')
  const liked = marked('like', item.id)
  const sub = marked('subscribe', item.id)
  const saved = marked('bookmark', item.id)
  async function share() {
    const url = location.origin + '/i/' + item.id
    try {
      await navigator.clipboard.writeText(url)
      notice(t('已复制分享链接', 'Link copied'))
    } catch {
      setCopy(url)
    }
  }
  return (
    <div className="actions">
      {item.type === 'post' && (
        <button
          className="like"
          aria-pressed={liked}
          title={t('喜欢', 'Like')}
          aria-label={t('喜欢', 'Like')}
          onClick={() => toggle('like', item.id)}
        >
          <Heart fill={liked ? 'currentColor' : 'none'} />
          {item.likes}
        </button>
      )}
      <Link aria-label={t('评论', 'Replies')} to={'/i/' + item.id + '#comments'}>
        <MessageCircle />
        {item.comments}
      </Link>
      <button
        title={saved ? t('取消收藏', 'Remove bookmark') : t('收藏', 'Bookmark')}
        aria-pressed={saved}
        onClick={() => toggle('bookmark', item.id)}
      >
        <Bookmark fill={saved ? 'currentColor' : 'none'} />
        {item.bookmarks}
      </button>
      <button onClick={share} title={t('分享', 'Share')} aria-label={t('分享', 'Share')}>
        <Share2 />
        <span className="wide">{t('分享', 'Share')}</span>
      </button>
      <button className="push" aria-pressed={sub} onClick={() => toggle('subscribe', item.id)}>
        {sub ? <BellRing /> : <BellPlus />}
        {sub ? t('已订阅', 'Subscribed') : t('订阅', 'Subscribe')}
      </button>
      {s.user && (
        <button
          title={t('举报', 'Report')}
          aria-label={t('举报', 'Report')}
          onClick={() => setReport(true)}
        >
          <Flag />
        </button>
      )}
      {report && (
        <Dialog title={t('举报内容', 'Report content')} onClose={() => setReport(false)}>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault()
              if (await send('/reports', { itemId: item.id, reason })) {
                setReport(false)
                notice(t('已提交给版主', 'Sent to moderators'))
              }
            }}
          >
            <textarea
              placeholder={t('请说明原因', 'Describe the problem')}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <button className="btn">{t('提交举报', 'Submit report')}</button>
          </form>
        </Dialog>
      )}
      {copy && (
        <Dialog title={t('复制链接', 'Copy link')} onClose={() => setCopy('')}>
          <input readOnly value={copy} onFocus={(e) => e.target.select()} />
        </Dialog>
      )}
    </div>
  )
}
export function Card({ item }: { item: Item }) {
  const { date, name, t, s } = useStore()
  const path = '/i/' + item.id
  return (
    <article className="panel feed-card">
      <div className="row meta">
        <Author id={item.author} agent={item.agent} />
        <span>·</span>
        <time dateTime={item.createdAt}>{date(item.createdAt)}</time>
        <div className="push row">
          {item.type === 'knowledge' ? (
            <Status value={item.status} />
          ) : item.type === 'question' ? (
            <span className="badge">
              <CircleHelp size={14} />
              {name(item.type)}
            </span>
          ) : (
            <FollowCreator id={item.author} />
          )}
        </div>
      </div>
      <Link className="post-main" to={path}>
        <h2>{item.title}</h2>
        <p>{item.body.replace(/[*#_>`]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')}</p>
        <Gallery item={item} />
        {item.id === 'example-night' ? <Cover id="p-night" /> : s.demo && <Cover id={item.id} />}
      </Link>
      <div className="row wrap categories">
        {item.boards.map((id) => (
          <BoardLink key={id} id={id} small />
        ))}
        {item.tags.slice(0, 2).map((tag) => (
          <Link className="tag" to={'/search?q=' + encodeURIComponent(tag)} key={tag}>
            # {tag}
          </Link>
        ))}
        {item.type === 'knowledge' && (
          <span className="tiny push">
            {t('证据', 'Evidence')} {item.reports.total} · v{item.version}
          </span>
        )}
      </div>
      {item.type === 'post' && item.reports.total > 0 && (
        <Link className="card-reports" to={path + '#practice'}>
          <PracticeHint item={item} />
          <ChevronRight size={14} />
        </Link>
      )}
      <Actions item={item} />
    </article>
  )
}
export function Feed({ items }: { items: Item[] }) {
  const [n, set] = useState(10)
  const { t } = useStore()
  return (
    <section className="feed">
      {!items.length && <Empty />}
      {items.slice(0, n).map((item) => (
        <Card key={item.id} item={item} />
      ))}
      {items.length > n && (
        <button className="btn outline" onClick={() => set(n + 10)}>
          {t('显示更多', 'Show more')}
        </button>
      )}
    </section>
  )
}
export function MiniLink({ item }: { item: Item }) {
  const { name, t } = useStore()
  const Icon =
    item.type === 'knowledge' ? BookOpen : item.type === 'question' ? CircleHelp : MessageCircle
  return (
    <Link className="mini-link" to={'/i/' + item.id}>
      <Icon size={17} />
      <span>
        {item.title}
        <small>
          {name(item.type)} · {item.comments} {t('条讨论', 'comments')}
          {item.type === 'knowledge' ? ' · ' + name(item.status) : ''}
        </small>
      </span>
    </Link>
  )
}
export function AskBox() {
  const { t } = useStore()
  const nav = useNavigate()
  const [draft, setDraft] = useState('')
  return (
    <section className="ask-box">
      <Landscape />
      <h2>
        <Sparkles size={19} fill="currentColor" />
        {t('问问 Agent', 'Ask your Agent')}
      </h2>
      <p>{t('从社区经验中寻找答案', 'Explore community knowledge')}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          nav('/agent', { state: { draft } })
        }}
      >
        <input
          aria-label={t('输入你的问题', 'Ask a question')}
          placeholder={t('想了解什么？', 'Ask anything…')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button aria-label={t('进入个人 Agent', 'Open personal Agent')}>
          <ArrowUp size={17} />
        </button>
      </form>
    </section>
  )
}
export function Rail() {
  const { t, s } = useStore()
  const open = s.items
    .filter((i) => i.type === 'question' && !['reviewed', 'withdrawn', 'superseded'].includes(i.status))
    .sort((a, b) => b.demands - a.demands)
    .slice(0, 4)
  const invites = s.items.filter((i) => i.type === 'post' && i.invite).slice(0, 3)
  const recent = s.notifications.filter((n) => !n.read).slice(0, 3)
  return (
    <>
      <AskBox />
      {!!recent.length && (
        <section className="panel rail-box">
          <div className="row between">
            <h3>
              <BellRing size={17} />
              {t('最近进展', 'Recent updates')}
            </h3>
            <Link to="/notifications" aria-label={t('查看通知', 'See notifications')}>
              <ArrowRight size={16} />
            </Link>
          </div>
          {recent.map((n) => (
            <Link
              className="stack-sm"
              key={n.id}
              to={'/i/' + n.itemId + (n.commentId ? '#c-' + n.commentId : '')}
            >
              <span>{n.title}</span>
              <small>{t(n.text.split(' · ')[0], n.text.split(' · ')[1] ?? n.text)}</small>
            </Link>
          ))}
        </section>
      )}
      {!!open.length && (
        <section className="panel rail-box">
          <div className="row between">
            <h3>
              <Flame size={17} className="amber" />
              {t('热门问题', 'Trending questions')}
            </h3>
            <Link to="/questions" aria-label={t('全部问题', 'All questions')}>
              <ArrowRight size={16} />
            </Link>
          </div>
          {open.map((x, i) => (
            <Link className="trend" to={'/i/' + x.id} key={x.id}>
              <b>{i + 1}</b>
              <span>
                {x.title}
                <small>
                  {x.demands} {t('人同问', 'asks')} · {x.comments} {t('条讨论', 'comments')}
                </small>
              </span>
            </Link>
          ))}
        </section>
      )}
      {!!invites.length && (
        <section className="panel rail-box">
          <h3>
            <UsersRound size={18} />
            {t('一起探索', 'Try together')}
          </h3>
          {invites.map((i) => (
            <Link key={i.id} className="stack-sm" to={'/i/' + i.id + '#practice'}>
              <strong>{i.title}</strong>
              <small>{i.invite}</small>
            </Link>
          ))}
        </section>
      )}
      <footer>
        <Link to="/about">{t('关于共栖', 'About')}</Link> ·{' '}
        <Link to="/privacy">{t('隐私与许可', 'Privacy & terms')}</Link> ·{' '}
        <a href="https://github.com/spinleft/symbia" target="_blank" rel="noreferrer">
          GitHub ↗
        </a>
        <br />
        Symbia v0.1.0-alpha
      </footer>
    </>
  )
}
