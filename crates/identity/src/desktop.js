// Runs only on the server-rendered consent and revocation pages.
for (const button of document.querySelectorAll('button[data-do]')) {
  button.addEventListener('click', async () => {
    const operation = button.dataset.do
    const row = button.closest('article').dataset
    const approving = !!row.request
    const message = document.getElementById('status')
    for (const button of document.querySelectorAll('button')) button.disabled = true
    try {
      const response = await fetch(approving ? '/desktop/approve' : '/desktop/revoke', {
        method: 'POST',
        redirect: 'error',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          approving
            ? {
                request: row.request,
                approve: operation === 'approve',
                write: document.getElementById('write').checked,
              }
            : { id: row.grant, read_only: operation === 'read' },
        ),
      })
      if (!response.ok) throw Error()
      const result = await response.json()
      if (!approving) return location.reload()
      if (result.denied) {
        message.textContent = '已拒绝，关闭此页即可。Access denied.'
        return
      }
      if (
        !/^http:\/\/127\.0\.0\.[12]:\d{4,5}\/symbia-callback\?ref=[\w-]{43}$/.test(
          result.callback,
        ) ||
        new URL(result.callback).hostname === location.hostname
      )
        throw Error()
      location.replace(result.callback)
    } catch {
      message.textContent =
        '请求已失效或账号已切换，请重新操作。Request expired or account changed.'
    }
  })
}
