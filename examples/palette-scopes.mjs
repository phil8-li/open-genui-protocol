// Side-by-side demo of host task scopes, visible-only input retention, and password redaction.
// Run: node examples/palette-scopes.mjs
import assert from "node:assert/strict"
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import { createInspector, createRecorder, outline } from "@phil8-li/open-genui-protocol/inspect"

const colorField = (extra = {}) => ({ id: "color", type: "field", label: "Accent color", required: true, ...extra })
const previewButton = (extra = {}) => ({
  id: "preview",
  type: "button",
  text: "Preview palette",
  action: { name: "preview", key: "palette-preview", args: { color: { $input: "color" } } },
  ...extra,
})
const start = (epoch, children, meta) => ({
  v: 2,
  ...(meta ? { meta } : {}),
  type: "surface.started",
  data: { surfaceId: "palette", epoch, revision: 0, root: { children } },
})
const update = (epoch, baseRevision, patch) => ({
  v: 2,
  type: "surface.updated",
  data: { surfaceId: "palette", epoch, baseRevision, nextRevision: baseRevision + 1, patch },
})
const complete = (epoch, revision = 0) => ({
  type: "surface.completed",
  data: { surfaceId: "palette", epoch, revision },
})

const line = (label, value) => console.log(`  ${label.padEnd(36)} ${value}`)

// 1. Multi-step color picker (same scope, inputRetention: "scope")
console.log("1. Multi-step color picker (same scope, inputRetention: \"scope\")")
const multiCalls = []
const multiSession = createSurfaceSession({
  scope: "palette-multi",
  inputRetention: "scope",
  onAction: (request) => {
    multiCalls.push(request)
    return { status: "succeeded", message: `Previewing ${request.args.color}` }
  },
})

assert.equal(multiSession.receive(start("step-1", [colorField(), previewButton()])).outcome, "applied")
assert.equal(multiSession.receive(complete("step-1")).outcome, "applied")
assert.equal(multiSession.surface("palette").setInput("color", "crimson"), true)

// Step 2 hides the color field and shows only the Preview button in the same task scope.
assert.equal(multiSession.receive(start("step-2", [previewButton()])).outcome, "applied")
assert.equal(multiSession.receive(complete("step-2")).outcome, "applied")
const multiAct = multiSession.surface("palette").act("preview")

assert.equal(multiAct.ok, true)
assert.equal(multiCalls.length, 1)
assert.deepEqual(multiCalls[0].args, { color: "crimson" })
assert.equal(multiCalls[0].scope, "palette-multi")
assert.equal(multiSession.surface("palette").info().scope, "palette-multi")

line("Step 1 input:", "color = \"crimson\"")
line("Step 2 (color hidden) Preview:", `ok (${multiCalls[0].name} -> ${JSON.stringify(multiCalls[0].args)}, scope: "${multiCalls[0].scope}")`)
console.log()

// 2. Two independent color pickers (isolated scopes via setScope)
console.log("2. Two independent color pickers (isolated scopes via setScope)")
const isoCalls = []
const isoSession = createSurfaceSession({
  onAction: (request) => {
    isoCalls.push(request)
    return { status: "succeeded", message: `Previewing ${request.args.color}` }
  },
})

assert.equal(isoSession.setScope("palette", "palette-1"), true)
assert.equal(isoSession.receive(start("p1-step-1", [colorField(), previewButton()])).outcome, "applied")
assert.equal(isoSession.receive(complete("p1-step-1")).outcome, "applied")
assert.equal(isoSession.surface("palette").setInput("color", "crimson"), true)
const picker1Checkpoint = isoSession.checkpoint()

// Host switches the mounted surface to a second task before delivering Picker 2's stream.
assert.equal(isoSession.setScope("palette", "palette-2"), true)
assert.equal(isoSession.receive(start("p2-step-1", [previewButton()])).outcome, "applied")
assert.equal(isoSession.receive(complete("p2-step-1")).outcome, "applied")
const picker2Act = isoSession.surface("palette").act("preview")
const crossRestore = isoSession.restore(picker1Checkpoint)

assert.equal(picker2Act.ok, false)
assert.equal(picker2Act.code, "invalid_input")
assert.equal(isoCalls.length, 0)
assert.equal(crossRestore.ok, false)
assert.equal(crossRestore.code, "scope_mismatch")

// Switching back to palette-1 allows restoring Picker 1's checkpoint with "crimson" intact.
assert.equal(isoSession.setScope("palette", "palette-1"), true)
const restored = isoSession.restore(picker1Checkpoint)
assert.equal(restored.ok, true)
assert.equal(isoSession.surface("palette").getNode("color").input.value, "crimson")

line("Picker 1 (palette-1) input:", "color = \"crimson\" (checkpoint saved)")
line("Picker 2 (palette-2) Preview:", `refused (${picker2Act.code}; leaks = ${isoCalls.length})`)
line("Restore Picker 1 into palette-2:", `refused (${crossRestore.code})`)
line("Switch back to palette-1 + restore:", `ok (color = "${isoSession.surface("palette").getNode("color").input.value}")`)
console.log()

// 3. Strict visible-only mode (inputRetention: "visible") vs Default mode (inputRetention: "scope")
console.log("3. Retention policy comparison (\"scope\" default vs \"visible\" strict)")

function runRetentionCase(inputRetention, kind) {
  const calls = []
  const session = createSurfaceSession({
    scope: `palette-${inputRetention}`,
    inputRetention,
    onAction: (request) => {
      calls.push(request)
      return { status: "succeeded" }
    },
  })
  const initialChildren = kind === "parent-hidden"
    ? [{ id: "grp", type: "group", children: [colorField()] }, previewButton()]
    : kind === "moved-visible"
      ? [{ id: "g1", type: "group", children: [colorField()] }, { id: "g2", type: "group", children: [] }, previewButton()]
      : [colorField(), previewButton()]

  assert.equal(session.receive(start("s1", initialChildren)).outcome, "applied")
  assert.equal(session.receive(complete("s1")).outcome, "applied")
  assert.equal(session.surface("palette").setInput("color", "crimson"), true)

  if (kind === "removed") {
    assert.equal(session.receive(start("s2", [previewButton()])).outcome, "applied")
    assert.equal(session.receive(complete("s2")).outcome, "applied")
  } else if (kind === "field-hidden") {
    assert.equal(session.receive(update("s1", 0, [{ op: "set", nodeId: "color", props: { hidden: true } }])).outcome, "applied")
    assert.equal(session.receive(complete("s1", 1)).outcome, "applied")
  } else if (kind === "parent-hidden") {
    assert.equal(session.receive(update("s1", 0, [{ op: "set", nodeId: "grp", props: { hidden: true } }])).outcome, "applied")
    assert.equal(session.receive(complete("s1", 1)).outcome, "applied")
  } else if (kind === "moved-visible") {
    assert.equal(session.receive(update("s1", 0, [{ op: "move", nodeId: "color", parentId: "g2" }])).outcome, "applied")
    assert.equal(session.receive(complete("s1", 1)).outcome, "applied")
  }

  const result = session.surface("palette").act("preview")
  const storedInputs = session.checkpoint().surfaces[0].inputs.length
  return {
    ok: result.ok,
    label: result.ok ? `ok (${JSON.stringify(calls[0].args)})` : `refused (${result.code})`,
    storedInputs,
  }
}

const scenarios = [
  ["removed", "Field removed in Step 2", true, false],
  ["field-hidden", "Field set hidden: true", true, false],
  ["parent-hidden", "Parent group set hidden: true", true, false],
  ["moved-visible", "Field moved while still visible", true, true],
]

const col = (text, width) => text.padEnd(width)
console.log(`  ${col("Scenario", 34)} | ${col("scope (default)", 26)} | visible (strict)`)
console.log(`  ${"-".repeat(34)}-+-${"-".repeat(26)}-+-${"-".repeat(26)}`)
for (const [kind, title, expectScopeOk, expectVisibleOk] of scenarios) {
  const def = runRetentionCase("scope", kind)
  const strict = runRetentionCase("visible", kind)
  assert.equal(def.ok, expectScopeOk, `scope mode failed for ${kind}`)
  assert.equal(strict.ok, expectVisibleOk, `visible mode failed for ${kind}`)
  assert.equal(def.storedInputs, 1)
  assert.equal(strict.storedInputs, expectVisibleOk ? 1 : 0)
  console.log(`  ${col(title, 34)} | ${col(def.label, 26)} | ${strict.label}`)
}
console.log()

// 4. Sensitive field check (password never enters checkpoint, snapshot, recorder, or traces)
console.log("4. Sensitive field check (password \"pin\" never leaks to storage or diagnostics)")
const SECRET_PIN = "PIN-9042-VAULT"
const inspector = createInspector()
const recorder = createRecorder()
const secretCalls = []
const secretSession = createSurfaceSession({
  scope: "palette-vault-scope",
  onTrace: (entry) => inspector.onTrace(entry),
  onAction: (request) => {
    secretCalls.push(request)
    return { status: "failed", message: "Retry later" }
  },
})

const feed = (event) => {
  recorder.record(event)
  return secretSession.receive(event)
}

assert.equal(feed(start("v1", [
  colorField(),
  { id: "pin", type: "field", label: "Palette PIN", kind: "password", required: true },
  {
    id: "save",
    type: "button",
    text: "Save locked palette",
    action: { name: "save_palette", args: { color: { $input: "color" }, pin: { $input: "pin" } } },
  },
], { source: "palette-ui", task: "t-42" })).outcome, "applied")
assert.equal(feed(complete("v1")).outcome, "applied")

const secretView = secretSession.surface("palette")
assert.equal(secretView.setInput("color", "crimson"), true)
assert.equal(secretView.setInput("pin", SECRET_PIN), true)
assert.equal(secretView.getNode("pin").input.secret, true)
assert.equal(secretView.act("save").ok, true)
assert.equal(secretCalls[0].args.pin, SECRET_PIN)

const cp = secretSession.checkpoint()
const cpJson = JSON.stringify(cp)
const snapJson = JSON.stringify(secretView.snapshot())
const recJson = JSON.stringify(recorder.recording())
const traceJson = JSON.stringify(inspector.entries())
const outlineText = outline(secretView)

assert.equal(cp.actions[0].args, null)
assert.equal(cpJson.includes(SECRET_PIN), false)
assert.equal(snapJson.includes(SECRET_PIN), false)
assert.equal(recJson.includes(SECRET_PIN), false)
assert.equal(traceJson.includes(SECRET_PIN), false)
assert.equal(traceJson.includes("crimson"), false)
assert.equal(traceJson.includes("palette-vault-scope"), false)
assert.equal(outlineText.includes(SECRET_PIN), false)
assert.equal(outlineText.includes("[redacted]"), true)

line("checkpoint() contains PIN:", "false (action args: null, secret input omitted)")
line("snapshot() contains PIN:", "false (wire content only)")
line("createRecorder() contains PIN:", "false (redacted recording)")
line("onTrace diagnostics contain PIN:", `false (${inspector.entries().length} trace entries; no input/scope text)`)
line("outline() masks PIN:", "true ([redacted])")
console.log("\nAll scope isolation, retention, and secret-redaction checks passed.")
