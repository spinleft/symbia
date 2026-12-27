// Local only. The preview speaks to the existing Axum app, never to PostgreSQL.
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const loopback = '127.0.0.1'
const backend = 4174
const dev = 8811
const app = 4175
const host = port => loopback + ':' + port
const origin = port => 'http://' + host(port)

export function allowed(req,port) {
  const {headers:h,method,url} = req
  // Do not forward cross-site writes, DNS rebinding, or arbitrary proxy targets.
  return h.host === host(port) && /^\/(?![\\/])/.test(url) &&
    (!h.origin || h.origin === origin(port)) &&
    (!h['sec-fetch-site'] || ['same-origin','none'].includes(h['sec-fetch-site'])) &&
    (['GET','HEAD'].includes(method) || (['POST','DELETE'].includes(method) &&
      (!!h.origin || (!h['sec-fetch-site'] && h['x-symbia-native'] === '1'))))
}

function preview(port) {
  const server = http.createServer((req,res) => {
    if (!allowed(req,port)) return res.writeHead(403).end()
    const path = req.url.split('?')[0]
    if (path === '/bridge.js') {
      res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'})
      return res.end(readFileSync(new URL('../../apps/symbia/modules/bridge.js',import.meta.url)))
    }
    const api = /^\/(api|home|auth|connect|oauth|i|u|p|questions|answers|explore|mcp|editor|\.well-known)(\/|$)/.test(path)
    const headers = {...req.headers}
    // Native fetch and the editor's WebView have separate cookie jars. Set
    // only the validated loopback session on this document response, never
    // in the page, the URL, an app log, or a script-readable cookie.
    const sid = headers['x-symbia-preview-session']
    delete headers['x-symbia-preview-session']
    if (sid && (path !== '/editor/index.html' || req.method !== 'GET' || !/^symbia_sid=[A-Za-z0-9_-]{43}$/.test(sid))) {
      return res.writeHead(403).end()
    }
    if (api) {
      headers.host = host(backend)
      // Local model endpoints require an explicit matching loopback origin.
      // Native requests carry no browser origin, but must pass allowed() first.
      if (headers.origin || (headers['x-symbia-native'] === '1' && ['POST','DELETE'].includes(req.method))) {
        headers.origin = origin(backend)
      }
      delete headers['x-symbia-native']
      delete headers['x-forwarded-for']
    } else {
      delete headers.cookie
      delete headers.authorization
    }
    if (path === '/') delete headers['accept-encoding']
    const request = http.request({
      hostname:loopback, port:api ? backend : dev, method:req.method,
      path:req.url, headers,
    }, upstream => {
      const h = {...upstream.headers}
      if (sid && upstream.statusCode === 200) h['set-cookie'] = [sid + '; Path=/; HttpOnly; SameSite=Lax']
      if (path === '/' && upstream.statusCode === 200 && req.method === 'GET') {
        const chunks = []
        upstream.on('data',c => chunks.push(c))
        upstream.on('end',() => {
          const document = Buffer.concat(chunks).toString('utf8')
          const html = document.replace('</head>', '<script defer src="/bridge.js"></script></head>')
          delete h['transfer-encoding']
          h['content-length'] = Buffer.byteLength(html)
          res.writeHead(upstream.statusCode,h).end(html)
        })
      } else {
        res.writeHead(upstream.statusCode,h)
        upstream.pipe(res)
      }
    })
    request.on('error',()=>res.writeHead(502).end('Preview service unavailable'))
    req.pipe(request)
  })
  server.on('upgrade',(req,socket,head) => {
    if (port !== app || !allowed(req,port) || req.url !== '/ws' || req.headers.origin !== origin(app)) return socket.destroy()
    const {cookie,authorization,...headers} = req.headers
    const request = http.request({hostname:loopback,port:dev,path:req.url,headers})
    request.on('upgrade',(upstream,other,extra) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n')
      for (const [name,value] of Object.entries(upstream.headers)) socket.write(name+': '+value+'\r\n')
      socket.write('\r\n')
      if (head.length) other.write(head)
      if (extra.length) socket.write(extra)
      other.on('error',()=>socket.destroy())
      socket.on('error',()=>other.destroy())
      other.pipe(socket).pipe(other)
    })
    request.on('error',()=>socket.destroy())
    request.on('response',()=>socket.destroy())
    request.end()
  })
  server.listen(port,loopback)
  return server
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  preview(app)
  console.log('Symbia NSH ' + origin(app))
}
