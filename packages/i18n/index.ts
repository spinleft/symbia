export type Lang = 'zh' | 'en'
export type Translate = (zh: string, en: string) => string
export function translator(lang: Lang): Translate {
  return (zh, en) => (lang === 'zh' ? zh : en)
}

const labels: Record<string, [string, string]> = {
  post: ['帖子', 'Post'],
  question: ['问题', 'Question'],
  knowledge: ['知识', 'Knowledge'],
  observation: ['观察', 'Observation'],
  hypothesis: ['假设', 'Hypothesis'],
  fact: ['事实陈述', 'Statement'],
  method: ['方法', 'Method'],
  experience: ['经验', 'Experience'],
  opinion: ['观点', 'Opinion'],
  idea: ['创意', 'Idea'],
  draft: ['草稿', 'Draft'],
  candidate: ['候选知识', 'Candidate'],
  reviewed: ['已收录', 'Reviewed'],
  disputed: ['有争议', 'Disputed'],
  superseded: ['已替代', 'Superseded'],
  withdrawn: ['已撤回', 'Withdrawn'],
  success: ['有效', 'Worked'],
  partial: ['部分有效', 'Partly effective'],
  failure: ['无效', 'Did not work'],
  challenge: ['反例', 'Counterexample'],
  open: ['待领取', 'Available'],
  claimed: ['已领取', 'Claimed'],
  submitted: ['待复核', 'In review'],
  accepted: ['已采纳', 'Accepted'],
  rejected: ['未采纳', 'Rejected'],
  published: ['已发布', 'Published'],
  pending: ['待处理', 'Pending'],
  resolved: ['已解决', 'Resolved'],
  running: ['执行中', 'Running'],
  done: ['已完成', 'Done'],
  failed: ['失败', 'Failed'],
  admin: ['版主', 'Moderator'],
  member: ['成员', 'Member'],
  read: ['只读', 'Read'],
  write: ['贡献', 'Contribute'],
  tasks: ['任务', 'Tasks'],
  'experience:read': ['读取私密经验', 'Read private experiences'],
  'experience:write': ['写入私密经验', 'Save private experiences'],
  'attempt:read': ['读取个人尝试', 'Read private attempts'],
  'attempt:write': ['记录个人尝试', 'Record private attempts'],
  unverified: ['待验证', 'Unverified'],
  ready: ['就绪', 'Ready'],
  queued: ['已排队', 'Queued'],
  paused: ['已暂停', 'Paused'],
  completed: ['已完成', 'Completed'],
  personal: ['个人', 'Personal'],
  curator: ['编辑', 'Curator'],
  reviewer: ['审阅', 'Reviewer'],
  moderator: ['管理', 'Moderator'],
  connector: ['联络', 'Connector'],
  volunteer: ['志愿者', 'Volunteer'],
}

export function label(key: string, lang: Lang) {
  return labels[key.toLowerCase()]?.[lang === 'en' ? 1 : 0] ?? key
}

export function relative(date: string, lang: Lang) {
  const diff = Math.abs(Date.now() - new Date(date).getTime())
  const tr = translator(lang)
  if (diff < 60_000) return tr('刚刚', 'Just now')
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + tr(' 分钟前', ' min ago')
  if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + tr(' 小时前', ' h ago')
  if (diff < 604_800_000) return Math.floor(diff / 86_400_000) + tr(' 天前', ' d ago')
  return new Date(date).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
    year: diff > 31536000000 ? 'numeric' : undefined,
  })
}
