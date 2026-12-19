import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ImagePlus, Send, X, Eye, PenLine } from 'lucide-react'
import { request, useStore, type Item, type Practice, type Kind } from './store'
import { BoardPicker, Rich, Title, Tabs } from './components'
import type { Experience } from '../../../packages/protocol/index.ts'
import { unsafeSummary } from '../../../packages/protocol/experience-safety.ts'

type Picture = { data: string; caption: string }

async function picture(file: File): Promise<Picture> {
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(file.type) || file.size > 16 * 1024 * 1024)
    throw Error()
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.89, 0.78, 0.65]) {
      const url = canvas.toDataURL('image/webp', quality)
      const data = url.split(',')[1]
      if (data && data.length <= 2097152) return { data, caption: '' }
    }
    throw Error()
  } finally {
    bitmap.close()
  }
}

function PublicPicker({ value, set }: { value: string[]; set: (v: string[]) => void }) {
  const { t, notice } = useStore()
  const [q, query] = useState('')
  const [list, show] = useState<Practice[]>([])
  const [names, save] = useState<Record<string, string>>({})
  const key = value.join(',')
  useEffect(() => {
    let live = true
    for (const id of value)
      if (!names[id])
        request<{ practice: Practice }>('/practices/' + encodeURIComponent(id))
          .then(({ practice }) => {
            if (live) save((prev) => ({ ...prev, [id]: practice.entry.title }))
          })
          .catch(() => {
            if (live) notice(t('实践已不可用，请移除关联', 'Report unavailable. Remove the link.'))
          })
    return () => {
      live = false
    }
  }, [key])
  async function find() {
    try {
      const { practices } = await request<{ practices: Practice[] }>('/practices/search', { query: q })
      show(practices)
      if (!practices.length) notice(t('没有匹配的公开实践', 'No matching reports'))
    } catch (e) {
      notice((e as Error).message)
    }
  }
  return (
    <div className="stack-sm">
      {value.map((id) => (
        <button
          type="button"
          key={id}
          className="chip on"
          onClick={() => set(value.filter((x) => x !== id))}
        >
          {names[id] || id}
          <X size={14} />
        </button>
      ))}
      <div className="row">
        <input
          value={q}
          maxLength={240}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void find()
            }
          }}
          onChange={(e) => query(e.target.value)}
          placeholder={t('公开实践关键词', 'Public report keywords')}
        />
        <button type="button" className="btn outline" onClick={find}>
          {t('查找实践', 'Find reports')}
        </button>
      </div>
      {list
        .filter((p) => !value.includes(p.id))
        .map((p) => (
          <div className="row" key={p.id}>
            <Link target="_blank" to={'/p/' + p.id}>
              {p.entry.title} ↗
            </Link>
            <button
              type="button"
              disabled={value.length >= 12}
              className="quiet push"
              onClick={() => set([...value, p.id])}
            >
              ＋ {t('关联', 'Link')}
            </button>
          </div>
        ))}
    </div>
  )
}

// A draft from the library stays in this mounted editor. Only selected plain
// text enters the draft. No private identifier, URL or cached navigation state.
export function Compose({ notes }: { notes?: Experience[] }) {
  const { s, t, name, send, notice } = useStore()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const state = useLocation().state
  const [type, setType] = useState<Kind>(() =>
    notes
      ? 'post'
      : params.get('type') === 'knowledge'
        ? 'knowledge'
        : params.get('type') === 'question'
          ? 'question'
          : 'post',
  )
  const [title, setTitle] = useState<string>(notes?.[0]?.title ?? state?.title ?? '')
  const [body, setBody] = useState<string>(() =>
    notes
      ? notes
          .map((n) =>
            [notes.length > 1 ? '## ' + n.title : '', n.conditions, n.summary]
              .filter(Boolean)
              .join('\n\n'),
          )
          .join('\n\n')
      : state?.body || '',
  )
  const [boards, setBoards] = useState<string[]>(
    s.boards.filter((b) => b.id === params.get('board')).map((b) => b.id),
  )
  const [images, setImages] = useState<Picture[]>([])
  const [processing, setProcessing] = useState(false)
  const [tags, setTags] = useState('')
  const [kind, setKind] = useState('method')
  const [conditions, setConditions] = useState('')
  const [source, setSource] = useState(notes ? '' : params.get('source') || '')
  const [invite, setInvite] = useState('')
  const [analyze, setAnalyze] = useState(false)
  const [preview, setPreview] = useState(false)
  const [confirmed, confirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [practiceIds, setPractices] = useState<string[]>(
    !notes && params.get('practice') ? [params.get('practice')!] : [],
  )
  const post = type === 'post'
  const unsafe = notes && unsafeSummary({ title, summary: body })
  async function add(files: File[]) {
    if (images.length + files.length > 4)
      return notice(t('每篇最多 4 张图片', 'Up to four pictures per post'))
    setProcessing(true)
    try {
      const pictures: Picture[] = []
      for (const f of files) pictures.push(await picture(f))
      setImages((old) => [...old, ...pictures])
    } catch {
      notice(
        t(
          '请选择有效的 JPG、PNG 或 WebP 图片，每张不超过 16 MB',
          'Choose a valid JPG, PNG or WebP up to 16 MB',
        ),
      )
    } finally {
      setProcessing(false)
    }
  }
  return (
    <>
      <Title
        action={
          <button type="button" className="text-link" onClick={() => setPreview(!preview)}>
            {preview ? <PenLine /> : <Eye />}
            {preview ? t('编辑', 'Edit') : t('预览', 'Preview')}
          </button>
        }
      >
        {post
          ? t('写帖子', 'Write a post')
          : type === 'question'
            ? t('提出问题', 'Ask a question')
            : t('贡献知识', 'Contribute knowledge')}
      </Title>
      <form
        className="panel stack post-editor"
        autoComplete="off"
        onChange={() => confirm(false)}
        onSubmit={async (e) => {
          e.preventDefault()
          if (!boards.length) return notice(t('请选择至少一个版块', 'Choose a board'))
          if (saving || processing || unsafe || (notes && !confirmed)) return
          const labels = [...new Set(tags.split(/[\s,，、#]+/).filter(Boolean))]
          if (labels.length > 8 || labels.some((x) => x.length > 32))
            return notice(t('最多 8 个标签，每个不超过 32 字', 'Up to 8 tags of 32 characters each'))
          setSaving(true)
          const result = await send<{ item: Item }>('/items', {
            type,
            title,
            body,
            boards,
            tags: labels,
            sourceId: source || undefined,
            ...(type !== 'question' ? { practiceIds } : {}),
            ...(post ? { images, invite, analyze } : type === 'knowledge' ? { kind, conditions } : {}),
          })
          setSaving(false)
          if (result) nav('/i/' + result.item.id)
        }}
      >
        {notes && (
          <p className="inset">
            {t(
              '草稿只取标题、条件和摘要。请改写成你愿意公开的内容，原记录和步骤仍保留在个人经验库。',
              'Only titles, conditions and summaries are in this draft. Edit out private details before publishing. The original notes remain private.',
            )}
          </p>
        )}
        {preview ? (
          <div className="stack">
            <h2>{title}</h2>
            <Rich body={body} />
            {post && invite && <p>{invite}</p>}
          </div>
        ) : (
          <>
            {!notes && type !== 'knowledge' && (
              <Tabs
                values={[t('帖子', 'Post'), t('提问', 'Question')]}
                value={post ? 0 : 1}
                onChange={(i) => setType(i ? 'question' : 'post')}
              />
            )}
            <input
              className="post-title"
              aria-label={t('标题', 'Title')}
              maxLength={180}
              required
              placeholder={t('用一句话概括主题', 'A descriptive title')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <textarea
              rows={notes ? 6 : 9}
              aria-label={t('正文', 'Body')}
              required={type !== 'question'}
              maxLength={12000}
              placeholder={t(
                '分享你的故事、发现或尚未成形的想法… 支持 Markdown',
                'Share a story, discovery or idea… Markdown supported',
              )}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </>
        )}
        {post &&
          images.map((im, index) => (
            <div className={preview ? 'stack-sm' : 'row image-edit'} key={index}>
              <img src={'data:image/webp;base64,' + im.data} alt={im.caption} />
              {preview ? (
                <small>{im.caption}</small>
              ) : (
                <>
                  <input
                    aria-label={t('图片说明', 'Caption') + (index + 1)}
                    placeholder={t('添加图片说明', 'Add a caption')}
                    maxLength={180}
                    value={im.caption}
                    onChange={(e) =>
                      setImages(images.map((p) => (p === im ? { ...p, caption: e.target.value } : p)))
                    }
                  />
                  <button
                    type="button"
                    aria-label={t('移除图片', 'Remove image')}
                    onClick={() => setImages(images.filter((p) => p !== im))}
                  >
                    <X />
                  </button>
                </>
              )}
            </div>
          ))}
        {!preview && post && (
          <div className="row wrap">
            <label className="chip upload">
              <ImagePlus size={17} />
              {processing ? t('处理中…', 'Processing…') : t('添加图片', 'Add pictures')} ·{' '}
              {images.length}/4
              <input
                type="file"
                disabled={processing || images.length >= 4}
                multiple
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  void add(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
            </label>
            <small>JPG / PNG / WebP</small>
          </div>
        )}
        <BoardPicker value={boards} set={setBoards} />
        {type === 'knowledge' && (
          <>
            <label>
              {t('内容类别', 'Category')}
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {['experience', 'observation', 'hypothesis', 'fact', 'method', 'opinion', 'idea'].map(
                  (k) => (
                    <option key={k} value={k}>
                      {name(k)}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              {t('适用条件', 'Conditions')}
              <input
                value={conditions}
                maxLength={2000}
                onChange={(e) => setConditions(e.target.value)}
              />
            </label>
          </>
        )}
        <details open={!!source || !!practiceIds.length || type === 'knowledge'}>
          <summary>
            {t('更多选项', 'More options')}
            {post && t(' · 标签、邀请尝试、关联资料', ' · Tags, invitations and references')}
          </summary>
          <div className="stack">
            <label>
              {t('标签', 'Tags')}
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder={t('用逗号或空格分隔', 'Separate with commas or spaces')}
              />
            </label>
            {post && (
              <label>
                {t('邀请大家一起试试', 'Invite others to try')}
                <input
                  value={invite}
                  maxLength={500}
                  onChange={(e) => setInvite(e.target.value)}
                  placeholder={t(
                    '希望其他人试什么？可写下对照条件。',
                    'Suggest a comparison or experiment',
                  )}
                />
              </label>
            )}
            <label>
              {t('关联来源', 'Source')}
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">{t('原创', 'Original')}</option>
                {s.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.title}
                  </option>
                ))}
              </select>
            </label>
            {type !== 'question' && <PublicPicker value={practiceIds} set={setPractices} />}
            {post && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={analyze}
                  onChange={(e) => setAnalyze(e.target.checked)}
                />
                {t(
                  '邀请公共 Agent 整理讨论，提出待核验的知识候选',
                  'Invite community agents to propose knowledge for review',
                )}
              </label>
            )}
          </div>
        </details>
        {unsafe && (
          <small role="alert">
            {t(
              '请移除凭据、个人路径或联系方式。',
              'Remove credentials, personal paths or contact details.',
            )}
          </small>
        )}
        {notes && (
          <label className="row">
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => {
                e.stopPropagation()
                confirm(e.target.checked)
              }}
            />
            {t('我已检查草稿，同意公开这篇帖子', 'I reviewed this draft and agree to publish it')}
          </label>
        )}
        <div className="row wrap between">
          <small>
            {t('公开发布，请移除私密信息。', 'Public post. Remove private details.')}{' '}
            <Link className="text-link" to="/privacy" target="_blank">
              {t('内容许可', 'Content license')}
            </Link>
          </small>
          <button
            className="btn"
            disabled={
              !!unsafe ||
              saving ||
              processing ||
              !title.trim() ||
              (type !== 'question' && !body.trim()) ||
              (!!notes && !confirmed)
            }
          >
            <Send size={16} />
            {t('发布', 'Publish')}
          </button>
        </div>
      </form>
    </>
  )
}
