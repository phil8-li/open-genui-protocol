// Optional Chromium integration test: CHROME_BIN=/path/to/chrome node fixtures/browser-ime.mjs
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkoutEvents } from "./checkout-replay.mjs"

// Load this checkout's ESM without a server, external requests or a browser dependency.
const source = name => readFile(new URL(`../dist/${name}.js`, import.meta.url), "utf8")
const url = js => `data:text/javascript;base64,${Buffer.from(js).toString("base64")}`
const events = url(await source("events"))
const tree = url((await source("tree")).replaceAll("./events.js", events))
const entry = url((await source("index")).replaceAll("./events.js", events).replaceAll("./tree.js", tree))
const profile = await mkdtemp(join(process.env.PROFILE_DIR ?? tmpdir(), "genui-"))
const chrome = spawn(process.env.CHROME_BIN ?? "google-chrome", [
  "--headless", "--disable-background-networking", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank",
], { stdio: ["ignore", "ignore", "inherit", "pipe", "pipe"] })
const closed = once(chrome, "close")
const pending = new Map()
function disconnected(error) {
  for (const { reject } of pending.values()) reject(error)
  pending.clear()
}
chrome.stdio[3].on("error", disconnected)
chrome.stdio[4].on("error", disconnected)
closed.then(() => disconnected(Error("Chrome exited")), disconnected)
let serial = 0, buffer = ""
chrome.stdio[4].setEncoding("utf8").on("data", chunk => {
  const frames = (buffer + chunk).split("\0")
  buffer = frames.pop()
  for (const frame of frames) {
    const { id, result, error } = JSON.parse(frame)
    if (pending.has(id)) {
      const { reject, resolve } = pending.get(id)
      pending.delete(id)
      if (error) reject(Error(error.message))
      else resolve(result)
    }
  }
})
function send(method, params, sessionId) {
  const id = ++serial
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0")
  })
}
try {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" })
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
  async function evaluate(expression) {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    }, sessionId)
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  await evaluate(`import('${entry}').then(({ replay, renderKeyed }) => {
    const { snapshots } = replay(${JSON.stringify(checkoutEvents)})
    const drafts = new Map(), actionKeys = new Set()
    window.calls = 0
    window.renderAt = i => renderKeyed(document.body, snapshots[i], { drafts, actionKeys, onSelect: () => calls++ })
    renderAt(0)
    const field = document.querySelector('input')
    field.focus()
    const composition = []
    for (const event of ['compositionstart', 'compositionend']) field.addEventListener(event, () => composition.push(event))
    window.check = () => [document.activeElement === field, document.querySelector('input') === field,
      field.value, drafts.get('delivery-note'), field.selectionStart, field.selectionEnd, composition]
  })`)
  await send("Input.imeSetComposition", { text: "中文", selectionStart: 1, selectionEnd: 2 }, sessionId)
  // Preedit stays in the input without leaking into host drafts until compositionend.
  const during = [true, true, "中文", null, 1, 2, ["compositionstart"]]
  assert.deepEqual(await evaluate("check()"), during)
  for (const revision of [1, 2]) assert.deepEqual(await evaluate(`renderAt(${revision}); check()`), during)
  await send("Input.insertText", { text: "中文" }, sessionId)
  assert.deepEqual(await evaluate("renderAt(3); check()"), [true, true, "中文", "中文", 2, 2, ["compositionstart", "compositionend"]])
  assert.equal(await evaluate(`const button = document.querySelector('button'); button.click(); button.click();
    renderAt(0); renderAt(3); button.click(); calls`), 1)
  console.log("Chromium: composition, selection, draft, focus, node reuse and action replay passed")
} finally {
  chrome.kill()
  try { await closed } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }) }
}
