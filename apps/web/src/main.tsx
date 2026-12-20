import { lazy, Suspense, useState, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BrowserRouter,
  Link,
  NavLink,
  Routes,
  Route,
  useSearchParams,
  useNavigate,
  useLocation,
  useParams,
} from 'react-router-dom'
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  Home,
  BookOpen,
  NotebookPen,
  CircleHelp,
  ListChecks,
  Workflow,
  Plug,
  Settings,
  Compass,
  Sparkles,
  Plus,
  Menu,
  ChevronDown,
  ChevronRight,
  X,
  Search,
  Moon,
  Sun,
  Globe2,
  Shield,
  UserRound,
  LogOut,
  RefreshCw,
  LayoutGrid,
  Bookmark,
  Flame,
  Clock,
  Check,
  Bot,
  Languages,
  Rss,
  SlidersHorizontal,
} from 'lucide-react'
import { Provider, useStore, useResource, type Item } from './store'
import {
  BoardLink,
  FollowCreator,
  Author,
  Avatar,
  Tabs,
  Dialog,
  Login,
  Empty,
  Loading,
  Title,
  Auth,
  Feed,
  Rail,
  MiniLink,
  icons,
} from './components'
import { DetailsPage } from './discussion'
import { Compose } from './composer'
import { Practices, PracticePage } from './practices'
import { Agent, Tasks, Preferences, Admin, About } from './workspace'
import { Experiences } from './experiences'
import { Attempts } from './attempts'
import { CommunityAsk, AnswerPage } from './public-qa'
import './style.css'

const Automations = lazy(() => import('./automation'))
const ConnectGuide = lazy(() => import('./connect-guide'))

function Sidebar({ close }: { close: () => void }) {
  const { s, t, marked, lang, setLang, dark, setDark } = useStore()
  const followed = s.boards.filter((b) => marked('follow', b.id))
  const links = [
    ['/', Home, t('首页', 'Home')],
    ['/explore', Compass, t('探索', 'Explore')],
    ['/agent', Sparkles, t('我的 Agent', 'My Agent')],
    ['/connect', Plug, t('MCP 与插件', 'MCP & plugins')],
  ] as const
  return (
    <nav className="menu-stack">
      <div className="row between mobile-only">
        <h2>Symbia 共栖</h2>
        <button className="ib" onClick={close}>
          <X />
        </button>
      </div>
      {links.map(([to, Icon, title]) => (
        <NavLink key={to} className="menu-entry" to={to}>
          <Icon />
          {title}
        </NavLink>
      ))}
      {s.user && (
        <>
          <NavLink className="menu-entry" to="/attempts">
            <ListChecks />
            {t('我的尝试', 'My attempts')}
          </NavLink>
          <NavLink className="menu-entry" to="/automations">
            <Workflow />
            {t('个人自动化', 'Automations')}
          </NavLink>
          <NavLink className="menu-entry" to="/saved">
            <Bookmark />
            {t('收藏', 'Saved')}
          </NavLink>
        </>
      )}
      <div className="side-line" />
      <Link className="side-heading row between" to="/explore">
        {followed.length ? t('我的版块', 'My boards') : t('兴趣版块', 'Boards')}
        <ChevronRight size={15} />
      </Link>
      {(followed.length ? followed : s.boards).map((b) => (
        <BoardLink key={b.id} id={b.id} />
      ))}
      <div className="side-line" />
      {s.user && (
        <NavLink className="menu-entry" to={'/u/' + s.user.id}>
          <UserRound />
          {t('我的主页', 'My profile')}
        </NavLink>
      )}
      <NavLink className="menu-entry" to="/settings">
        <Settings />
        {t('设置', 'Settings')}
      </NavLink>
      {s.user?.role === 'admin' && (
        <NavLink className="menu-entry" to="/admin">
          <Shield />
          {t('管理后台', 'Moderation')}
        </NavLink>
      )}
      <div className="row mini-settings">
        <button
          title={t('切换语言', 'Switch language')}
          className="row"
          onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
        >
          <Languages size={16} />
          {t('English', '中文')}
        </button>
        <button
          className="ib"
          title={dark ? t('浅色', 'Light') : t('深色', 'Dark')}
          onClick={() => setDark(!dark)}
        >
          {dark ? <Sun /> : <Moon />}
        </button>
      </div>
      {s.demo && (
        <Link to="/settings" className="demo-label">
          <i />
          {t('本地演示模式', 'Local demo')}
        </Link>
      )}
      <Link to="/about" className="mobile-only">
        {t('关于共栖', 'About Symbia')}
      </Link>
    </nav>
  )
}

function Shell() {
  const { s, t, send, lang, setLang, dark, setDark, notice } = useStore()
  const [drawer, setDrawer] = useState(false)
  const [menu, setMenu] = useState(false)
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const nav = useNavigate()
  const loc = useLocation()
  const uid = s.user?.id
  useLayoutEffect(() => {
    setDrawer(false)
    setMenu(false)
    setSearch(false)
    if (new URLSearchParams(loc.search).has('authError')) {
      notice(
        t(
          '授权失败，请检查连接后重试。',
          'Authorization failed. Check your connection and try again.',
        ),
      )
      nav(loc.pathname, { replace: true })
    } else if (loc.state?.draft || (loc.pathname === '/new' && loc.state?.body)) {
      // The mounted editor has copied the draft. Keep it out of Back/Forward
      // navigation, including after another member signs in on this device.
      const { itemId, title, answerId } = loc.state
      const state = itemId ? { itemId, title, answerId } : null
      nav(loc.pathname + loc.search + loc.hash, { replace: true, state })
    }
    setQuery(new URLSearchParams(loc.search).get('q') || '')
    if (!loc.hash) window.scrollTo({ top: 0 })
    else if (loc.pathname === '/settings')
      document.getElementById(loc.hash.slice(1))?.scrollIntoView()
  }, [loc])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(false)
        setSearch(false)
        setDrawer(false)
      }
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
        e.preventDefault()
        setSearch(true)
        requestAnimationFrame(() =>
          (document.getElementById('library-query') ?? document.getElementById('keyword'))?.focus(),
        )
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  const library = ['/experiences', '/attempts', '/automations'].includes(loc.pathname)
  const wide =
    library ||
    ['/admin', '/explore', '/agent', '/settings', '/new', '/connect'].includes(loc.pathname)
  function change(id?: string) {
    setMenu(false)
    void send(id ? '/auth/demo' : '/logout', id ? { userId: id } : {}).then((ok) => {
      if (ok) nav('/')
    })
  }
  return (
    <>
      <header className="top">
        <div className="layout top-inner">
          <div className="row">
            <button
              className="ib mobile-only"
              aria-label={t('菜单', 'Menu')}
              onClick={() => setDrawer(true)}
            >
              <Menu />
            </button>
            <Link to="/" className="wordmark">
              <img src="/mark.svg" alt="" />
              <b>Symbia</b>
              <span>共栖</span>
            </Link>
          </div>
          {library ? (
            <div />
          ) : (
            <form
              className={`search-box ${search ? 'show' : ''}`}
              onSubmit={(e) => {
                e.preventDefault()
                nav('/search?q=' + encodeURIComponent(query.trim()))
              }}
            >
              <Search size={18} />
              <input
                value={query}
                maxLength={240}
                type="search"
                id="keyword"
                placeholder={t('搜索帖子、问题和知识…', 'Search posts, questions and knowledge…')}
                onChange={(e) => setQuery(e.target.value)}
              />
              <kbd>/</kbd>
              <button type="button" className="ib mobile-only" onClick={() => setSearch(false)}>
                <X />
              </button>
            </form>
          )}
          <div className="row tools">
            <button
              className="ib mobile-only"
              aria-label={t('搜索', 'Search')}
              onClick={() => {
                if (library) return document.getElementById('library-query')?.focus()
                setSearch(true)
                requestAnimationFrame(() => document.getElementById('keyword')?.focus())
              }}
            >
              <Search />
            </button>
            <Link className="btn publish" to="/new" aria-label={t('发布', 'Publish')}>
              <Plus size={19} />
              <span>{t('发布', 'Create')}</span>
            </Link>
            {s.user ? (
              <>
                <Link
                  className="ib bell"
                  aria-label={t('通知', 'Notifications')}
                  to="/notifications"
                >
                  <Bell />
                  {s.notifications.some((n) => !n.read) && <i />}
                </Link>
                <button
                  className="row me"
                  aria-expanded={menu}
                  aria-label={t('账号菜单', 'Account menu')}
                  onClick={() => setMenu(!menu)}
                >
                  <Avatar id={s.user.id} size={35} />
                  <ChevronDown size={14} />
                </button>
                {menu && (
                  <>
                    <div className="dismiss" onClick={() => setMenu(false)} />
                    <div className="account panel">
                      <Link to="/experiences">
                        <NotebookPen />
                        {t('个人经验库', 'My experiences')}
                      </Link>
                      <Link to={'/u/' + uid}>
                        <UserRound />
                        {s.user.name}
                      </Link>
                      <Link to="/settings">
                        <Settings />
                        {t('账号设置', 'Account settings')}
                      </Link>
                      <button onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
                        <Globe2 />
                        {t('English', '中文')}
                      </button>
                      <button onClick={() => setDark(!dark)}>
                        {dark ? <Sun /> : <Moon />}
                        {dark ? t('浅色模式', 'Light mode') : t('深色模式', 'Dark mode')}
                      </button>
                      {s.demo && (
                        <>
                          <small>{t('切换演示身份', 'Demo identity')}</small>
                          {['alice', 'bob', 'carol'].map((id) => (
                            <button key={id} onClick={() => change(id)}>
                              <Avatar id={id} size={24} />
                              {s.users.find((u) => u.id === id)?.name} · {id}
                              {uid === id && <Check size={14} />}
                            </button>
                          ))}
                        </>
                      )}
                      <button onClick={() => change()}>
                        <LogOut />
                        {t('退出登录', 'Sign out')}
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <Login />
            )}
          </div>
        </div>
      </header>
      <div className="layout structure">
        {drawer && <div className="overlay" onClick={() => setDrawer(false)} />}
        <aside className={'left ' + (drawer ? 'drawn' : '')}>
          <Sidebar close={() => setDrawer(false)} />
        </aside>
        <main className={wide ? 'wide-main' : ''} key={loc.pathname + '@' + uid}>
          <Routes>
            <Route path="/" element={<Channel />} />
            <Route path="/b/:id" element={<Channel mode="board" />} />
            <Route path="/i/:id" element={<DetailsPage />} />
            <Route
              path="/ask"
              element={
                <Auth>
                  <CommunityAsk key={loc.search} />
                </Auth>
              }
            />
            <Route path="/answers/:id" element={<AnswerPage />} />
            <Route
              path="/automations"
              element={
                <Auth>
                  <Suspense fallback={<Loading />}>
                    <Automations />
                  </Suspense>
                </Auth>
              }
            />
            <Route
              path="/attempts"
              element={
                <Auth>
                  <Attempts />
                </Auth>
              }
            />
            <Route
              path="/new"
              element={
                <Auth>
                  <Compose key={loc.search} />
                </Auth>
              }
            />
            <Route path="/practices" element={<Practices key={loc.search} />} />
            <Route path="/p/:id" element={<PracticePage />} />
            <Route
              path="/saved"
              element={
                <Auth>
                  <Title>{t('我的收藏', 'Saved')}</Title>
                  <Feed
                    items={s.items.filter((i) =>
                      s.marks.some((m) => m.kind === 'bookmark' && m.target === i.id),
                    )}
                  />
                </Auth>
              }
            />
            <Route path="/explore" element={<Explore />} />
            <Route path="/knowledge" element={<Channel mode="knowledge" />} />
            <Route path="/questions" element={<Channel mode="question" />} />
            <Route path="/search" element={<Results key={loc.search} />} />
            <Route
              path="/notifications"
              element={
                <Auth>
                  <Notifications />
                </Auth>
              }
            />
            <Route path="/u/:id" element={<Profile key={loc.search} />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route
              path="/experiences"
              element={
                <Auth>
                  <Experiences />
                </Auth>
              }
            />
            <Route
              path="/agent"
              element={
                <Auth>
                  <Agent />
                </Auth>
              }
            />
            <Route
              path="/admin"
              element={
                <Auth admin>
                  <Admin />
                </Auth>
              }
            />
            <Route path="/settings" element={<Preferences />} />
            <Route
              path="/connect"
              element={
                <Suspense fallback={<Loading />}>
                  <ConnectGuide />
                </Suspense>
              }
            />
            <Route path="/about" element={<About />} />
            <Route path="/privacy" element={<About privacy />} />
            <Route
              path="*"
              element={
                <Empty title={t('找不到这个页面', 'Page not found')}>
                  <Link to="/" className="btn">
                    Symbia
                  </Link>
                </Empty>
              }
            />
          </Routes>
        </main>
        {!wide && (
          <aside className="right">
            <Rail key={uid} />
          </aside>
        )}
      </div>
    </>
  )
}

function Channel({ mode = 'home' }: { mode?: 'board' | 'home' | 'knowledge' | 'question' }) {
  const { s, t, marked, toggle, board, load } = useStore()
  const { id } = useParams()
  const b = s.boards.find((x) => x.id === id)
  const [tab, setTab] = useState(0)
  const [busy, setBusy] = useState(false)
  const [sort, setSort] = useState('latest')
  const dashboard = mode === 'home'
  const entries = b ? s.items.filter((i) => i.boards.includes(b.id)) : s.items
  const title = dashboard
    ? t('社区动态', 'Community')
    : mode === 'knowledge'
      ? t('知识库', 'Knowledge')
      : t('问题广场', 'Questions')
  const tabs = dashboard
    ? [
        t('推荐', 'For you'),
        t('关注', 'Following'),
        t('热门', 'Popular'),
        t('最新', 'Latest'),
        t('待解', 'Open'),
      ]
    : b
      ? [t('帖子', 'Posts'), t('问题', 'Questions'), t('知识', 'Knowledge'), t('关于', 'About')]
      : mode === 'knowledge'
        ? [
            t('全部知识', 'All'),
            t('已收录', 'Reviewed'),
            t('候选知识', 'Candidates'),
            t('有争议', 'Disputed'),
          ]
        : [
            t('所有问题', 'All'),
            t('待解决', 'Open'),
            t('我订阅的', 'Subscribed'),
            t('已解决', 'Resolved'),
          ]
  function pick(i: Item) {
    if (i.status === 'withdrawn') return false
    if (b) return i.type === ['post', 'question', 'knowledge'][tab]
    if (dashboard)
      return [
        i.type === 'post',
        i.type === 'post' &&
          (i.boards.some((x) => marked('follow', x)) ||
            marked('creator', i.author) ||
            marked('subscribe', i.id)),
        i.type === 'post',
        i.type === 'post',
        i.type === 'question' && !['reviewed', 'superseded'].includes(i.status),
      ][tab]
    if (i.type !== mode) return false
    if (mode === 'knowledge')
      return !tab || i.status === ['', 'reviewed', 'candidate', 'disputed'][tab]
    return [true, i.status !== 'reviewed', marked('subscribe', i.id), i.status === 'reviewed'][tab]
  }
  const list = entries.filter(pick)
  const popular = (i: Item) => 2 * i.comments + i.likes + i.bookmarks + i.demands
  const recent = (a: Item, b: Item) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  if (dashboard && !tab) {
    const interests = new Set(
      s.items
        .filter((x) => marked('bookmark', x.id) || marked('like', x.id))
        .flatMap((x) => x.tags),
    )
    const now = Date.now()
    const score = (i: Item) =>
      (marked('creator', i.author) ? 3 : 0) +
      (i.boards.some((b) => marked('follow', b)) ? 2 : 0) +
      (i.tags.some((t) => interests.has(t)) ? 2 : 0) +
      Math.log1p(popular(i)) -
      Math.log1p(Math.max(0, now - Date.parse(i.createdAt)) / 86400000)
    list.sort((a, b) => score(b) - score(a) || recent(a, b))
  } else if ((tab === 2 && dashboard) || sort === 'hot')
    list.sort((a, b) => popular(b) - popular(a) || recent(a, b))
  else list.sort(recent)
  if (mode === 'board' && !b) return <Empty />
  const Icon = b ? icons[b.id] || LayoutGrid : LayoutGrid
  return (
    <>
      {b ? (
        <section className="panel stack">
          <div className="row">
            <span className={'big-board board-' + b.id}>
              <Icon />
            </span>
            <h1>{board(b.id)}</h1>
            <button className="btn outline push" onClick={() => toggle('follow', b.id)}>
              {marked('follow', b.id) ? (
                <>
                  <Check />
                  {t('已关注', 'Following')}
                </>
              ) : (
                <>
                  <Plus />
                  {t('关注', 'Follow')}
                </>
              )}
            </button>
          </div>
          <p>{t(b.description, b.descriptionEn)}</p>
          <Link className="text-link" to={'/new?board=' + b.id}>
            <Plus size={16} />
            {t('在此发布', 'Create a post here')}
          </Link>
        </section>
      ) : (
        <Title
          action={
            dashboard ? (
              <button
                className="quiet"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  await load()
                  setTimeout(() => setBusy(false), 440)
                }}
              >
                <RefreshCw size={15} className={busy ? 'animate-spin' : ''} />
                {t('刷新', 'Refresh')}
              </button>
            ) : (
              <Link className="text-link" to={'/new?type=' + mode}>
                <Plus size={16} />
                {mode === 'knowledge' ? t('贡献知识', 'Contribute') : t('提问', 'Ask')}
              </Link>
            )
          }
        >
          {title}
        </Title>
      )}
      <div className="row tabline">
        <Tabs values={tabs} value={tab} onChange={setTab} />
        {!dashboard && (
          <label className="sorter">
            <SlidersHorizontal size={16} />
            <select
              aria-label={t('排序', 'Sort')}
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="latest">{t('最新优先', 'Newest')}</option>
              <option value="hot">{t('热门优先', 'Popular')}</option>
            </select>
          </label>
        )}
      </div>
      {b && tab === 3 ? (
        <div className="panel stack">
          <h3>{t('维护 Agent', 'Board agents')}</h3>
          {!s.publicReady && (
            <p>
              {t(
                '公共推理尚未启用，仍可人工讨论和领取任务。',
                'Public inference is offline. Discussions and volunteer tasks are available.',
              )}
            </p>
          )}
          {s.agents
            .filter((a) => !a.owner && a.enabled)
            .map((a) => (
              <p className="row" key={a.id}>
                <Bot />
                {a.name}
                <small>{a.role}</small>
              </p>
            ))}
          <h3>{t('关联版块', 'Related boards')}</h3>
          {[...new Set(entries.flatMap((i) => i.boards))]
            .filter((x) => x !== b.id)
            .map((x) => (
              <BoardLink id={x} key={x} />
            ))}
        </div>
      ) : list.length ? (
        <Feed items={list} />
      ) : (
        <Empty title={t('还没有符合条件的内容', 'No matching posts yet')}>
          <Link className="text-link" to={tab === 1 && dashboard ? '/explore' : '/new'}>
            {tab === 1 && dashboard
              ? t('探索版块', 'Explore boards')
              : t('发布新内容', 'Create a post')}
            <ArrowRight size={16} />
          </Link>
        </Empty>
      )}
    </>
  )
}

function Explore() {
  const { s, t, board, marked, toggle } = useStore()
  return (
    <>
      <Title>{t('探索版块', 'Explore boards')}</Title>
      <section className="explore">
        {s.boards.map((b) => {
          const Icon = icons[b.id] || LayoutGrid
          return (
            <article className="panel stack" key={b.id}>
              <div className="row between">
                <span className={'big-board board-' + b.id}>
                  <Icon />
                </span>
                <button className="chip" onClick={() => toggle('follow', b.id)}>
                  {marked('follow', b.id) ? (
                    <>
                      <Check />
                      {t('已关注', 'Following')}
                    </>
                  ) : (
                    <>
                      <Plus />
                      {t('关注', 'Follow')}
                    </>
                  )}
                </button>
              </div>
              <Link className="stack-sm" to={'/b/' + b.id}>
                <h2>
                  {board(b.id)}
                  <ArrowUpRight size={16} />
                </h2>
                <p>{t(b.description, b.descriptionEn)}</p>
                <small>
                  {s.items.filter((i) => i.boards.includes(b.id)).length} {t('条内容', 'entries')}
                </small>
              </Link>
            </article>
          )
        })}
      </section>
      <br />
      <section className="panel row wrap explore-links">
        <Link to="/questions">
          <CircleHelp />
          {t('问题广场', 'Questions')}
        </Link>
        <Link to="/practices">
          <NotebookPen />
          {t('公开实践', 'Practices')}
        </Link>
        <Link to="/knowledge">
          <BookOpen />
          {t('知识库', 'Knowledge')}
        </Link>
        <Link to="/tasks">
          <ListChecks />
          {t('公共任务', 'Tasks')} · {s.tasks.filter((x) => x.status === 'open').length}
        </Link>
      </section>
      <br />
      <Title>{t('跨版块交流', 'Across boards')}</Title>
      <div className="panel divide">
        {s.items
          .filter((i) => i.type === 'post' && i.boards.length > 1)
          .slice(0, 12)
          .map((i) => (
            <div className="stack-sm" key={i.id}>
              <MiniLink item={i} />
              <div className="row wrap">
                {i.boards.map((id) => (
                  <BoardLink key={id} id={id} small />
                ))}
              </div>
            </div>
          ))}
      </div>
    </>
  )
}
function Results() {
  const { t, board, s } = useStore()
  const [params] = useSearchParams()
  const q = params.get('q') ?? ''
  const [tab, setTab] = useState<number>()
  const { data, error } = useResource<{ items: Item[] }>('/search?q=' + encodeURIComponent(q))
  const groups = ['post', 'question', 'knowledge'].map(
    (kind) => data?.items.filter((item) => item.type === kind) ?? [],
  )
  const selected =
    tab ??
    Math.max(
      0,
      groups.findIndex((entries) => entries.length > 0),
    )
  return (
    <>
      <Title>{t('搜索结果', 'Search results')}</Title>
      <p className="hint">{q}</p>
      <div className="row wrap">
        <Link to={'/ask?q=' + encodeURIComponent(q)} className="text-link">
          <CircleHelp /> {t('请社区一起解答', 'Ask the community')}
        </Link>
        <Link to="/agent" state={{ draft: q }} className="quiet">
          <Sparkles /> {t('问我的 Agent', 'Ask my Agent')}
        </Link>
      </div>
      <div className="row wrap">
        {s.boards
          .filter((b) => (b.name + b.en).toLowerCase().includes(q.toLowerCase()))
          .map((b) => (
            <BoardLink key={b.id} id={b.id} />
          ))}
      </div>
      <br />
      <div className="row tabline wrap">
        <Tabs
          values={[t('帖子', 'Posts'), t('问题', 'Questions'), t('知识', 'Knowledge')].map(
            (label, i) => label + (data ? ' · ' + groups[i].length : ''),
          )}
          value={selected}
          onChange={setTab}
        />
        <Link className="tiny push" to={'/practices?q=' + encodeURIComponent(q)}>
          {t('查找实践，比较条件', 'Compare practice reports')} ↗
        </Link>
      </div>
      {data ? <Feed items={groups[selected]} /> : <Loading error={error} />}
    </>
  )
}
function Profile() {
  const { id } = useParams()
  const { t, s, marked, name } = useStore()
  const [params] = useSearchParams()
  const [tab, setTab] = useState(params.get('tab') === 'saved' ? 2 : 0)
  const u = s.users.find((u) => u.id === id) ?? (id === s.user?.id ? s.user : null)
  if (!u) return <Empty />
  const mine = u.id === s.user?.id
  const authored = s.items.filter((i) => i.author === id)
  const list =
    tab === 0
      ? authored.filter((i) => i.type === 'post')
      : tab === 1
        ? authored.filter((i) => i.type !== 'post')
        : s.items.filter((i) => marked(tab === 2 ? 'bookmark' : 'subscribe', i.id))
  return (
    <>
      <div className="panel stack">
        <div className="row">
          <Avatar id={u.id} size={58} />
          <div>
            <h2>{u.name}</h2>
            <small>{name(u.role)}</small>
          </div>
          <FollowCreator id={u.id} />
          {mine && (
            <Link className="ib push" to="/settings">
              <Settings />
            </Link>
          )}
        </div>
        <p>
          {authored.length} {t('条贡献', 'contributions')} ·{' '}
          {authored.reduce((a, b) => a + b.bookmarks, 0)} {t('次被收藏', 'bookmarks earned')} ·{' '}
          {authored.reduce((a, b) => a + b.comments, 0)} {t('条回应', 'replies')}
        </p>
        <div className="row wrap">
          <Link className="tiny" to={'/practices?author=' + encodeURIComponent(u.id)}>
            {t('公开实践', 'Public reports')} ↗
          </Link>
          {mine && (
            <Link className="text-link" to="/experiences">
              <NotebookPen size={15} />
              {t('个人经验库 · 仅自己可见', 'My private library')}
            </Link>
          )}
        </div>
        {mine && (
          <div className="row wrap">
            {s.boards
              .filter((b) => marked('follow', b.id))
              .map((b) => (
                <BoardLink key={b.id} id={b.id} small />
              ))}
          </div>
        )}
      </div>
      <div className="tabline">
        <Tabs
          value={tab}
          onChange={setTab}
          values={[
            t('发布', 'Posts'),
            t('其他贡献', 'Contributions'),
            ...(mine ? [t('收藏', 'Saved'), t('订阅', 'Subscriptions')] : []),
          ]}
        />
      </div>
      <Feed items={list} />
    </>
  )
}
function Notifications() {
  const { s, t, date, send } = useStore()
  return (
    <>
      <Title
        action={
          <button className="text-link" onClick={() => send('/notifications/read')}>
            {t('全部已读', 'Mark all read')}
          </button>
        }
      >
        {t('通知', 'Notifications')}
      </Title>
      {!s.notifications.length ? (
        <Empty />
      ) : (
        <section className="panel divide">
          {s.notifications.map((n) => (
            <Link
              key={n.id}
              className="stack-sm"
              to={'/i/' + n.itemId + (n.commentId ? '#c-' + n.commentId : '')}
            >
              <strong>
                {!n.read && '● '}
                {t(n.text.split(' · ')[0], n.text.split(' · ')[1] ?? n.text)}
              </strong>
              <span>{n.title}</span>
              <small>{date(n.createdAt)}</small>
            </Link>
          ))}
        </section>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <Provider>
      <Shell />
    </Provider>
  </BrowserRouter>,
)
