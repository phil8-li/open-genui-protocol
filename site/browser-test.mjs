// Optional real-browser acceptance check. Bring a local Playwright installation;
// neither the library nor the static Pages build needs browser dependencies.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:8080/open-genui-protocol/')
const modulePath = process.env.PLAYWRIGHT_MODULE
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
const errors = []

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
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(base.href)
  await checkout(page.locator('#sample'))
  await checkout(page.locator('#studio'))
  await studio(page)
  await page.goto(new URL('replay.html', base).href)
  await page.click('#verify-reconnect')
  assert.equal(JSON.parse(await page.textContent('#reconnect-output')).identicalFinalState, true)
  assert.deepEqual(errors, [])
  console.log('Browser check passed: focus, selection, drafts, gates, rollback, replay, tree sharing, inspector and reconnect')
} finally {
  await browser.close()
}
