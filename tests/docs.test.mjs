// The documentation is part of the contract: its samples run, it names every public name and code, and its links have a target.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { coreCatalog, commonProps, DEFAULT_LIMITS } from "../dist/surface.js"

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "")
const read = (name) => readFileSync(join(root, name), "utf8")
const pages = ["README.md", "AGENTS.md", "CHANGELOG.md", "CONTRIBUTING.md", ...readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`)]
const blocks = (name, language) => [...read(name).matchAll(new RegExp("^```" + language + "\\b.*\\n([\\s\\S]*?)^```", "gm"))].map(([, code]) => code)

// The package can import itself by name, so a sample needs no change.
const run = (code) => execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, encoding: "utf8" })

const DOM = `import { createSyntheticDom } from "./fixtures/dom.mjs"; const dom = createSyntheticDom();`
const FLAT = `${DOM} import * as flat from "@phil8-li/open-genui-protocol"
const { renderKeyed, replay } = flat, root = dom.root, drafts = new Map([["plan", "pro"]])
const option = (value) => ({ value, label: value })
const event = (type, data, surfaceId = "job") => ({ type, data: { surfaceId, ...data } })
const plan = (...options) => ({ id: "plan", type: "field", label: "Plan", options: options.map(option) })
let state = flat.apply(undefined, event("surface.started", { revision: 0, root: { children: [plan("basic", "pro"), { id: "go", type: "button", text: "Go" }] } }))
const update = event("surface.updated", { baseRevision: 0, nextRevision: 1, patch: [{ op: "replace", nodeId: "plan", node: plan("basic") }] })
const seen = []`
const SESSION = `import * as api from "@phil8-li/open-genui-protocol/surface"
const session = api.createSurfaceSession()
const start = JSON.stringify({ v: 2, type: "surface.started", data: { surfaceId: "checkout", revision: 0, root: { children: [{ id: "name", type: "field", label: "Name" }] } } })`

/** For each page the js samples in order: what a host has before the sample, a check after it, and what the output must match. */
const samples = {
  "README.md": [["", "", /<table[\s\S]*aria-sort="none"[\s\S]*Tram 4/]],
  "docs/API.md": [
    ["", "", /opened \[\][\s\S]*pending[\s\S]*Approved 40[\s\S]*already_done/],
    ["", "", /rating[\s\S]*unknown_component/],
    ["", "", /^We raised \*\*\$2\.00\*\*\.\n\{ cookies: 2 \} We raised \*\*\$4\.00\*\*\.\n2 Sell a cookie\n$/],
    [`import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"; import { createStreamCompiler } from "@phil8-li/open-genui-protocol/compile"
      const text = "<state n={1} twice={n * 2} />\\n<slider label=\\"n\\" bind=\\"n\\" max={9} />\\n<metric label=\\"Twice\\" value={twice} />", first = createSurfaceSession(); { const compiler = createStreamCompiler(); compiler.pipe(first); compiler.write(text); compiler.end() }
      first.surface("answer").setInput("c-1", "4"); const stored = { text, checkpoint: first.checkpoint() }, session = createSurfaceSession()`, `console.log(session.surface("answer").getNode("c-2").props.value)`, /^8\n$/],
    ["", "", /^Time:min,Fare:USD stale\n$/],
    ["", "", /^4 completed 2[\s\S]*Leave at the door/],
    [`import { createSyntheticDom } from "./fixtures/dom.mjs"; import { checkoutEvents } from "./fixtures/checkout-replay.mjs"
      const dom = createSyntheticDom(), document = { querySelector: () => dom.root }`, `checkoutEvents.forEach(onEvent); console.log(root.children.length, state.status)`, /^\d+ completed/],
    ["", "", /\$[\s\S]*\n1\n/],
    ["", "", /^resync: [\s\S]*revision_gap/],
    ["", "", /^\d+ \d+ 4\n/],
    ["", "", /placed: \[ 'total' \][\s\S]*updated: \[ 'items', 'price' \][\s\S]*null[\s\S]*unknown_node 2/],
  ],
  "docs/TROUBLESHOOTING.md": [["", "", /^event held trip Revision gap; send surface\.started\.\n$/]],
  "docs/PROTOCOL.md": [
    [`const socket = { send: (text) => console.log(text) }, callYourService = () => {}, redraw = (view, change) => console.log(view.size, change.cause)`,
      `socket.onmessage({ data: JSON.stringify({ type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [] } } }) })`, /^0 opened/],
    [`${SESSION}; import { replay } from "@phil8-li/open-genui-protocol"; import { checkoutEvents } from "./fixtures/checkout-replay.mjs"
      const { final: state } = replay(checkoutEvents), drafts = new Map([["delivery-note", "Door"]])`,
      `const view = session.surface(state.id); console.log(view.getNode("delivery-note").input.value, view.info().status)`, /^Door completed/],
  ],
  "docs/RENDERERS.md": [
    [`${DOM}; const document = { querySelector: () => dom.root }, runAuthorizedAction = async () => ({ status: "succeeded" })`, `
      session.receive({ v: 2, type: "surface.started", data: { surfaceId: "checkout", revision: 0, root: { children: [{ id: "t", type: "text", text: "Hi" }] } } })
      console.log(mounted.element("t"), dom.root.children.length)`, /^undefined 0/],
    [`${DOM}; const document = { querySelector: () => dom.root }; dom.root.ownerDocument.createElement = ((make) => (tag) => Object.assign(make(tag), { dataset: {} }))(dom.root.ownerDocument.createElement)`, `
      session.receive({ v: 2, type: "surface.started", data: { surfaceId: "dashboard", revision: 0, root: { children: [{ id: "b", type: "badge", text: "New", tone: "positive" }] } } })
      const [badge] = dom.root.children; console.log(badge.tagName, badge.textContent, badge.dataset.tone, badge.getAttribute("data-degraded"))`, /^SPAN New positive null\n$/],
  ],
  "docs/DEBUGGING.md": [
    [`${SESSION}; const socket = {}`, `socket.onmessage({ data: start }); console.log(recorder.recording().events.length, session.surfaceIds())`, /^1 \[ 'checkout' \]/],
    [`${SESSION}; const recording = { format: "open-genui-recording", version: 1, dropped: 0, events: [{ at: 0, event: JSON.parse(start) }] }`, `console.log(results[0].outcome)`, /^applied/],
    [`${SESSION.replace("const session = api.createSurfaceSession()", "const { createSurfaceSession } = api")}`, `session.receive(start); console.log(inspector.counts())`, /'event:applied': 1/],
    [`${SESSION}; session.receive(start)`, "console.log(preview)", /^field #name "Name"/],
  ],
  "docs/MIGRATION.md": [
    [`${FLAT}; renderKeyed(root, state, { drafts }); state = flat.apply(state, update); renderKeyed(root, state, { drafts })`.replace("const { renderKeyed, replay } = flat", "const { renderKeyed } = flat").replaceAll("const plan =", "const planOf =").replaceAll("plan(", "planOf("), `console.log(JSON.stringify(fields))`, /"value":"basic","source":"default","held":"pro"/],
    [`${FLAT}; const showHint = (id, text) => seen.push(text), hideHint = (id) => seen.push("hidden"); renderKeyed(root, state, { drafts }); state = flat.apply(state, update)`, `console.log(seen)`, /"pro" is not available now\. Shown: basic/],
    [`${FLAT}; state = flat.apply(state, update)`, `console.log(drafts.get("plan"), flat.readFields(state, { drafts, offList: "show" })[0].value)`, /^pro pro/],
    [`${FLAT}; drafts.clear()`, `console.log(flat.readFields(state, { drafts, emptySelect: "placeholder" })[0])`, /value: undefined/],
    [`const root = { children: [{ id: "a", type: "text", text: "" }] }, patch = [{ op: "remove", nodeId: "a" }]; import { apply, parseSurfaceEvent } from "@phil8-li/open-genui-protocol"`, `console.log(!!parseSurfaceEvent(before), after.reduce(apply, undefined).epoch)`, /^true run-7/],
    [`${FLAT}; const events = [event("surface.started", { revision: 0, root: { children: [] } })]`, "", /^$/],
    [`${FLAT}; const requestSnapshot = (...args) => console.log(...args), events = [event("surface.started", { revision: 0, root: { children: [] } }), event("surface.completed", { revision: 4 })]`, "", /^job 0/],
    [`${FLAT.replace("root = dom.root, ", "")}; const starts = ["a", "b"].map((id) => event("surface.started", { revision: 0, root: { children: [] } }, id)), firstPart = starts, nextPart = [event("surface.completed", { revision: 0 }, "b")]
      const rootFor = () => createSyntheticDom().root, draftsFor = () => new Map()`, `console.log(surfaces.get("a").final.status, surfaces.get("b").final.status)`, /^streaming completed/],
    [`${FLAT}; const surfaceId = "job", actionKeys = new Set([JSON.stringify(["job", "go"])]), send = async () => { throw Error("offline") }, options = { drafts, actionKeys }`, `await onSelect("go"); console.log(actionKeys.size)`, /^0/],
    [`import { createTreeSession } from "@phil8-li/open-genui-protocol/tree"; const group = { id: "items", type: "group", children: [{ id: "a", type: "text", text: "1" }] }, snapshotFromServer = { id: "r", children: [group] }, session = createTreeSession(snapshotFromServer), a = session.getNode("a")`,
      `console.log(session.getNode("a") === a, session.getNode("items").title)`, /^true undefined/],
    ["", "", /^scope_mismatch\nKyoto\n$/],
    [`${DOM} ${SESSION}; import { renderKeyed } from "@phil8-li/open-genui-protocol"; const { toFlatState } = api, root = dom.root; session.receive(start); const view = session.surface("checkout"); view.setInput("name", "Ada")`,
      `console.log(omitted, drafts, root.children.length)`, /^\[\] Map\(1\) \{ 'name' => 'Ada' \} 1/],
  ],
}

test("every page with a js sample is checked here", () => {
  assert.deepEqual(pages.filter((page) => blocks(page, "(?:js|ts|tsx)").length && !samples[page]), [])
  // The browser suite runs the quick start.
  assert.equal(blocks("README.md", "html").length, 1)
})

for (const [page, checks] of Object.entries(samples)) {
  test(`${page}: every js sample runs`, () => {
    const found = blocks(page, "js")
    assert.equal(found.length, checks.length, "A sample was added or removed: change the list in this file too")
    found.forEach((code, i) => {
      const [before, after, expected] = checks[i]
      assert.match(run(`${before}\n${code}\n${after}`), expected, `Sample ${i + 1} of ${page}`)
    })
  })
}

test("G16: the observer example runs as written and prints the resync", () => {
  const example = blocks("docs/API.md", "js").find((code) => code.includes("observer.subscribe("))
  assert.ok(example, "The API reference has no observer example")
  assert.match(run(example), /^resync: /m)
})

test("the messages in PROTOCOL.md apply in a session, in order", () => {
  const events = blocks("docs/PROTOCOL.md", "json")[0].split(/\n(?=\{)/).map((text) => JSON.parse(text))
  const code = `import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
    const session = createSurfaceSession({ onAction() {} })
    for (const event of ${JSON.stringify(events)}) {
      if (event.type === "surface.failed") continue
      if (event.type === "surface.action") { session.surface("trip").setInput("name", "Ada"); console.log(session.surface("trip").act("ok").ok) }
      const { outcome, code } = session.receive(event)
      console.log(event.type, outcome, code ?? "")
    }`
  assert.equal(run(code), "surface.started applied \nsurface.updated applied \nsurface.completed applied \ntrue\nsurface.action ignored unknown_action\n")
})

test("RENDERERS.md: the samples for ./dom and ./react are complete and have the right types", () => {
  const [mount, custom] = blocks("docs/RENDERERS.md", "js"), [react] = blocks("docs/RENDERERS.md", "tsx")
  const files = new Map([
    ["mount.ts", mount.replace('document.querySelector("main")', "$&!").replace(/^/, `import type { ActionOutcome, ActionRequest } from "@phil8-li/open-genui-protocol/surface"
      declare function runAuthorizedAction(action: ActionRequest, signal: AbortSignal): Promise<ActionOutcome>\n`)],
    ["custom.ts", custom.replace("const catalog =", "const catalog: Catalog =").replace('document.querySelector("main")', "$&!").replace("const Badge = (ctx) =>", "const Badge: DomComponent = (ctx) =>").replace("const update = (node) =>", "const update: DomInstance[\"update\"] = (node) =>")
      .replace(/^/, `import type { DomComponent, DomInstance } from "@phil8-li/open-genui-protocol/dom"
      import type { Catalog } from "@phil8-li/open-genui-protocol/surface"\n`)],
    ["react.tsx", react],
  ].map(([name, text]) => [`${root}/docs-sample-${name}`, text]))
  const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, jsx: ts.JsxEmit.ReactJSX }
  const host = ts.createCompilerHost(options), { fileExists, readFile } = host
  host.fileExists = (name) => files.has(name) || fileExists(name)
  host.readFile = (name) => files.get(name) ?? readFile(name)
  host.getSourceFile = (name, target) => { const text = host.readFile(name); return text === undefined ? undefined : ts.createSourceFile(name, text, target) }
  const problems = ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options, host))
  assert.deepEqual(problems.map(({ file, messageText }) => `${file?.fileName}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`), [])
})

test("RENDERERS.md: the React sample draws a form, and the button works", () => {
  const [sample] = blocks("docs/RENDERERS.md", "tsx"), { outputText } = ts.transpileModule(sample, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } })
  const html = run(`${outputText}
    import { createElement } from "react"; import { renderToStaticMarkup } from "react-dom/server"; import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
    const session = createSurfaceSession({ onAction() {} }), draw = () => console.log(renderToStaticMarkup(createElement(Panel, { session })))
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "checkout", revision: 0, root: { children: [{ id: "g", type: "group", children: [
      { id: "f", type: "field", label: "Name", value: "Ada" }, { id: "w", type: "notice", text: "Final sale" }, { id: "b", type: "button", text: "Pay" }] }] } } })
    draw(); session.receive({ type: "surface.completed", data: { surfaceId: "checkout", revision: 0 } }); draw()
    session.settleAction(session.surface("checkout").act("b").action.id, { status: "rejected", message: "The price changed." })
    session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "checkout", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "b", props: { liveAction: true, action: { name: "pay", args: { total: 21 } } } }] } }); draw()`)
  assert.equal(html.split("\n")[0], '<section><label>Name<input type="text" value="Ada"/></label><div data-node-type="notice" data-fallback="true"><p>Final sale</p></div><button disabled="" aria-describedby="b-answer">Pay</button><span id="b-answer" role="status"></span></section>')
  assert.ok(html.split("\n")[1].endsWith('<button aria-describedby="b-answer">Pay</button><span id="b-answer" role="status"></span></section>'))
  assert.ok(html.split("\n")[2].endsWith('<button aria-describedby="b-answer">Pay</button><span id="b-answer" role="status">The price changed.</span></section>'))
})

test("API.md names everything that the entries export", () => {
  const page = read("docs/API.md"), entries = Object.entries(JSON.parse(read("package.json")).exports)
  const files = entries.map(([, { types }]) => join(root, types))
  const program = ts.createProgram(files, { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true }), checker = program.getTypeChecker()
  for (const [i, [entry]] of entries.entries()) {
    const names = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(files[i]))).map(({ name }) => name)
    assert.ok(names.length > 0)
    assert.deepEqual(names.filter((name) => !new RegExp(`\`${name}\\b`).test(page)), [], `Missing for ${entry}`)
  }
})

test("PROTOCOL.md has every component, property, value and limit", () => {
  const page = read("docs/PROTOCOL.md")
  const values = (rule) => [...rule.enum ?? [], ...Object.entries(rule.items?.fields ?? {}).flatMap(([name, field]) => [name, ...values(field)])]
  for (const [type, { props }] of Object.entries(coreCatalog.components)) {
    const row = page.split("\n").find((line) => line.startsWith(`| \`${type}\` |`))
    assert.ok(row, type)
    for (const [name, rule] of Object.entries(props)) for (const word of [name, ...values(rule)]) assert.ok(row.includes(`\`${word}\``), `${type}: ${word}`)
    for (const [name, rule] of Object.entries(props)) if (rule.required) assert.ok(row.includes(`**\`${name}\`**`), `${type}: ${name} is required`)
  }
  for (const [name, rule] of Object.entries(commonProps)) for (const word of [name, ...values(rule)]) assert.ok(page.includes(`\`${word}\``), word)
  for (const name of Object.keys(DEFAULT_LIMITS)) assert.ok(page.includes(`\`${name}\``), name)
})

test("TROUBLESHOOTING.md has every code", () => {
  const page = read("docs/TROUBLESHOOTING.md")
  const union = (file, name) => [...read(file).match(new RegExp(`type ${name} = ([^;]*);`))[1].matchAll(/"(\w+)"/g)].map(([, code]) => code)
  const codes = [["dist/surface-types.d.ts", "SurfaceCode"], ["dist/surface-types.d.ts", "ActCode"], ["dist/index.d.ts", "SurfaceErrorCode"], ["dist/tree.d.ts", "TreeRejectionCategory"]]
    .flatMap(([file, name]) => union(file, name))
  assert.ok(codes.length > 50)
  assert.deepEqual([...codes, "invalid_checkpoint", "unsupported_checkpoint", "surface_exists", "scope_mismatch"].filter((code) => !page.includes(`\`${code}\``)), [])
  const receiveSection = page.split("## Codes of `receive`")[1]?.split("\n## ")[0] ?? ""
  const treeSection = page.split("## Categories of `./tree`")[1]?.split("\n## ")[0] ?? ""
  assert.ok(receiveSection.includes("`validation_failed`"), "TROUBLESHOOTING.md must document validation_failed under Codes of receive")
  assert.ok(treeSection.includes("`validation_failed`"), "TROUBLESHOOTING.md must document validation_failed under Categories of ./tree")
})

test("every link inside the repository has a target", () => {
  // The heading ids of GitHub: lower case, no punctuation, a hyphen for each space.
  const ids = (text) => new Set([...text.replace(/^```[\s\S]*?^```/gm, "").matchAll(/^#+ (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replaceAll(" ", "-")))
  const broken = []
  for (const page of pages) for (const [, link] of read(page).replace(/^```[\s\S]*?^```/gm, "").matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(link)) continue
    const [path, id] = link.split("#"), target = path ? join(dirname(page), path) : page
    if (!existsSync(join(root, target)) || (id && !ids(read(target)).has(id))) broken.push(`${page}: ${link}`)
  }
  assert.deepEqual(broken, [])
})

test("every tracked lockfile has public addresses only", () => {
  const files = execFileSync("git", ["ls-files", "--", "package-lock.json", "*/package-lock.json"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean)
  assert.deepEqual(files.sort(), ["examples/end-to-end-card/package-lock.json", "examples/interactive-surface/package-lock.json", "package-lock.json"])
  // The host alone proves nothing: a mirror can keep its own path behind the public host.
  const registry = /^https:\/\/registry\.npmjs\.org\/(@[^/]+\/)?[^/]+\/-\/[^/]+\.tgz$/, source = /^https:\/\/codeload\.github\.com\/phil8-li\/[^/]+\/tar\.gz\/[0-9a-f]{40}$/
  for (const file of files) {
    const found = Object.entries(JSON.parse(read(file)).packages).filter(([, { resolved }]) => resolved !== undefined)
    assert.ok(found.length > 0, file)
    assert.deepEqual(found.filter(([, { resolved }]) => !registry.test(resolved) && !source.test(resolved)).map(([name, { resolved }]) => `${name}: ${resolved}`), [], file)
    // The name and the version in the address are those of the package.
    assert.deepEqual(found.filter(([path, { name = path.split("node_modules/").at(-1), version, resolved }]) => registry.test(resolved) && resolved !== `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`).map(([path]) => path), [], file)
  }
})

test("one place has the install pin, and the changelog has the present version", () => {
  const pins = pages.flatMap((page) => [...read(page).matchAll(/codeload\.github\.com\/phil8-li\/open-genui-protocol\/tar\.gz\/(\S+)/g)].map(([, pin]) => `${page} ${pin}`))
  assert.equal(pins.length, 1)
  assert.match(pins[0], /^README\.md [0-9a-f]{40}$/)
  assert.ok(read("CHANGELOG.md").includes(`\n## ${JSON.parse(read("package.json")).version}\n`))
})

const absoluteBrowserPath = /CHROME_BIN\s*(?:=|\?\?|\|\|)\s*["'\x60]?(?:\/|[a-z]:[\\/])/i

test("browser path checks cover assignments and defaults", () => {
  for (const op of ["=", " ?? ", " || "]) for (const quote of ["", "'", '"', "`"]) {
    assert.match("CHROME_BIN" + op + quote + "/" + "browser" + quote, absoluteBrowserPath)
    assert.doesNotMatch("CHROME_BIN" + op + quote + "browser" + quote, absoluteBrowserPath)
  }
})

test("public table examples use synthetic titles and portable instructions", () => {
  for (const name of ["tests/comparable-table-browser.mjs", "tests/virtual-table-browser.mjs", "examples/end-to-end-card/tests/browser.mjs"]) {
    assert.doesNotMatch(read(name), absoluteBrowserPath, name)
    assert.doesNotMatch(read(name), /CHROME_BIN=["']?\/|\b[A-Z][a-z]+ [FM]\d+\b/, name)
  }
  const answers = read("examples/end-to-end-card/src/answers.mjs")
  assert.deepEqual([...answers.matchAll(/Title: "([^"]+)"/g)].map(m => m[1]), ["Trail Notes 01", "Trail Notes 02", "Trail Notes 03", "Trail Notes 04"])
  assert.match(read("docs/PERFORMANCE.md"), /Measured on M5 Pro \(15 cores/)
})
