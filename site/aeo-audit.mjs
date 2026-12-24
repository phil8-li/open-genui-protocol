// Offline by default. With --base-url, verify the same files over HTTP, including subpaths.
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { isDeepStrictEqual as same, parseArgs } from 'node:util'
import { GENUI_MAX_ITEMS, GENUI_STREAM_MAX_EVENT_BYTES, GENUI_STREAM_MAX_PATCHES, replay } from '../dist/index.js'
import { checkoutEvents } from '../fixtures/checkout-replay.mjs'
import { outputs, tests } from './aeo-gen.mjs'
import { publication } from './stage.mjs'

const { values } = parseArgs({ options: { 'base-url': { type: 'string' } } })
const files = publication()
const text = file => files.get(file).toString()
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const e = JSON.parse(source('site/entity.json'))
const pkg = JSON.parse(source('package.json'))
const home = text('index.html')
const compare = text('compare/index.html')
let passed = 0
let failed = 0
function check(ok, label) {
  if (ok) passed++
  else {
    failed++
    console.error(`FAIL: ${label}`)
  }
}

// Only the quoted attributes and small HTML vocabulary of these two templates are needed.
const attr = (tag, key) => tag.match(new RegExp(`\\s${key}=["']([^"']*)["']`, 'i'))?.[1]
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const plain = html => html.replace(/<!--.*?-->|<(script|style|template|svg)\b[^>]*>.*?<\/\1>/gis, '')
  .replace(/<wbr\s*\/?>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&(\w+);/g, (all, key) => entities[key] ?? all)
  .replace(/\s+/g, ' ').trim()
const normalize = path => path.endsWith('/') || !path ? `${path}index.html` : path
const commands = [`git clone ${e.repository}.git`, `cd ${pkg.name.split('/').at(-1)}`, 'npm ci', 'npm run typecheck', 'npm test']

function page(html, path, facts) {
  const canonical = e.url + path
  const test = (ok, message) => check(ok, `${normalize(path)}: ${message}`)
  const head = html.match(/<head>(.*?)<\/head>/is)?.[1] ?? ''
  const body = html.match(/<body\b[^>]*>(.*?)<\/body>/is)?.[1] ?? ''
  const links = head.match(/<link\b[^>]*>/gi) ?? []
  const tags = head.match(/<meta\b[^>]*>/gi) ?? []
  const meta = key => {
    const items = tags.filter(t => (attr(t, 'name') ?? attr(t, 'property')) === key)
    return items.length === 1 ? attr(items[0], 'content') : undefined
  }
  test(same([...head.matchAll(/<title>(.*?)<\/title>/gis)].map(m => plain(m[1])), [facts.title]), 'unique title')
  test(meta('description')?.trim() && !tags.some(t => /\b(noindex|none|nosnippet)\b/i.test(attr(t, 'content'))), 'indexable description')
  test(same(links.filter(t => attr(t, 'rel') === 'canonical').map(t => attr(t, 'href')), [canonical]), 'unique canonical')
  test(links.some(t => attr(t, 'rel') === 'alternate' && attr(t, 'type') === 'text/markdown' && attr(t, 'href') === './index.md'), 'Markdown alternate')
  test(meta('og:url') === canonical && meta('og:type') === 'website' && meta('twitter:card') === 'summary_large_image', 'social card URL and type')
  for (const key of ['og', 'twitter']) {
    test(meta(`${key}:title`) === facts.title && meta(`${key}:description`) && meta(`${key}:image`) === e.url + e.image, `${key} title, description and image`)
  }
  test(meta('og:image:alt') && meta('og:image:width') === '1200' && meta('og:image:height') === '630', 'image metadata')
  test(same([...body.matchAll(/<h1\b[^>]*>(.*?)<\/h1>/gis)].map(m => plain(m[1])), [facts.headline]), 'single headline')
  const visible = plain(body)
  test(visible.includes(e.name) && visible.includes(facts.headline), 'identity and headline without scripts')
  const blocks = [...head.matchAll(/<script\s+type="application\/ld\+json">(.*?)<\/script>/gis)]
  test(blocks.length === 1, 'one JSON-LD block')
  if (blocks.length !== 1) return
  let data
  try { data = JSON.parse(blocks[0][1]) } catch { test(false, 'valid JSON-LD'); return }
  const graph = data?.['@graph']
  if (!Array.isArray(graph)) return test(false, 'JSON-LD graph')
  const find = type => graph.find(node => node['@type'] === type)
  const product = find('SoftwareSourceCode')
  test(data['@context'] === 'https://schema.org' && new Set(graph.map(n => n['@id'])).size === graph.length, 'schema context and unique IDs')
  test(find('Person')?.name === e.author.name && find('WebSite')?.url === e.url, 'author and site')
  test(product?.codeRepository === e.repository && product?.name === e.name && product?.version === pkg.version, 'source code and version')
  test(!/"(?:review|reviewCount|aggregateRating|ratingValue|downloadCount|offers)"\s*:/.test(blocks[0][1]), 'no unsupported ratings, counts or offers')
  if (!path) {
    test(!find('FAQPage') && find('WebPage')?.url === canonical, 'home WebPage without hidden FAQ')
    const terminals = [...body.matchAll(/<div class="path-cmd"><code>(.*?)<\/code>/gis)]
      .map(([, code]) => code.replace(/<wbr\s*\/?>/gi, '').trim().split('\n'))
    test(same(terminals, [commands.slice(0, 3), [...commands.slice(3), 'node site/serve.mjs']]),
      'install and verification commands readable in order without JavaScript')
    test([e.author.name, 'MIT', 'TypeScript', 'streaming JSON', 'atomic', 'replay'].every(t => visible.includes(t)), 'core public facts without JavaScript')
    const anchors = [...body.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gis)]
    test(['./setup.md', './index.md', './llms.txt', './compare/', e.repository].every(href => anchors.some(m => m[1] === href && plain(m[2]))), 'crawlable guide and source links')
    test(links.some(t => attr(t, 'rel') === 'help' && attr(t, 'href') === './setup.md') && links.some(t => attr(t, 'href') === './llms.txt'), 'guide discovery in head')
    return
  }
  const faq = find('FAQPage')
  const pairs = [...body.matchAll(/<dt>(.*?)<\/dt>\s*<dd>(.*?)<\/dd>/gis)].map(([, q, a]) => [plain(q), plain(a)])
  const questions = pairs.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } }))
  test(faq?.url === canonical && pairs.length && same(pairs, e.faq) && same(faq?.mainEntity, questions), 'visible FAQ and schema match 1:1')
  test(pairs.every(([q, a]) => text('compare/index.md').includes(`### ${q}\n\n${a}`)), 'Markdown FAQ parity')
  test(e.comparison.rows.every(row => row.every(cell => visible.includes(cell))) && /<th scope="row">/.test(body), 'comparison matrix readable without JavaScript')
}

for (const [file, content] of outputs()) check(text(file) === content, `${file}: stale, regenerate with node site/aeo-gen.mjs`)
page(home, '', e)
page(compare, 'compare/', e.comparison)
check(pkg.repository.url === `git+${e.repository}.git` && pkg.license === 'MIT' && !Object.keys(pkg.dependencies ?? {}).length, 'repository, license and runtime dependency count')
check(pkg.engines.node === '>=22.0.0' && same(Object.keys(pkg.exports).sort(), ['.', './dom', './events', './inspect', './react', './surface', './tree']), 'engines and public entry points')
check(plain(home).includes(`${Object.keys(pkg.exports).length} ES module entry points`), 'entry point count matches the package')
check(plain(home).includes(`${tests} Node tests`) && text('index.md').includes(`${tests} Node tests`), 'test count matches source')
check([`${GENUI_MAX_ITEMS} items`, `${GENUI_STREAM_MAX_EVENT_BYTES / 1024} KiB`, `${GENUI_STREAM_MAX_PATCHES} patches`].every(term => e.limits.includes(term)), 'documented limits match distribution')
const { snapshots, final } = replay(checkoutEvents)
check(text('setup.md').includes(`${snapshots.length} ${final.status} ${final.revision}`) && final.items.find(i => i.id === 'price')?.text.includes('$114.50'), 'checkout result matches setup example')
for (const file of ['index.md', 'setup.md', 'llms.txt', 'README.md', 'CONTRIBUTING.md']) {
  const doc = files.has(file) ? text(file) : source(file)
  check(doc.includes(commands.join('\n')), `${file}: source checkout command parity`)
}
for (const path of ['setup.md', 'index.md', 'compare/index.md', 'llms-full.txt']) check(text('llms.txt').includes(`(${e.url}${path})`), `llms.txt: ${path}`)
check(text('llms-full.txt').includes(`# ${e.name}`) && text('llms-full.txt').includes(`# Set up ${e.name}`) && text('llms-full.txt').includes(`# ${e.comparison.headline}`), 'llms-full.txt: combines overview, setup and comparison')
const robots = text('robots.txt')
for (const bot of ['*', 'Googlebot', 'Google-Extended', 'OAI-SearchBot', 'GPTBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'Applebot', 'Applebot-Extended', 'bingbot']) {
  check(robots.split('\n\n').includes(`User-agent: ${bot}\nAllow: /`), `robots.txt: explicit ${bot} allow`)
}
check(robots.includes(`Sitemap: ${e.url}sitemap.xml`) && !/^Disallow:/im.test(robots), 'robots.txt sitemap and access')
const urls = [...text('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>\s*<lastmod>(.*?)<\/lastmod>/g)]
const routes = ['', 'compare/', 'index.md', 'compare/index.md', 'setup.md', 'llms.txt', 'llms-full.txt', 'replay.html']
check(same(urls.map(m => m[1]).sort(), routes.map(path => e.url + path).sort()), 'sitemap coverage')
for (const [, url, date] of urls) {
  const time = Date.parse(date)
  check(files.has(normalize(url.slice(e.url.length))) && Number.isFinite(time) && time <= Date.now() && new Date(time).toISOString().slice(0, 10) === date, `sitemap: published route and ISO date for ${url}`)
}

// Never follow outbound links. A 200 from a fallback document is not proof of a successful deploy.
const mime = {
  '.html': ['text/html'], '.css': ['text/css'], '.js': ['text/javascript', 'application/javascript'],
  '.mjs': ['text/javascript', 'application/javascript'], '.md': ['text/markdown', 'text/plain', 'text/x-markdown'],
  '.txt': ['text/plain'], '.xml': ['application/xml', 'text/xml'], '.jpg': ['image/jpeg'],
  '.woff2': ['font/woff2', 'application/font-woff2'], '.svg': ['image/svg+xml'], '.ico': ['image/x-icon', 'image/vnd.microsoft.icon'], '.json': ['application/json'],
}
async function online(base, file, expected) {
  const url = new URL(file.replace(/(^|\/)index\.html$/, '$1'), base)
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    const body = Buffer.from(await response.arrayBuffer())
    check(response.status === 200 && mime[extname(file)].includes(type) && body.equals(expected) && !/noindex/i.test(response.headers.get('x-robots-tag') ?? ''),
      `${url}: HTTP ${response.status}, ${type}, ${body.equals(expected) ? 'check headers' : 'content differs from local artifact'}`)
  } catch (error) {
    check(false, `${url}: ${error.message}`)
  }
}
if (values['base-url'] !== undefined) {
  const base = new URL(values['base-url'])
  if (!/^https?:$/.test(base.protocol) || base.search || base.hash || base.username || base.password) throw new Error('Expected an HTTP(S) site root')
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const targets = [...files].filter(([file]) => mime[extname(file)])
  for (let i = 0; i < targets.length; i += 4) await Promise.all(targets.slice(i, i + 4).map(args => online(base, ...args)))
  console.log(`Checked ${targets.length} HTTP routes at ${base}`)
}
console.log(`AEO: ${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
