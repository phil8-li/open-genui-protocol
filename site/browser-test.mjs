// Real-browser acceptance check of the pages. Without an address it reads the Pages artifact from memory, so no server runs.
// Run: node site/browser-test.mjs [address]
import assert from 'node:assert/strict'
import { extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { publication } from './stage.mjs'

const base = new URL(process.argv[2] ?? 'https://site.example/open-genui-protocol/')
const modulePath = process.env.PLAYWRIGHT_MODULE
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright-core')
const files = process.argv[2] ? undefined : publication()
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' }
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
const errors = []

async function open(options) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options })
  if (files) await context.route(`${base.origin}/**`, route => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.slice(base.pathname.length)) || 'index.html'
    const body = files.get(name)
    return route.fulfill(body ? { body, contentType: mime[extname(name)] ?? 'text/plain' } : { status: 404 })
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  return page
}

/** Every text of every live surface against the ground that is behind it: WCAG 1.4.3. */
const faintTexts = () => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const color = css => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = css; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data] }
  const light = rgb => { const [r, g, b] = rgb.map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const ground = element => { for (let up = element; up; up = up.parentElement) { const [r, g, b, a] = color(getComputedStyle(up).backgroundColor); if (a === 255) return [r, g, b] } return [255, 255, 255] }
  const faint = []
  let count = 0
  for (const surface of document.querySelectorAll('[data-surface-id]:not([data-node-id])')) {
    const walk = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const element = node.parentElement, style = getComputedStyle(element)
      if (!node.nodeValue.trim() || !element.checkVisibility() || element.closest(':disabled, [aria-disabled="true"]')) continue
      const size = parseFloat(style.fontSize), need = size >= 24 || (size >= 18.66 && style.fontWeight >= 700) ? 3 : 4.5
      const [a, b] = [light(color(element.closest('svg') ? style.fill : style.color).slice(0, 3)), light(ground(element))].sort((x, y) => y - x)
      count++
      if ((a + 0.05) / (b + 0.05) < need) faint.push(`${surface.dataset.surfaceId}: "${node.nodeValue.trim().slice(0, 30)}" ${((a + 0.05) / (b + 0.05)).toFixed(2)}:1`)
    }
  }
  return { count, faint }
}

/** The page is light until somebody chooses, whatever the system prefers, and the live surfaces follow the page. */
async function themes() {
  for (const width of [1440, 390]) for (const colorScheme of ['dark', 'light']) for (const stored of [undefined, 'dark']) {
    const page = await open({ colorScheme, viewport: { width, height: 900 } }), name = `${width} px, system ${colorScheme}, stored ${stored}`
    if (stored) await page.addInitScript(theme => { try { localStorage.setItem('genui-theme', theme) } catch {} }, stored)
    await page.goto(base.href)
    await page.waitForSelector('html.v04-ready')
    const seen = async () => ({ ...await page.evaluate(faintTexts), ...await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, scheme: document.querySelector('meta[name="color-scheme"]').content })) })
    const theme = stored ?? 'light', other = theme === 'light' ? 'dark' : 'light', first = await seen()
    assert(first.count > 300, `${name}: ${first.count} texts`)
    assert.deepEqual({ ...first, count: 0 }, { count: 0, faint: [], theme, scheme: theme }, name)
    await page.evaluate(() => document.querySelector('[data-theme-toggle]').click())
    await page.waitForTimeout(50)
    assert.deepEqual({ ...await seen(), count: 0 }, { count: 0, faint: [], theme: other, scheme: other }, `${name}, after the toggle`)
    await page.context().close()
  }
}

/** In the drawing of the time zones no bar hides another one, and the cursor touches no text, wherever it stands. */
async function timeZones(page) {
  const card = page.locator('[data-showcase="time-zones"]'), slider = card.locator('input[type="range"]')
  for (const hours of [0, 0.5, 7, 9, 14.5, 23.5]) {
    await slider.evaluate((input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })) }, hours)
    assert.equal(await slider.getAttribute('aria-valuetext'), `${hours} h`)
    const hits = await card.locator('svg').first().evaluate(svg => {
      const all = [...svg.children], box = shape => shape.getBBox()
      const touch = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      const line = all.at(-1), halo = all.at(-2), bars = all.filter(shape => shape.tagName === 'rect' && shape !== halo), area = { ...box(line).toJSON?.(), x: box(halo).x, y: box(halo).y, width: box(halo).width, height: box(halo).height }
      return {
        order: [line.tagName, halo.tagName],
        texts: all.filter(shape => shape.tagName === 'text' && touch(box(shape), area)).map(shape => shape.textContent),
        hidden: bars.filter(bar => bar.dataset.tone === 'positive').flatMap(green => bars.filter(bar => bar.dataset.tone === 'info' && touch(box(bar), box(green)))).length,
        inside: box(halo).x < box(line).x && box(line).x < box(halo).x + box(halo).width,
      }
    })
    assert.deepEqual(hits, { order: ['line', 'rect'], texts: [], hidden: 0, inside: true }, `${hours} hours`)
  }
}

/** The rhythm goes around: after pulse 6 comes pulse 1, in both directions. */
async function pulses(page) {
  const card = page.locator('[data-showcase="polyrhythm"]'), value = card.locator('[data-part="value-row"] [data-part="value"]').first(), seen = []
  for (const name of ['Beat 1', ...Array(6).fill('Next pulse'), 'Previous pulse']) {
    await card.getByRole('button', { name }).click()
    seen.push((await value.textContent())[0])
  }
  assert.equal(seen.join(''), '12345616')
}

async function checkout(panel) {
  const field = panel.locator('.mount input')
  const action = panel.locator('.mount button')
  assert(await action.isDisabled())
  await field.fill('DEMO-42')
  const original = await field.elementHandle()
  await original.evaluate(input => input.setSelectionRange(2, 5))
  const total = panel.locator('[data-node-id="price"]')
  for (let i = 0; i < 4; i++) {
    const before = await total.textContent()
    await panel.locator('.stream').click()
    assert.notEqual(await total.textContent(), before)
    assert.deepEqual(await field.evaluate((input, first) => [
      input === first, document.activeElement === first, input.value, input.selectionStart, input.selectionEnd,
    ], original), [true, true, 'DEMO-42', 2, 5])
  }
  await panel.locator('[data-end="completed"]').click()
  assert(await action.isEnabled())
  await action.click()
  assert.match(await panel.locator('.feedback').innerText(), /locally/)
  await panel.locator('.reset').click()
  await panel.locator('[data-end="failed"]').click()
  assert(await action.isDisabled())
  assert(await panel.getByRole('alert').isVisible())
  await panel.locator('.reset').click()
}

async function studio(page) {
  const panel = page.locator('#studio')
  const snapshot = await panel.innerHTML()
  for (const [key, code] of Object.entries({
    id: 'replacement_id_mismatch', range: 'out_of_range', size: 'event_too_large', missing: 'unknown_node',
  })) {
    await page.locator(`[data-error="${key}"]`).click()
    const result = await page.locator('.result').innerText()
    assert(result.includes(code) && result.includes('unchanged'), result)
    assert.equal(await panel.innerHTML(), snapshot)
    assert.equal(await panel.locator('.mount input').inputValue(), 'DEMO-42')
  }
  await page.locator('[data-mode="text"]').click()
  assert.match(await panel.locator('.plain').innerText(), /DEMO-42/)
  await page.locator('[data-mode="replay"]').click()
  await panel.locator('.history input').press('Home')
  assert.match(await panel.locator('output').innerText(), /rev #0/)
  await page.locator('[data-mode="dom"]').click()
  assert.equal(await panel.locator('[data-kind="shared"]').count(), 3)
  assert.equal(await panel.locator('[data-kind="path-copied"]').count(), 2)
  await page.selectOption('#hint', 'fade')
  await page.click('#tick')
  assert.match(await page.textContent('.tag'), /rev #5/)
  assert.equal(await page.getAttribute('#specimen [data-node-id="price"]', 'data-transition'), 'fade')
  await page.selectOption('#view', 'Failed Alert')
  assert(await page.isVisible('#specimen [role="alert"]'))
  await page.selectOption('#view', 'Plain Text')
  assert(await page.isVisible('#specimen .plain'))
  await page.locator('#scrub').press('Home')
  assert.match(await page.textContent('.tag'), /rev #0/)
}

try {
  await themes()
  const page = await open()
  await page.goto(base.href)
  // Base rules for plain elements must not reach past a class: the drawings keep their size, and each swatch its color.
  for (const art of ['#sample .art svg', '#specimen .art svg']) assert((await page.locator(art).boundingBox()).width > 200, art)
  assert.equal(new Set(await page.locator('.swatches button').evaluateAll(all => all.map(button => getComputedStyle(button).backgroundColor))).size, 3)
  // The place to press is larger than the circle, and two of them do not overlap.
  assert.deepEqual(await page.locator('.swatches button').evaluateAll(all => all.map(button => {
    button.scrollIntoView({ block: 'center' })
    const { x, y, width, height } = button.getBoundingClientRect(), at = (dx, dy) => document.elementFromPoint(x + width / 2 + dx, y + height / 2 + dy) === button
    return at(-21, 0) && at(21, 0) && at(0, -21) && at(0, 21)
  })), [true, true, true])
  assert((await page.locator('#scrub').boundingBox()).height >= 44)
  await timeZones(page)
  await pulses(page)
  await checkout(page.locator('#sample'))
  await checkout(page.locator('#studio'))
  await studio(page)
  await page.goto(new URL('replay.html', base).href)
  await page.click('#verify-reconnect')
  assert.equal(JSON.parse(await page.textContent('#reconnect-output')).identicalFinalState, true)
  assert.deepEqual(errors, [])
  console.log('Browser check passed: contrast with a dark and a light system, the time-zone drawing, focus, selection, drafts, gates, rollback, replay, tree sharing, inspector and reconnect')
} finally {
  await browser.close()
}
