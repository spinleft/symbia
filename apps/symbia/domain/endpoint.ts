export function providerChoices({providers,custom}:{providers:any[],custom:boolean}) {
  if (!custom) return providers
  const choices = [...providers]
  for (const [name,endpoint,model] of [
    ['DeepSeek','https://api.deepseek.com/chat/completions','deepseek-flash'],
    ['OpenAI','https://api.openai.com/v1/chat/completions','gpt-4.1-mini'],
  ]) {
    if (providers.some(p => p.endpoint === endpoint || p.name?.toLowerCase() === name.toLowerCase())) continue
    choices.push({id:'custom',manual:true,name,endpoint,model})
  }
  choices.push({id:'custom',manual:true,name:'自定义',endpoint:'',model:''})
  return choices
}

// Accept a service root, a /v1 base URL or the full endpoint. Show the actual
// destination before accepting credentials. DNS checks run again on dispatch.
export function modelEndpoint(text:string) {
  try {
    const raw = text.trim()
    if (!/^https:\/\//i.test(raw) || /[\s@?#\\]/.test(raw)) return ''
    const url = new URL(raw)
    const host = url.hostname
    if (url.port || !host.includes('.') || host.length > 253 || /^\d+(\.\d+){3}$/.test(host) ||
      /\.(localhost|local|internal|arpa|lan)$/.test(host) ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return ''
    const path = url.pathname.replace(/\/+$/,'')
    if (!path) url.pathname = '/v1/chat/completions'
    else if (path.endsWith('/v1')) url.pathname = path + '/chat/completions'
    return url.href.length <= 512 ? url.href : ''
  } catch { return '' }
}
