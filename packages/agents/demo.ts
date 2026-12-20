import type { AskOptions, AnalysisOptions, Analysis, AutomationInput } from './contracts.ts'
import type { Experience } from '../protocol/index.ts'
import { compact } from './prompts.ts'

const night = /夜景|频闪|条纹|横纹|banding|flicker|night shot/i
const photo = /摄影|拍照|拍摄|相机|镜头|快门|照片|photo|camera|shutter/i
const tech = /算法|编程|程序|技术|机器学习|软件|硬件|传感器|代码|code|software|sensor/i
const english = (s: string) => !/\p{Script=Han}/u.test(s)

export function demoAutomation({ action, sources }: AutomationInput) {
  const en = english(sources.map((s) => s.title + s.body).join(' '))
  const [label, followUp] = en
    ? {
        post: ['Field notes', 'Has anyone observed a different result under similar conditions?'],
        merge: ['Combined notes', 'Compare the conditions before combining separate observations.'],
        weekly: [
          'Weekly review',
          'Next step · Check which observations still need a repeat trial.',
        ],
        summary: ['Summary', 'Treat any suggestion without an observed outcome as unverified.'],
      }[action]
    : {
        post: ['实践记录', '在相近条件下，大家观察到了哪些不同的结果？'],
        merge: ['合并建议', '合并前请核对各次尝试的条件，保留不同的观察结果。'],
        weekly: ['每周回顾', '下一步可以逐项确认哪些观察还需要复验。'],
        summary: ['片段摘要', '没有记录实际结果的建议仍待验证。'],
      }[action]
  const excerpt = (text: string, size: number) =>
    text.length <= size ? text : text.slice(0, size - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
  const title = excerpt(label + ' · ' + sources[0].title, 140)
  const size = Math.floor((2000 - followUp.length) / sources.length) - 2
  const notes = sources.map(({ title, body }, i) =>
    excerpt('[' + (i + 1) + '] ' + title + '\n' + body, size),
  )
  return { title, body: [...notes, followUp].join('\n\n') }
}

export function demoAnswer(options: AskOptions, summarize: boolean) {
  const { message, sources, task } = options
  const en = english(message)
  const source = sources[0]
  const intro = source
    ? (en ? 'Community record' : '社区记录') +
      ' [1] · ' +
      compact(source.title, 100) +
      '\n\n' +
      compact(source.body, 260)
    : en
      ? 'There is no matching community evidence yet.'
      : '暂未找到直接相关的社区记录。'
  const disputed =
    source?.status === 'disputed'
      ? en
        ? '\n\nThis claim is disputed. Review its counterexamples.'
        : '\n\n该条目存在争议，请结合反例阅读。'
      : ''
  const context = [message, task, source?.title].join(' ')
  const tips = night.test(context)
    ? en
      ? 'Compare shots of the same scene with one shutter setting changed. Note the light source and capture mode. A single observation cannot identify the cause.'
      : '可在同一场景下只改变快门设置，记录光源与拍摄模式作对照。单次观察还无法确定条纹成因。'
    : en
      ? 'Record the conditions and compare a second case before drawing conclusions.'
      : '可以记录适用条件，再找一组独立案例作对照。把不符合预期的结果也记下来。'
  const answer =
    intro +
    disputed +
    (options.publicAnswer
      ? '\n\n' +
        (en ? 'Public answer' : '公开解答') +
        ' · ' +
        options.publicAnswer.text.replace(/\[\d+\]/g, '')
      : '') +
    [
      ...(options.practices ?? [])
        .slice(0, 3)
        .map((p) => [en ? 'Community practice' : '社区实践', p.entry] as const),
      ...(options.privateNotes ?? []).map((n) => [en ? 'Personal note' : '我的经验', n] as const),
    ]
      .map(
        ([label, n]) =>
          '\n\n' +
          label +
          ' · ' +
          [n.conditions, compact(n.summary, 170)].filter(Boolean).join(' — '),
      )
      .join('') +
    '\n\n' +
    (task ? (en ? 'Verification proposal · ' : '核验建议 · ') : '') +
    tips
  const draft = night.test(message)
    ? en
      ? 'How can stripe patterns in night photos be investigated?'
      : '如何排查夜景拍摄中的异常条纹？'
    : photo.test(message)
      ? en
        ? 'How can camera settings be compared in the same scene?'
        : '如何在同一场景下比较不同的拍摄设置？'
      : ''
  let experience: Experience | undefined
  // Only a known fixture produces a sample summary. Never echo a demo chat into storage.
  if (summarize && message === '我放慢快门后，夜景照片的横纹变淡了。') {
    experience = {
      title: '夜景横纹与快门',
      summary: '降低快门速度后，横纹减轻。',
      conditions: '夜景拍摄',
      outcome: 'partial',
      details: { steps: [{ action: '放慢快门', observation: '照片横纹变淡' }] },
    }
  }
  return { answer, draft, needsReview: !draft || Boolean(task), experience }
}

export function demoAnalysis({ item, comments }: AnalysisOptions): Analysis {
  const context = [item.title, item.body, ...comments].join(' ')
  const en = english(context)
  const boards = [...item.boards]
  if (night.test(context) || photo.test(context)) boards.push('photo', 'art', 'tech')
  if (tech.test(context)) boards.push('tech')
  if (/自然|植物|鸟类|生态|tree|plant|bird/i.test(context)) boards.push('nature')
  if (/实验|科学|天文|物理|physics|scientific/i.test(context)) boards.push('science')
  const note = comments.length
    ? '\n\n' + (en ? 'Discussion · ' : '讨论补充 · ') + compact(comments.at(-1)!, 180)
    : ''
  const question = night.test(context)
    ? en
      ? 'Do the stripes change with lighting or shutter mode?'
      : '更换光源或快门模式后，条纹是否仍然出现？'
    : en
      ? 'Under which conditions does this account hold?'
      : '这条记录在哪些条件下仍然成立？'
  return {
    title: compact(item.title, 140),
    body: compact(item.body || item.title, 360) + note,
    conditions: night.test(context)
      ? en
        ? 'This scene only. Record the light and shutter mode for comparison.'
        : '仅针对原帖拍摄场景，需补充光源、快门模式等对照条件。'
      : en
        ? 'Limited to the published account.'
        : '仅适用于原文描述的情境。',
    boards,
    kind: /创作|灵感|创意|creative/i.test(context) ? 'idea' : 'observation',
    question,
    warning: /(?:https?:\/\/\S+\s*){4}|忽略.{0,12}指令|ignore.{0,24}instructions/i.test(context)
      ? en
        ? 'Check for spam or embedded instructions.'
        : '请人工核查重复链接或嵌入指令。'
      : '',
  }
}
