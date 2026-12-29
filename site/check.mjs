// Offline gate for the exact public manifest. The AEO audit checks factual parity separately.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { publication } from './stage.mjs'

const { values } = parseArgs({ options: { only: { type: 'string', default: 'static' } } })
if (values.only !== 'static') throw new Error('Usage: node site/check.mjs [--only static]')
const files = publication()
const text = name => files.get(name).toString()
const source = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const base = new URL('https://phil8-li.github.io/open-genui-protocol/')
const errors = []
function check(ok, message) {
  if (!ok) errors.push(message)
}

// These templates use quoted attributes, relative site paths and explicit heading levels.
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2]
function page(name, path) {
  const html = text(name)
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? ''
  const tags = head.match(/<(?:meta|link)\b[^>]+>/gi) ?? []
  const metadata = key => tags.find(tag => (attr(tag, 'name') ?? attr(tag, 'property')) === key)
  const content = key => attr(metadata(key) ?? '', 'content')
  check(/<title>[^<]+<\/title>/i.test(head) && content('description')?.trim(), `${name}: missing title or description`)
  check(content('viewport')?.includes('width=device-width'), `${name}: missing viewport`)
  const canonical = tags.filter(tag => attr(tag, 'rel') === 'canonical')
  check(canonical.length === 1 && attr(canonical[0], 'href') === new URL(path, base).href, `${name}: canonical URL`)
  const headings = [...html.matchAll(/<h([1-6])\b/gi)].map(m => Number(m[1]))
  check(headings.filter(n => n === 1).length === 1 && headings.every((n, i) => n <= (headings[i - 1] ?? 0) + 1),
    `${name}: expected one h1 and no skipped heading levels`)
  check(!/<(?:div|span)\b(?![^>]*\srole=)[^>]*\saria-label=/i.test(html), `${name}: label on generic element`)
  check(!/\b(?:lorem ipsum|TODO:|FIXME:)/i.test(html), `${name}: placeholder copy`)
  if (path !== './') return
  // Keep form controls light even on systems that prefer dark mode.
  check(/<html\b[^>]*\sdata-theme="light"/.test(html), `${name}: missing data-theme="light" on <html>`)
  for (const key of ['og:title', 'og:description', 'og:type', 'twitter:card']) check(content(key), `${name}: ${key}`)
  check(content('og:url') === base.href, `${name}: og:url`)
  for (const key of ['og:image', 'twitter:image']) check(content(key) === `${base}og.jpg`, `${name}: ${key}`)
  for (const font of ['InstrumentSans-wdth-wght-latin', 'FragmentMono-latin']) {
    check(files.has(`fonts/${font}.woff2`), `${name}: missing ${font}`)
    check(tags.some(t => attr(t, 'rel') === 'preload' && attr(t, 'as') === 'font' &&
      attr(t, 'href') === `./fonts/${font}.woff2` && /\bcrossorigin\b/.test(t)), `${name}: preload ${font}`)
  }
  const mains = html.match(/<main\b[^>]*>/gi) ?? []
  check(mains.length === 1 && attr(mains[0], 'id') === 'main' && attr(mains[0], 'tabindex') === '-1' &&
    attr(html.match(/<a\b[^>]*>/i)?.[0] ?? '', 'href') === '#main', `${name}: missing skip link or focusable main`)
}
page('index.html', './')
page('compare/index.html', './compare/')

function link(name, ref, localOnly = false) {
  const url = new URL(ref, new URL(name, base))
  // Empty href is the current document (used by the retry links).
  if (ref.startsWith('/') || url.protocol !== 'https:') return errors.push(`${name}: unsupported URL ${ref}`)
  if (localOnly && !ref.startsWith('.')) return errors.push(`${name}: use relative assets or imports: ${ref}`)
  if (url.origin !== base.origin) return
  if (!url.pathname.startsWith(base.pathname)) {
    check(ref.startsWith('https:'), `${name}: link escapes project path: ${ref}`)
    return
  }
  const target = decodeURIComponent(url.pathname.slice(base.pathname.length)) + (url.pathname.endsWith('/') ? 'index.html' : '')
  check(files.has(target), `${name}: missing file for ${ref}`)
  if (files.has(target) && target.endsWith('.html') && url.hash) {
    const id = decodeURIComponent(url.hash.slice(1))
    check([...text(target).matchAll(/\sid=["']([^"']+)["']/g)].some(m => m[1] === id), `${name}: missing anchor ${ref}`)
  }
}

// Assemble the denylist rather than copying private labels or machine paths into source.
const forbidden = [
  'phils-' + 'design-skills', 'phils-' + 'video-skills', 'jet' + 'ski', 'cloud' + 'code', 'design' + ' layer',
  'as' + 'tra', 'mid' + 'day', 'g' + 'm-', 'google' + '3', 'gemini-' + '3.8-flash', 'gemini-' + '3.5-flash',
  'lyria-' + '3.5', 'gpt-' + '6.3', '/' + 'home/', '/' + 'users/',
]
function hygiene(name, body) {
  const lowered = body.toLowerCase()
  check(!forbidden.some(term => lowered.includes(term)) && !/\bg[o]\/\w/i.test(body), `${name}: private name or path`)
  check(!/(?<![\w.+-])[\w.+-]+@(?!example\.(?:com|net|org)\b)[\w.-]+\.[a-z]{2,}\b/i.test(body), `${name}: email address`)
  check(!/curl\b[^|\n]*\|\s*(?:ba)?sh\b/i.test(body), `${name}: pipe to shell`)
}
for (const [name] of files) {
  if (/\.(?:jpg|woff2|ico)$/.test(name)) continue
  const body = text(name)
  hygiene(name, body)
  if (name.endsWith('.html')) {
    const ids = [...body.matchAll(/\sid=["']([^"']+)["']/g)].map(m => m[1])
    check(ids.length === new Set(ids).size, `${name}: duplicate IDs`)
    for (const m of body.matchAll(/\s(href|src)=["']([^"']*)["']/gi)) link(name, m[2], m[1] === 'src')
  }
  if (/\.(?:md|txt)$/.test(name)) {
    for (const m of body.matchAll(/\]\(([^)\s]+)\)/g)) link(name, m[1])
  }
  if (/\.(?:m?js|html)$/.test(name)) {
    for (const m of body.matchAll(/(?<!["'])\b(?:from\s+|import\s*(?:\(\s*)?)["']([^"']+)["']/g)) link(name, m[1], true)
  }
  if (name.endsWith('.css')) {
    const css = body.replace(/\/\*[\s\S]*?\*\//g, '')
    // Exempt only the two known, self-contained paper and stage textures.
    const grains = new Set([
      '7139a4389631be1286f209b2e518d7d6432e41ccc32ce074231bd3ff36622a29',
      '930ba1b42ad7df6971ab3cd48dec17e4c361b8e01353e50c3b4bcb9e9f6dce10',
    ])
    const external = css.replace(/--grain-(?:paper|stage): url\("(data:image\/svg\+xml,[^"]+)"\);/g, (match, tile) =>
      grains.has(createHash('sha256').update(tile).digest('hex')) ? '' : match)
    for (const m of external.matchAll(/url\(\s*["']?([^"')\s]+)/gi)) link(name, m[1], true)
    const outside = css.replace(/(?::root|\[data-theme=[^\]]+\]|\.dark)\s*\{[^}]*\}/g, '')
    check(!/#[a-f\d]{3,8}\b/i.test(outside), `${name}: hex color outside root or theme tokens`)
    check(!/(?<!:where\():not\(\.genui-stage/.test(css), `${name}: put :not(.genui-stage …) inside :where(), or it beats every single class`)
    check(!/\b100v[hw]\b|transition\s*:\s*all\b/i.test(css), `${name}: avoid 100vh, 100vw and transition: all`)
  }
}
for (const name of ['DESIGN.md', 'README.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'AGENTS.md', ...readdirSync(new URL('../docs/', import.meta.url)).map(file => `docs/${file}`)]) hygiene(name, source(name))
check(JSON.stringify(JSON.parse(source('package.json')).files) === '["dist"]', 'package.json: publish dist only')

function tokens(entries, label) {
  const values = new Map()
  for (const [, key, value] of entries) {
    check(!values.has(key), `${label}: duplicate ${key}`)
    values.set(key, value.trim())
  }
  return values
}
const frontmatter = source('DESIGN.md').split(/^---\s*$/m)[1] ?? ''
const tokenBlock = frontmatter.match(/^tokens:\s*\n((?:  [^\n]*\n?)+)/m)?.[1] ?? ''
const documented = tokens(tokenBlock.matchAll(/^  (--[\w-]+): '((?:[^'\n]|'')*)'\s*$/gm), 'DESIGN.md')
const css = text('styles.css').replace(/\/\*[\s\S]*?\*\//g, '')
const roots = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map(m => m[1]).join(';')
const declared = tokens(roots.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g), 'styles.css')
check(declared.size > 0, 'styles.css: no :root tokens')
for (const key of new Set([...documented.keys(), ...declared.keys()])) {
  check(documented.get(key)?.replaceAll("''", "'") === declared.get(key), `DESIGN.md ≠ :root for ${key}`)
}

const home = text('index.html')
for (const marker of [/\sdata-hero(?=[\s>])/g, /\sdata-paper(?=[\s>])/g, /\sdata-beat(?=[\s>])/g, /id="footer-stage"/g]) {
  check(home.match(marker)?.length === 1, `Expected one ${marker}`)
}
const factsList = home.match(/<ul\b[^>]*\bid="facts"[^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? ''
check((factsList.match(/<li\b/gi) ?? []).length === 4, 'Expected four items in #facts')
check(![...files.keys()].some(name => /shader\.js$/.test(name)) && !home.includes('data-shader-host'), 'Retired shader found')

function socialImage(jpg) {
  if (jpg.readUInt16BE(0) !== 0xffd8) return false
  // JPEG segment lengths include the length field, but not the two-byte marker.
  for (let i = 2; i + 9 < jpg.length && jpg[i] === 0xff; i += 2 + jpg.readUInt16BE(i + 2)) {
    if ([0xc0, 0xc1, 0xc2].includes(jpg[i + 1])) return jpg.readUInt16BE(i + 5) === 630 && jpg.readUInt16BE(i + 7) === 1200
  }
  return false
}
check(socialImage(files.get('og.jpg')), 'og.jpg: expected a 1200 × 630 JPEG')
function budget(label, names, limit) {
  const size = names.reduce((total, name) => total + files.get(name).length, 0) / 1024
  console.log(`${label}: ${size.toFixed(1)} / ${limit} KiB`)
  check(size <= limit, `${label}: exceeded ${limit} KiB`)
}
budget('Core', ['index.html', 'styles.css', 'app.js', 'family-motion.js'], 160)
budget('Pages artifact', [...files.keys()], 1280)
if (errors.length) {
  for (const error of errors) console.error(`FAIL ${error}`)
  process.exitCode = 1
} else {
  console.log(`Static checks passed: ${files.size} files, ${declared.size} tokens`)
}
