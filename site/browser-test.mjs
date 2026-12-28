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
    let name = decodeURIComponent(new URL(route.request().url()).pathname.slice(base.pathname.length)) || 'index.html'
    if (name.endsWith('/')) name += 'index.html'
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

async function layout(page, width) {
  const { count, faint } = await page.evaluate(faintTexts)
  assert(count >= (width === 390 ? 7 : 9), `Measured ${count} live texts`)
  assert.deepEqual(faint, [])
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  assert.equal(await page.locator('meta[name="color-scheme"]').getAttribute('content'), 'light')
  assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  assert((await page.locator('#hero-run').boundingBox()).y + 48 <= page.viewportSize().height)
  assert((await page.locator('#order input').boundingBox()).width > width * .36)
  assert((await page.locator('#order button').boundingBox()).height >= 44)
}

async function edit(field) {
  assert.equal(await field.inputValue(), 'SUMMER')
  await field.fill('DEMO-42')
  const original = await field.elementHandle()
  await original.evaluate(input => input.setSelectionRange(2, 5))
  return async () => assert.deepEqual(await field.evaluate((input, first) => [
    input === first, document.activeElement === first, input.value, input.selectionStart, input.selectionEnd,
  ], original), [true, true, 'DEMO-42', 2, 5])
}

async function hero(page, timed) {
  const form = page.locator('#order')
  const action = form.locator('button')
  const field = form.locator('input')
  const verify = await edit(field)
  const before = await field.boundingBox()
  assert(await action.isDisabled())
  await page.locator('#hero-run').click()
  const amounts = ['$125.00', '$119.00', '$115.00', '$112.00', '$109.00']
  for (let i = timed ? 0 : 4; i < amounts.length; i++) {
    if (timed && i) await page.clock.runFor(1100)
    assert.equal(await form.locator('[data-node-id="price"]').textContent(), amounts[i])
    assert.equal(await action.isEnabled(), i === 4)
    assert.equal(await form.locator('[data-node-id="item"] svg[aria-hidden="true"]').count(), 1)
    await verify()
    assert.deepEqual(await field.boundingBox(), before)
  }
  assert.equal(await form.getAttribute('data-surface-status'), 'completed')
  await action.click()
  assert.match(await page.locator('#hero-status').innerText(), /locally/)
  assert.deepEqual(await page.locator('#ledger li').allTextContents(), amounts.map((price, i) => `0${i + 1}${price}`))
  const example = await page.locator('#footer-run').getAttribute('data-copy')
  assert(example.includes('SUMMER') && !example.includes('DEMO-42'))
  assert.equal(await page.locator('.receipt strong').textContent(), 'SUMMER')
  assert.equal(await page.locator('.receipt-note').textContent(), 'Sample checkout · 5 updates')
}

async function demo(page) {
  const form = page.locator('#preview-form')
  const verify = await edit(form.getByLabel('Promo code'))
  const apply = async value => {
    await page.locator(`[data-value="${value}"]`).click()
    await verify()
    return JSON.parse(await page.locator('#operation').textContent())
  }
  assert.equal((await apply('price'))[0].op, 'set')
  assert.equal((await apply('field'))[0].op, 'insert')
  assert(await form.getByLabel('Gift note').isVisible())
  const snapshot = await form.innerHTML()
  const failed = await apply('bad')
  assert.deepEqual(failed.map(op => op.op), ['set', 'remove'])
  assert.match(await page.locator('#demo-status').innerText(), /unknown_node.*Revision 3.*\$109.00/)
  assert.equal(await form.innerHTML(), snapshot)
  assert.equal((await apply('move'))[0].op, 'move')
  assert(await form.locator('[data-node-id="promo"] + [data-node-id="price"]').isVisible())
  await apply('move')
  await apply('field')
  await apply('price')
  assert.equal(await form.locator('[data-node-id="price"]').textContent(), '$119.00')
  assert.equal(await form.getByLabel('Gift note').count(), 0)
  assert(!await page.locator('footer').evaluate(el => el.outerHTML.includes('DEMO-42')))
}

try {
  for (const width of [1440, 390]) for (const colorScheme of ['light', 'dark']) {
    const page = await open({ colorScheme, viewport: { width, height: width === 1440 ? 900 : 844 } })
    await page.goto(base.href)
    await page.waitForSelector('#preview-form[data-surface-id]')
    await page.evaluate(() => document.fonts.ready)
    await layout(page, width)
    await hero(page, false)
    await demo(page)
    await page.context().close()
  }
  const page = await open({ reducedMotion: 'no-preference' })
  await page.clock.install()
  await page.goto(base.href)
  await page.waitForSelector('#order[data-surface-id] input')
  await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)))
  await hero(page, true)
  await page.goto(new URL('replay.html', base).href)
  await page.click('#verify-reconnect')
  assert.equal(JSON.parse(await page.textContent('#reconnect-output')).identicalFinalState, true)
  assert.deepEqual(errors, [])
  console.log('Browser check passed: contrast, mobile layout, focus, selection, five revisions, order gate, rollback, sample privacy and reconnect')
} finally {
  await browser.close()
}
