// Only a deliberate button click submits the code. Never auto-submit or
// accept a code from the URL, clipboard, opener, or a postMessage.
const github = document.getElementById('github')
if (github) {
  // OAuth leaves this origin. Keep navigation separate from form submissions.
  github.addEventListener('click', () => location.assign('/native/github/' + github.dataset.request))
  github.disabled = false
}
const decision = document.getElementById('decision')
if (decision) {
  const field = document.getElementById('code')
  const allow = document.getElementById('allow')
  const deny = document.getElementById('deny')
  const status = document.getElementById('status')
  const code = () => field.value.toUpperCase().replace(/[\s-]/g, '')
  function enable() {
    deny.disabled = false
    allow.disabled = !/^[A-Z0-9]{8}$/.test(code())
  }
  async function submit(approve) {
    allow.disabled = deny.disabled = field.disabled = true
    status.textContent = '正在确认…'
    try {
      const response = await fetch('/native/approve', {
        method: 'POST',
        redirect: 'error',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Symbia-Account': decision.dataset.account,
        },
        body: JSON.stringify({ id: decision.dataset.request, approve, code: approve ? code() : '' }),
      })
      if (response.status === 400) {
        status.textContent = '登录码不正确，请核对应用中显示的 8 位登录码。'
        field.value = ''
        field.disabled = false
        enable()
        field.focus()
        return
      }
      if (response.status === 403 || response.status === 409) {
        status.textContent = '浏览器账号已变更或登录已失效。请刷新页面，重新核对账号。'
      } else if (response.status === 410) {
        status.textContent = '请求已失效或已处理。请返回应用查看登录状态，或重新发起登录。'
      } else {
        if (!response.ok || (await response.json()).approved !== approve) throw Error()
        status.textContent = approve
          ? '已授权。请返回共栖应用完成登录。'
          : '已拒绝本次登录。可以关闭此页。'
      }
    } catch {
      status.textContent = '无法确认结果。请返回应用查看登录状态，或刷新此页重试。'
    }
    field.value = ''
    decision.hidden = true
  }
  field.addEventListener('input', enable)
  allow.addEventListener('click', () => submit(true))
  deny.addEventListener('click', () => submit(false))
  enable()
}
