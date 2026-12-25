import { createServer } from 'node:http'
import { extname } from 'node:path'
import { parseArgs } from 'node:util'
import { publication } from './stage.mjs'

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string', default: process.env.PORT ?? '8080' },
  preview: { type: 'boolean' },
} })
const base = '/open-genui-protocol/'
const mime = {
  '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.js': 'text/javascript',
  '.md': 'text/markdown', '.txt': 'text/plain', '.json': 'application/json', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.vtt': 'text/vtt', '.wav': 'audio/wav',
}
// Requests only select from the in-memory Pages artifact, never filesystem paths.
const files = publication(values)
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405, { Allow: 'GET, HEAD' }).end()
  let path
  try {
    path = decodeURIComponent(request.url.split('?')[0])
  } catch {
    return response.writeHead(400).end()
  }
  if (!path.startsWith('/') || path.includes('\\') || path.includes('//') || path.split('/').includes('..')) {
    return response.writeHead(400).end()
  }
  const name = path.slice(path.startsWith(base) ? base.length : 1)
  if (path === base.slice(0, -1) || files.has(`${name}/index.html`)) {
    return response.writeHead(308, { Location: `${path}/` }).end()
  }
  const target = path.endsWith('/') ? `${name}index.html` : name
  const data = files.get(target)
  if (!data) return response.writeHead(404).end()
  const type = mime[extname(target)] ?? 'text/plain'
  response.writeHead(200, {
    'Content-Type': type.startsWith('text/') ? `${type}; charset=utf-8` : type,
    'Content-Length': data.length,
  })
  response.end(request.method === 'HEAD' ? undefined : data)
})
server.listen(Number(values.port), values.host, () => {
  console.log(`Preview: http://${values.host}:${server.address().port}${base}`)
})
