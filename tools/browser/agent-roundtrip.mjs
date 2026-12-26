// Node 22+ from the repository root, after building symbia-mcp in release mode.
// SYMBIA_READER_TEST_URL=http://127.0.0.1:3398 node tools/browser/agent-roundtrip.mjs --write-demo
// Run only against a disposable local --demo instance with an unused carol account.
// Creates a synthetic note and article. Uses the browser session API for approval.
// OAuth callback is inspected in memory. No third-party login or callback listener.
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'

const owner = 'carol'
const bridge = resolve('target/release/symbia-mcp' + (process.platform === 'win32' ? '.exe' : ''))
const protocol = '2025-11-25'
const suffix = Array.from(randomBytes(10), n => String.fromCharCode(97 + n % 26)).join('')
const space = 'lab_' + suffix
const grantName = 'Lab writer ' + suffix
const browser = {}
let origin, client, accessToken, restoreMode, stage = 'preflight', sequence = 0

// Errors and child-process output may carry authorization material. Print only fixed labels.
function check(ok, label) {
  if (!ok) {
    stage = label
    throw new Error()
  }
}

async function request(path, { method, headers, data, status = 200 } = {}) {
  const form = data instanceof URLSearchParams
  const response = await fetch(origin + path, {
    method: method ?? (data === undefined ? 'GET' : 'POST'),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: {
      ...(data !== undefined && !form && { 'content-type': 'application/json' }),
      ...headers,
    },
    body: form ? data : JSON.stringify(data),
  })
  check(response.status === status, stage + ' (HTTP ' + response.status + ')')
  return response
}

async function member(path, data, method) {
  const response = await request('/api/v1' + path, {
    method, data, headers: { ...browser, 'Idempotency-Key': randomUUID() },
  })
  return response.json()
}

const packet = (method, params = {}) => ({ jsonrpc: '2.0', id: ++sequence, method, params })
const call = (name, args = {}) => packet('tools/call', { name, arguments: args })
const initialize = () => packet('initialize', {
  protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'Symbia local check', version: '1' },
})
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' }

function result(data, rpc) {
  check(data.id === rpc.id && data.jsonrpc === '2.0' && data.result && !data.result.isError,
    stage + ' (' + (rpc.params?.name ?? rpc.method) + ')')
  return rpc.method === 'tools/call' ? data.result.structuredContent : data.result
}

function verifyDiscovery(init, list, metadata, transport) {
  check(init.protocolVersion === protocol && init.capabilities.tools.listChanged === false, 'stateless discovery')
  const names = list.tools.map(t => t.name)
  check(names.includes('get_symbia_capabilities') &&
    JSON.stringify(metadata.allowedTools) === JSON.stringify(names), transport + ' allowed tools')
  check(metadata.transport === transport && metadata.versionSource === (transport === 'http' ? 'mcpServer' : 'stdioBridge') &&
    metadata.integrationVersion && metadata.minimumUpdaterVersion && metadata.workflow &&
    metadata.checkIntervalDays === 7 && Array.isArray(metadata.features), transport + ' integration metadata')
  const text = JSON.stringify(metadata)
  check(!text.includes('://') && !text.includes(space) && !text.includes(owner) &&
    (!accessToken || !text.includes(accessToken)), transport + ' metadata privacy')
  return names
}

function saveViaStdio(token, note) {
  const write = call('save_experience', note)
  const requests = [initialize(), initialized, packet('tools/list'), call('get_symbia_capabilities'),
    call('get_agent_policy'), write, call('save_experience', note)]
  const child = spawnSync(bridge, [], {
    input: requests.map(r => JSON.stringify(r) + '\n').join(''),
    encoding: 'utf8', windowsHide: true, timeout: 30_000,
    env: { ...process.env, SYMBIA_URL: origin, SYMBIA_TOKEN: token, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' },
  })
  check(child.status === 0 && !child.stdout.includes(token), 'stdio process')
  const replies = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
  const awaited = requests.filter(r => r.id !== undefined)
  check(replies.length === awaited.length, 'stdio reply count')
  const [init, list, metadata, policy, saved, duplicate] = awaited.map((rpc, i) => result(replies[i], rpc))
  const names = verifyDiscovery(init, list, metadata, 'stdio')
  check(names.includes('save_experience') && !names.includes('search_experiences'), 'stdio discovery')
  check(policy.space === space && policy.canWrite && !policy.canRead && !policy.canPropose, 'stdio grant')
  check([saved, duplicate].every(r => r.saved === true && Object.keys(r).length === 1), 'write-only event receipts')
}

const mcpHeaders = {
  accept: 'application/json, text/event-stream',
  'MCP-Protocol-Version': protocol,
}

function transport(authorized) {
  return async rpc => {
    const response = await request('/mcp', {
      headers: {
        ...mcpHeaders,
        ...(authorized && { authorization: 'Bearer ' + accessToken }),
      },
      data: rpc, status: rpc.id ? 200 : 202,
    })
    if (rpc.id) return result(await response.json(), rpc)
  }
}
const remote = transport(true)
const guest = transport(false)

async function connect(send) {
  const init = await send(initialize())
  await send(initialized)
  const list = await send(packet('tools/list'))
  return verifyDiscovery(init, list, await send(call('get_symbia_capabilities')), 'http')
}

async function authorize(resource) {
  stage = 'OAuth registration'
  // Register a fixed fake hosted callback only on a configured demo. Never visit it.
  const redirect = process.env.SYMBIA_TEST_HOSTED_CALLBACK === '1'
    ? 'https://client.example/auth/cb' : 'http://127.0.0.1:40173/callback'
  const scopes = ['experience:read', 'draft:create']
  const name = 'Lab reviewer ' + suffix
  const registration = await request('/oauth/register', {
    status: 201,
    data: {client_name: name, redirect_uris: [redirect], grant_types: ['authorization_code'], token_endpoint_auth_method: 'none'},
  })
  client = (await registration.json()).client_id
  const verifier = randomBytes(32).toString('base64url')
  const state = randomUUID()
  const query = new URLSearchParams({
    response_type: 'code', client_id: client, redirect_uri: redirect, resource, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', scope: scopes.join(' '),
  })
  stage = 'OAuth authorization'
  const pending = await request('/oauth/authorize?' + query, {status: 302, headers: browser})
  const screen = new URL(pending.headers.get('location'), origin)
  check(screen.origin === origin && screen.pathname === '/connect/authorize', 'consent location')
  const handle = screen.searchParams.get('request')
  check(handle && pending.headers.has('set-cookie'), 'consent proof')
  const path = '/mcp/consent/' + encodeURIComponent(handle)
  const original = browser.cookie
  browser.cookie += '; ' + pending.headers.get('set-cookie').split(';')[0]
  stage = 'OAuth consent preview'
  const preview = await member(path)
  check(preview.owner === owner && preview.clientName === name && preview.redirectUri === redirect &&
    preview.scopes.length === scopes.length && scopes.every(s => preview.scopes.includes(s)), 'consent fields')
  stage = 'OAuth consent approval'
  const decision = await member(path, {owner, scopes, space, decision:'approve'})
  browser.cookie = original
  const destination = new URL(decision.redirect)
  const params = destination.searchParams
  check(destination.origin + destination.pathname === redirect && params.get('state') === state &&
    params.get('iss') === new URL(resource).origin + '/oauth' && params.has('code'), 'OAuth response')
  stage = 'PKCE exchange'
  const response = await request('/oauth/token', {
    data: new URLSearchParams({grant_type:'authorization_code', client_id:client, redirect_uri:redirect,
      code:params.get('code'), code_verifier:verifier, resource}),
  })
  accessToken = (await response.json()).access_token
  check(Boolean(accessToken), 'access grant')
}

async function run() {
  check(process.argv.length === 3 && process.argv[2] === '--write-demo', 'explicit --write-demo required')
  check(process.env.SYMBIA_NO_RETENTION !== '1', 'retention disabled')
  const url = new URL(process.env.SYMBIA_READER_TEST_URL ?? 'http://127.0.0.1:3398')
  check(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.href === url.origin + '/', 'loopback origin required')
  origin = url.origin
  await access(bridge)
  const state = await (await request('/api/v1/state')).json()
  check(state.demo === true && state.users.some(u => u.id === owner), 'disposable demo required')
  const metadata = await (await request('/.well-known/oauth-protected-resource/mcp')).json()
  check([origin + '/mcp', origin.replace('127.0.0.1','localhost') + '/mcp'].includes(metadata.resource), 'demo MCP resource')
  stage = 'demo member session'
  const login = await request('/api/v1/auth/demo', {data:{userId:owner}})
  browser.cookie = login.headers.get('set-cookie').split(';')[0]
  browser.origin = origin
  browser['X-Symbia-Account'] = owner
  const account = await member('/state')
  check(account.user.id === owner && ['manual','private'].includes(account.experienceMode), 'unused demo member required')
  if (account.experienceMode !== 'private') {
    await member('/experiences/mode', {mode:'private'})
    restoreMode = account.experienceMode
  }
  stage = 'issue space-limited token'
  const {token} = await member('/tokens', {name:grantName, space, scopes:['experience:write']})
  check(Boolean(token), stage)
  const note = {eventId: 'note-' + suffix, title:'Pulse trace ' + suffix, conditions:'Short pulse',
    summary:'A wide window obscured one peak.', outcome:'failure'}
  stage = 'stdio capture'
  saveViaStdio(token, note)
  console.log('Verified private stdio capture and replay in one isolated space.')

  stage = 'anonymous MCP and OAuth challenge'
  const tools = await connect(guest)
  check(tools.length === 9 && tools.includes('search_knowledge') &&
    !tools.includes('search_experiences') && !tools.includes('get_agent_policy'), 'public tools')
  const challenge = await request('/mcp', {
    headers: {...mcpHeaders, cookie:browser.cookie}, data:call('get_agent_policy'), status:401,
  })
  check(challenge.headers.get('www-authenticate')?.includes(
    'resource_metadata="' + new URL(metadata.resource).origin + '/.well-known/oauth-protected-resource/mcp"'
  ), 'OAuth metadata challenge')
  await request('/mcp', {
    headers: {...mcpHeaders, authorization:'Bearer ' + token}, data:packet('tools/list'), status:401,
  })
  await authorize(metadata.resource)
  stage = 'OAuth MCP recall'
  const names = await connect(remote)
  check(names.includes('search_experiences') && names.includes('propose_contribution') && !names.includes('save_experience'), 'reader tool list')
  check(names.includes('search_knowledge') && Array.isArray(
    (await remote(call('search_knowledge',{query:'symbia'}))).items
  ), 'basic retrieval remains available after limited consent')
  const policy = await remote(call('get_agent_policy'))
  check(policy.space === space && policy.canRead && !policy.canWrite && policy.canPropose, 'reader grant')
  const memories = await remote(call('search_experiences',{query:suffix}))
  check(memories.experiences.length === 1 && memories.experiences[0].space === space &&
    memories.experiences[0].summary === note.summary, 'cross-client recall')
  const callback = process.env.SYMBIA_TEST_HOSTED_CALLBACK === '1' ? 'allowlisted HTTPS' : 'loopback'
  console.log('Verified ' + callback + ' OAuth, PKCE, consent and cross-client recall.')

  stage = 'draft creation'
  const title = 'Window comparison ' + suffix
  const body = 'Keep a short observation window when checking transient peaks.'
  const reason = 'Review sampling conditions before publication.'
  const proposal = {eventId:'draft-' + suffix, target:{action:'article'}, publicPayload:{title,body}, reason}
  const draft = await remote(call('propose_contribution',proposal))
  const replay = await remote(call('propose_contribution',proposal))
  check(draft.status === 'pending' && draft.revision === 1 && replay.id === draft.id &&
    replay.revision === draft.revision, 'draft replay')
  stage = 'anonymous visibility before review'
  const search = () => guest(call('search_knowledge',{query:suffix}))
  check((await search()).items.length === 0, 'unpublished draft visible')
  stage = 'member review'
  const inbox = await member('/proposals')
  const shown = inbox.proposals.filter(p => p.id === draft.id)
  check(shown.length === 1 && shown[0].revision === draft.revision && shown[0].publicPayload.title === title &&
    shown[0].publicPayload.body === body && shown[0].target.action === 'article', 'review preview')
  const published = await member('/proposals/' + encodeURIComponent(draft.id) + '/review', {action:'approve',revision:shown[0].revision})
  check(published.status === 'approved' && published.itemId, 'member publication')
  stage = 'anonymous MCP publication check'
  const matches = (await search()).items.filter(item => item.title === title)
  check(matches.length === 1 && matches[0].id === published.itemId, 'public search')
  const detail = await guest(call('get_knowledge',{itemId:published.itemId}))
  check(detail.item.body === body && detail.item.author === owner &&
    [note.title,note.summary,reason,space].every(s => !JSON.stringify(detail).includes(s)), 'public disclosure')
  console.log('Verified single pending draft, member approval and anonymous public retrieval.')
}

async function cleanup() {
  const tasks = []
  if (accessToken) tasks.push(['revoke OAuth grant', async () => {
    await request('/oauth/revoke',{data:new URLSearchParams({client_id:client,token:accessToken})})
    await request('/mcp',{data:packet('tools/list'),headers:{...mcpHeaders,authorization:'Bearer '+accessToken},status:401})
    await request('/mcp',{data:call('get_symbia_capabilities'),headers:{...mcpHeaders,authorization:'Bearer '+accessToken},status:401})
    const names = await connect(guest)
    check(names.length === 9 && !names.includes('get_agent_policy'), 'public access after revocation')
  }])
  if (browser.cookie) {
    tasks.push(['revoke stdio token', async () => {
      const find = async () => (await member('/state')).tokens.find(t => t.name === grantName && t.space === space)
      const row = await find()
      if (row) await member('/tokens/' + encodeURIComponent(row.id), undefined, 'DELETE')
      check(!await find(), 'token still active')
    }])
    if (restoreMode) tasks.push(['restore experience mode', () => member('/experiences/mode',{mode:restoreMode})])
    tasks.push(['logout', () => member('/logout',{})])
  }
  for (const [label, task] of tasks) {
    try { await task() } catch {
      console.error('Cleanup failed during ' + label)
      process.exitCode = 1
    }
  }
  if (tasks.length && !process.exitCode) console.log('Verified credential revocation and signed out.')
}

try { await run() } catch {
  console.error('Round trip stopped during ' + stage)
  process.exitCode = 1
} finally { await cleanup() }
