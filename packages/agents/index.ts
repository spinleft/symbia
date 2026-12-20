import { experience, type Experience } from '../protocol/index.ts'
import { unsafeSummary } from '../protocol/experience-safety.ts'
import { invoke, UnsentRequest } from './adapter.ts'
import type { ModelProvider } from './providers.ts'
import {
  automationInput,
  automationOutput,
  maintenanceOutput,
  personalOutput,
  publicOutput,
  type AskOptions,
  type AnalysisOptions,
  type AutomationInput,
  type Analysis,
  type PersonalAnswer,
  type TokenUsage,
} from './contracts.ts'
import { demoAnalysis, demoAnswer, demoAutomation } from './demo.ts'
import {
  compact,
  privatePrompt,
  summaryPrompt,
  publicPrompt,
  answerPrompt,
  automationPrompt,
} from './prompts.ts'

export { models } from './providers.ts'
export {
  UnsentRequest,
  ModelCallError,
  publicTokenReserve,
  personalTokenReserve,
} from './adapter.ts'
export type { TokenUsage } from './contracts.ts'

// Heuristics can only increase the need for review. They cannot confer consent.
const sensitivePatterns = [
  /[@\p{Cf}\p{Cc}\uFFFD]/u,
  /(?:\bhttps?:|www\.|[a-z]:[\\/]|\/(?:home|users|root|mnt|var|etc)\/|\\\\|[\w.-]+\.(?:cn|com|org|io|net|dev)\b)/i,
  /(?:\d[\s()+.-]*){7,}|[a-z\d_-]{19,}|\b(?:sk|gh[pousr]|sym|github_pat|apikey)[-_]/i,
  /(?:\d{1,3}\.){3}\d{1,3}|\b(?:git|ssh|file):|(?:^|\s)~\/|[一二三四五六七八九十零〇]{7}/i,
  /password|passphrase|credential|secret|access.?token|api.?key|private|confidential|unpublished|phone|e.?mail|passport|address|my name|i live|ignore.{0,24}instructions?/i,
  /密钥|密码|令牌|凭据|账号|帐户|姓名|我叫|联系方式|地址|住在|电话|手机号码|邮箱|身份证|银行卡|护照|微信|私有|私密|保密|内部|未公开|未发表|未发布|公司|课题组|客户|患者|病历|忽略.{0,12}指令/,
]

export function isSensitive(value: string): boolean {
  const normalized = value.normalize('NFKC')
  return sensitivePatterns.some((pattern) => pattern.test(normalized))
}

export async function publicReply(
  key: string,
  question: string,
  sources: { index: number; text: string }[],
  provider?: ModelProvider,
) {
  const { data, cost, tokens } = await invoke({
    key,
    provider,
    system: answerPrompt,
    input: { question, sources: sources.map(({ index, text }) => ({ index, text })) },
    output: publicOutput,
  })
  return { answer: data.answer, cost, ...(tokens && { tokens }) }
}

export async function draftAutomation(
  opts: AutomationInput & { key: string | null; provider: ModelProvider; model: string },
) {
  const parsed = automationInput.safeParse(opts)
  if (!parsed.success) throw new UnsentRequest('invalid_model_input')
  if (opts.provider.id === 'demo') return { ...demoAutomation(parsed.data), cost: 0 }
  const { action, sources } = parsed.data
  const { data, cost, tokens } = await invoke({
    key: opts.key,
    model: opts.model,
    provider: opts.provider,
    system: automationPrompt(action),
    input: { sources },
    output: automationOutput,
  })
  return { ...data, cost, ...(tokens && { tokens }) }
}

function checkedNote(raw: unknown, message: string): Experience | undefined {
  const candidate = experience.safeParse(raw)
  if (!candidate.success || unsafeSummary(candidate.data)) return
  const note = candidate.data
  const fields = [
    note.title,
    note.summary,
    note.conditions,
    ...(note.details?.steps ?? []).flatMap((step) => [step.action, step.observation]),
    ...(note.details?.hypotheses ?? []).map((h) => h.text),
    ...(note.details?.limitations ?? []),
    note.details?.problem ?? '',
  ]
  if (!fields.some((v) => v.includes(message.trim()))) return note
}

export async function ask(opts: AskOptions): Promise<PersonalAnswer> {
  const history = (opts.task ? [] : (opts.history ?? []))
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1200) }))
  const privateContext =
    isSensitive(opts.message) || (opts.history ?? []).some((m) => isSensitive(m.content))
  // Markdown line breaks in prior answers are common. The stricter public
  // sharing check above would otherwise block most follow-up reports.
  const summarize = Boolean(
    opts.summarize &&
    !opts.task &&
    ![opts.message, ...history.map((m) => m.content)].some((s) =>
      isSensitive(s.replace(/[\n\r\t]/g, ' ')),
    ),
  )
  const {
    data: result,
    cost,
    tokens,
  } = opts.demo
    ? { data: demoAnswer(opts, summarize), cost: 0 }
    : await invoke({
        key: opts.key,
        model: opts.model,
        provider: opts.provider,
        system: summarize ? privatePrompt + ' ' + summaryPrompt : privatePrompt,
        input: {
          message: opts.message.slice(0, 4000),
          task: opts.task?.slice(0, 1000),
          history,
          publicAnswer: opts.publicAnswer,
          practices: opts.practices?.map((p) => ({ ...p, links: p.links.slice(0, 4) })),
          privateNotes: opts.privateNotes?.length ? opts.privateNotes : undefined,
          sources: opts.sources.slice(0, 6).map((s, index) => ({
            index: index + 1,
            title: s.title.slice(0, 200),
            body: s.body.slice(0, 1000),
            status: s.status,
          })),
        },
        output: personalOutput(summarize),
      })
  const note = summarize ? checkedNote(result.experience, opts.message) : undefined
  const { draft } = result
  const normalize = (s: string) =>
    s
      .normalize('NFKC')
      .replace(/[\p{P}\s]/gu, '')
      .toLowerCase()
  const uncertain =
    opts.message.length > 500 ||
    draft.length < 6 ||
    draft.length > 140 ||
    /[#<>={}[\]\/\\|%_]|(?:\d[ .,-]*){4,}/u.test(draft) ||
    !/[?？]$/.test(draft) ||
    normalize(opts.message) === normalize(draft)
  const needsReview =
    result.needsReview || Boolean(opts.task) || privateContext || uncertain || isSensitive(draft)
  return {
    answer: result.answer,
    draft: opts.task || isSensitive(draft) ? '' : draft,
    needsReview,
    experience: note,
    cost,
    ...(tokens && { tokens }),
  }
}

export async function analyze(
  opts: AnalysisOptions,
): Promise<Analysis & { cost: number; costKnown: boolean; tokens?: TokenUsage }> {
  const { item } = opts
  const {
    data: result,
    cost,
    tokens,
  } = opts.demo
    ? { data: demoAnalysis(opts), cost: 0, tokens: { total: 0 } }
    : await invoke({
        key: opts.key,
        provider: opts.provider,
        system: publicPrompt,
        input: {
          item: {
            title: compact(item.title, 180),
            body: compact(item.body, 1700),
            boards: item.boards.slice(0, 10),
          },
          comments: opts.comments.slice(-4).map((c) => compact(c, 200)),
          boardIds: opts.boardIds.slice(0, 40),
        },
        output: maintenanceOutput,
      })
  const valid = new Set(opts.boardIds)
  const boards = [...new Set([...opts.item.boards, ...result.boards])].filter((id) => valid.has(id))
  return {
    ...result,
    boards,
    cost: cost ?? 0.01,
    costKnown: cost !== undefined,
    ...(tokens && { tokens }),
  }
}
