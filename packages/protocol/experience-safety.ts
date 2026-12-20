// Reject likely secrets locally as well as at the API boundary. This is a
// backstop, not a substitute for minimizing a summary before calling a tool.
export function unsafeSummary(note: {
  title: string
  summary: string
  conditions?: string
  details?: unknown
}) {
  const text = [note.title, note.summary, note.conditions, JSON.stringify(note.details)]
    .join('\n')
    .normalize('NFKC')
  return /\b(?:sym_|llmt_|sk-|github_pat_|gh[pousr]_|AKIA)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY|\bbearer\s+\S+|(?:password|api[_ -]?key|access[_ -]?token|secret|密码|密钥)\s*[=:：]\s*\S+|[\w.+-]+@[\w.-]+\.\w+|(?:\b[a-z]:[\\/]|\/(?:home|users)\/)\S+/iu.test(
    text,
  )
}
