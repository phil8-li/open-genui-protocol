// Offline by default. With --base-url, verify the same files over HTTP, including subpaths.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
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

// Only the quoted attributes and small HTML vocabulary of these templates are needed.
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
  test(meta('description')?.trim() && meta('robots')?.includes('index,follow') && !tags.some(t => /\b(noindex|none|nosnippet)\b/i.test(attr(t, 'content'))), 'indexable description and robots')
  test(same(links.filter(t => attr(t, 'rel') === 'canonical').map(t => attr(t, 'href')), [canonical]), 'unique canonical')
  test(links.some(t => attr(t, 'rel') === 'alternate' && attr(t, 'type') === 'text/markdown' && attr(t, 'href') === './index.md'), 'Markdown alternate')
  test(links.some(t => attr(t, 'rel') === 'alternate' && attr(t, 'type') === 'text/plain' && attr(t, 'href') === (path ? '../llms.txt' : './llms.txt')), 'llms.txt alternate')
  test(meta('og:url') === canonical && meta('og:type') === 'website' && meta('og:site_name') === e.name && meta('twitter:card') === 'summary_large_image', 'social card URL, site_name and type')
  for (const key of ['og', 'twitter']) {
    test(meta(`${key}:title`) === facts.title && meta(`${key}:description`) && meta(`${key}:image`) === e.url + e.image, `${key} title, description and image`)
  }
  test(meta('og:image:alt') && meta('twitter:image:alt') && meta('og:image:width') === '1200' && meta('og:image:height') === '630', 'image metadata and alt')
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
  const person = find('Person')
  const product = find('SoftwareSourceCode')
  const app = find('SoftwareApplication')
  const webPage = find('WebPage')
  test(data['@context'] === 'https://schema.org' && new Set(graph.map(n => n['@id'])).size === graph.length, 'schema context and unique IDs')
  test(person?.name === e.author.name && person?.alternateName === e.author.alternateName && person?.url === e.author.url && same(person?.sameAs, e.author.sameAs), 'author identity and sameAs')
  test(find('WebSite')?.url === e.url, 'WebSite URL')
  test(product?.codeRepository === e.repository && product?.name === e.name && product?.version === pkg.version && !('softwareVersion' in (product ?? {})), 'source code and version')
  test(app?.name === e.name && app?.softwareVersion === pkg.version && app?.offers?.price === '0', 'SoftwareApplication and free offer')
  test(webPage?.url === canonical && webPage?.dateModified === e.modified[path], 'WebPage URL and dateModified')
  test(!/"(?:review|reviewCount|aggregateRating|ratingValue|downloadCount)"\s*:/.test(blocks[0][1]), 'no unsupported ratings or download counts')
  if (!path) {
    test(!find('FAQPage'), 'home WebPage without hidden FAQ')
    const terminals = [...body.matchAll(/<div class="path-cmd"><code>(.*?)<\/code>/gis)]
      .map(([, code]) => code.replace(/<wbr\s*\/?>/gi, '').trim().split('\n'))
    const expectedTarball = [`npm install https://codeload.github.com/${e.author.handle}/${pkg.name.split('/').at(-1)}/tar.gz/${e.pinnedCommit}`]
    test(same(terminals, [expectedTarball, commands.slice(0, 3), [...commands.slice(3), 'node site/serve.mjs']]),
      'install and verification commands readable in order without JavaScript')
    test([e.author.name, pkg.version, 'MIT', 'TypeScript', 'streaming JSON', 'atomic', 'replay'].every(t => visible.includes(t)), 'core public facts without JavaScript')
    const anchors = [...body.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gis)]
    test(['./setup.md', './index.md', './llms.txt', './compare/', e.repository].every(href => anchors.some(m => m[1] === href && plain(m[2]))), 'crawlable guide and source links')
    test(links.some(t => attr(t, 'rel') === 'help' && attr(t, 'href') === './setup.md') && links.some(t => attr(t, 'href') === './llms.txt'), 'guide discovery in head')
    return
  }
  const breadcrumb = find('BreadcrumbList')
  test(Boolean(breadcrumb && breadcrumb.itemListElement?.length === 2), 'compare BreadcrumbList')
  const faq = find('FAQPage')
  const pairs = [...body.matchAll(/<dt>(.*?)<\/dt>\s*<dd>(.*?)<\/dd>/gis)].map(([, q, a]) => [plain(q), plain(a)])
  const questions = pairs.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } }))
  test(faq?.url === canonical && pairs.length >= 10 && same(pairs, e.faq) && same(faq?.mainEntity, questions), 'visible FAQ (>=10) and schema match 1:1')
  test(pairs.every(([q, a]) => text('compare/index.md').includes(`### ${q}\n\n${a}`)), 'Markdown FAQ parity')
  test(e.comparison.rows.every(row => row.every(cell => visible.includes(cell))) && /<th scope="row">/.test(body), 'comparison matrix readable without JavaScript')
}

function subpage(file) {
  const html = text(file)
  const head = html.match(/<head>(.*?)<\/head>/is)?.[1] ?? ''
  const canonical = e.url + file
  check(head.includes(`rel="canonical" href="${canonical}"`), `${file}: canonical`)
  check(head.includes('rel="icon" href="./favicon.ico"') && head.includes('rel="icon" href="./favicon.svg"'), `${file}: favicons`)
  check(head.includes('property="og:image"') && head.includes('name="twitter:image:alt"'), `${file}: OG and Twitter tags`)
  const blocks = [...head.matchAll(/<script\s+type="application\/ld\+json">(.*?)<\/script>/gis)]
  check(blocks.length === 1, `${file}: one JSON-LD block`)
  if (blocks.length === 1) {
    const graph = JSON.parse(blocks[0][1])['@graph']
    const find = t => graph.find(n => n['@type'] === t)
    const expectedDate = e.modified[file] ?? e.modified['']
    const src = find('SoftwareSourceCode')
    const app = find('SoftwareApplication')
    check(find('Person')?.url === e.author.url && Boolean(find('BreadcrumbList')) && find('WebPage')?.dateModified === expectedDate && src?.version === pkg.version && !('softwareVersion' in (src ?? {})) && app?.softwareVersion === pkg.version, `${file}: JSON-LD Person, WebPage, BreadcrumbList, versions`)
  }
}

for (const [file, content] of outputs()) check(text(file) === content, `${file}: stale, regenerate with node site/aeo-gen.mjs`)
page(home, '', e)
page(compare, 'compare/', e.comparison)
subpage('replay.html')
subpage('inspector.html')
check(pkg.repository.url === `git+${e.repository}.git` && pkg.license === 'MIT' && !Object.keys(pkg.dependencies ?? {}).length, 'repository, license and runtime dependency count')
check(pkg.engines.node === '>=22.0.0' && same(Object.keys(pkg.exports).sort(), ['.', './compile', './dom', './dom-core', './events', './inspect', './react', './surface', './theme', './tree']), 'engines and public entry points')
check(plain(home).includes(`${Object.keys(pkg.exports).length} ES module entry points`), 'entry point count matches the package')
check(plain(home).includes(`${tests} Node tests`) && text('index.md').includes(`${tests} Node tests`), 'test count matches source')
check([`${GENUI_MAX_ITEMS} items`, `${GENUI_STREAM_MAX_EVENT_BYTES / 1024} KiB`, `${GENUI_STREAM_MAX_PATCHES} patches`].every(term => e.limits.includes(term)), 'documented limits match distribution')
const { snapshots, final } = replay(checkoutEvents)
check(text('setup.md').includes(`${snapshots.length} ${final.status} ${final.revision}`) && final.items.find(i => i.id === 'price')?.text.includes('$114.50'), 'checkout result matches setup example')
for (const file of ['index.md', 'setup.md', 'llms.txt', 'README.md', 'CONTRIBUTING.md']) {
  const doc = files.has(file) ? text(file) : source(file)
  check(doc.includes(commands.join('\n')), `${file}: source checkout command parity`)
}
for (const file of ['index.md', 'setup.md', 'llms.txt', 'README.md']) {
  const doc = files.has(file) ? text(file) : source(file)
  check(doc.includes(pkg.version) && doc.includes(e.pinnedCommit), `${file}: version ${pkg.version} and pinned install commit`)
}
// The install command names a commit, so that commit must hold this version, with every entry built, and must go out with this one.
const git = (...args) => {
  try { return execFileSync('git', args, { cwd: join(import.meta.dirname, '..'), encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return undefined }
}
const pinned = JSON.parse(git('show', `${e.pinnedCommit}:package.json`) ?? 'null')
check(pinned?.version === pkg.version && same(pinned.exports, pkg.exports), `pinned commit ${e.pinnedCommit.slice(0, 7)} has version ${pinned?.version ?? 'unknown'}, and this is ${pkg.version}. Run node site/pin.mjs <release commit>`)
check(Object.values(pkg.exports).every(entry => git('cat-file', '-e', `${e.pinnedCommit}:${entry.default.slice(2)}`) !== undefined), 'pinned commit has the built file of every entry')
check(git('merge-base', '--is-ancestor', e.pinnedCommit, 'HEAD') !== undefined, 'pinned commit is part of the history of this one')
if (git('diff', '--quiet', e.pinnedCommit, '--', 'dist') === undefined) console.log('Note: dist/ differs from the pinned commit. Before a release, pin the commit that has the final dist/.')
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
