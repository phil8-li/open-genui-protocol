#!/usr/bin/env node
/**
 * Interleaved A/B benchmark & verification suite for open-genui-protocol.
 *
 * Usage:
 *   node bench-extended.mjs \
 *     [--baseline <dir>] [--candidate <dir>] [--json <output-path>] \
 *     [--seed <int>] [--rounds <int>]
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { createSyntheticDom } from "./fixtures/dom.mjs"

const PINNED_BASELINE_COMMIT = "8dcabf9cc7033db8e79965c7196b80437ced0989"
const REQUIRED_DIST_MODULES = ["index.js", "events.js", "tree.js"]
const ALL_DIST_FILES = ["index.js", "events.js", "tree.js", "index.d.ts", "events.d.ts", "tree.d.ts"]

const { values: cli } = parseArgs({
  options: {
    baseline: { type: "string" },
    candidate: { type: "string", default: "." },
    json: { type: "string" },
    seed: { type: "string", default: "42" },
    rounds: { type: "string", default: "10" },
  },
})

const candidateDir = resolve(cli.candidate)
const seed = Number.parseInt(cli.seed, 10)
const rounds = Number.parseInt(cli.rounds, 10)
assert(Number.isSafeInteger(seed), `Invalid --seed: ${cli.seed}`)
assert(Number.isSafeInteger(rounds) && rounds >= 1, `Invalid --rounds: ${cli.rounds}`)

function verifyDistFiles(dir, label) {
  for (const name of REQUIRED_DIST_MODULES) {
    const filePath = resolve(dir, "dist", name)
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      throw new Error(`Missing required ${label} artifact: ${filePath}`)
    }
  }
}

function resolveBaseline(explicitDir, repoDir) {
  if (explicitDir !== undefined) {
    const dir = resolve(explicitDir)
    verifyDistFiles(dir, "baseline")
    return { dir, label: dir, cleanup: () => {} }
  }
  const verifiedSha = execFileSync(
    "git",
    ["rev-parse", "--verify", `${PINNED_BASELINE_COMMIT}^{commit}`],
    { cwd: repoDir, encoding: "utf8" },
  ).trim()
  assert.equal(
    verifiedSha,
    PINNED_BASELINE_COMMIT,
    `Pinned baseline commit mismatch: expected ${PINNED_BASELINE_COMMIT}, got ${verifiedSha}`,
  )
  const tempDir = mkdtempSync(join(tmpdir(), "open-genui-bench-"))
  try {
    chmodSync(tempDir, 0o700)
    const distDir = join(tempDir, "dist")
    mkdirSync(distDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(tempDir, "package.json"), '{"type":"module"}\n', { mode: 0o600 })
    for (const name of ALL_DIST_FILES) {
      const content = execFileSync("git", ["show", `${PINNED_BASELINE_COMMIT}:dist/${name}`], {
        cwd: repoDir,
      })
      writeFileSync(join(distDir, name), content, { mode: 0o600 })
    }
    verifyDistFiles(tempDir, "materialized baseline")
  } catch (err) {
    rmSync(tempDir, { recursive: true, force: true })
    throw err
  }
  return {
    dir: tempDir,
    label: `git:${PINNED_BASELINE_COMMIT}`,
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
  }
}

/** Deterministic 32-bit PRNG (Mulberry32). */
function mulberry32(initialSeed) {
  let state = initialSeed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function nowNs() {
  return process.hrtime.bigint()
}

function nsToMs(ns) {
  return Number(ns) / 1e6
}

function nsToUs(ns) {
  return Number(ns) / 1e3
}

function roundNum(val, digits = 3) {
  return Number(val.toFixed(digits))
}

function summarize(samples, unit) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const pct = (q) => {
    if (!n) return 0
    if (q === 0.5) {
      const mid = n >> 1
      return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    }
    const idx = Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))
    return sorted[idx]
  }
  const mean = n ? sorted.reduce((acc, v) => acc + v, 0) / n : 0
  return {
    unit,
    sampleCount: n,
    min: roundNum(sorted[0] ?? 0, 4),
    median: roundNum(pct(0.5), 4),
    p95: roundNum(pct(0.95), 4),
    p99: roundNum(pct(0.99), 4),
    max: roundNum(sorted[n - 1] ?? 0, 4),
    mean: roundNum(mean, 4),
  }
}

function compareMetric(before, after) {
  const deltaPct = (b, a) => (b === 0 ? 0 : roundNum(((a - b) / b) * 100, 2))
  const speedup = (b, a) => (a === 0 ? 0 : roundNum(b / a, 3))
  return {
    unit: before.unit,
    before,
    after,
    deltaPct: {
      median: deltaPct(before.median, after.median),
      p95: deltaPct(before.p95, after.p95),
      p99: deltaPct(before.p99, after.p99),
      mean: deltaPct(before.mean, after.mean),
    },
    speedup: {
      median: speedup(before.median, after.median),
      p95: speedup(before.p95, after.p95),
    },
  }
}

function createMemoryTracker() {
  let maxRssBytes = 0
  let maxHeapUsedBytes = 0
  const sample = () => {
    const u = process.memoryUsage()
    if (u.rss > maxRssBytes) maxRssBytes = u.rss
    if (u.heapUsed > maxHeapUsedBytes) maxHeapUsedBytes = u.heapUsed
  }
  return {
    sample,
    result() {
      sample()
      return {
        peakRssMb: roundNum(maxRssBytes / (1024 * 1024), 2),
        peakHeapUsedMb: roundNum(maxHeapUsedBytes / (1024 * 1024), 2),
      }
    },
  }
}

function distSizes(dir) {
  const files = ["index.js", "events.js", "tree.js", "index.d.ts", "events.d.ts", "tree.d.ts"]
  const sizes = {}
  let jsTotal = 0
  let dtsTotal = 0
  for (const name of files) {
    const p = resolve(dir, "dist", name)
    const bytes = existsSync(p) ? statSync(p).size : 0
    sizes[name] = bytes
    if (name.endsWith(".d.ts")) dtsTotal += bytes
    else jsTotal += bytes
  }
  return {
    ...sizes,
    jsTotal,
    dtsTotal,
    total: jsTotal + dtsTotal,
  }
}

async function loadPackage(dir) {
  const indexMod = await import(pathToFileURL(resolve(dir, "dist/index.js")).href)
  const eventsMod = await import(pathToFileURL(resolve(dir, "dist/events.js")).href)
  const treeMod = await import(pathToFileURL(resolve(dir, "dist/tree.js")).href)
  return { dir, index: indexMod, events: eventsMod, tree: treeMod }
}

function countElementListeners(el) {
  if (typeof el.totalListenerCount === "function") return el.totalListenerCount()
  const types = ["input", "change", "compositionstart", "compositionupdate", "compositionend"]
  let sum = 0
  if (typeof el.listenerCount === "function") {
    for (const type of types) sum += el.listenerCount(type)
  }
  if (el.oninput) sum += 1
  if (el.onclick) sum += 1
  return sum
}

function countSubtreeListeners(root) {
  let total = 0
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()
    total += countElementListeners(node)
    if (node.children) {
      for (let i = 0; i < node.children.length; i++) stack.push(node.children[i])
    }
  }
  return total
}

const overallMem = createMemoryTracker()

/**
 * Run an interleaved A/B workload so thermal / OS drift cancels out across rounds:
 * round 0: baseline then candidate
 * round 1: candidate then baseline
 * ...
 */
function runInterleaved({ name, warmup, rounds: totalRounds, runSide, verify }) {
  const baseMem = createMemoryTracker()
  const candMem = createMemoryTracker()

  // Interleaved warmup
  for (let w = 0; w < warmup; w++) {
    const order = w % 2 === 0 ? ["baseline", "candidate"] : ["candidate", "baseline"]
    for (const side of order) runSide(side, true)
  }

  const baseAgg = { totalMs: [], perOpUs: [], perOpMs: [], admissionMs: [], totalWithAdmissionMs: [] }
  const candAgg = { totalMs: [], perOpUs: [], perOpMs: [], admissionMs: [], totalWithAdmissionMs: [] }

  for (let r = 0; r < totalRounds; r++) {
    const order = r % 2 === 0 ? ["baseline", "candidate"] : ["candidate", "baseline"]
    let baseOut
    let candOut
    for (const side of order) {
      const tracker = side === "baseline" ? baseMem : candMem
      const agg = side === "baseline" ? baseAgg : candAgg
      tracker.sample()
      overallMem.sample()
      const res = runSide(side, false)
      tracker.sample()
      overallMem.sample()
      if (res.totalMs !== undefined) agg.totalMs.push(res.totalMs)
      if (res.admissionMs !== undefined) agg.admissionMs.push(res.admissionMs)
      if (res.totalWithAdmissionMs !== undefined) agg.totalWithAdmissionMs.push(res.totalWithAdmissionMs)
      if (res.perOpUs) for (let i = 0; i < res.perOpUs.length; i++) agg.perOpUs.push(res.perOpUs[i])
      if (res.perOpMs) for (let i = 0; i < res.perOpMs.length; i++) agg.perOpMs.push(res.perOpMs[i])
      if (side === "baseline") baseOut = res
      else candOut = res
    }
    if (r === 0 && verify) verify(baseOut, candOut)
  }

  const out = {
    name,
    warmup,
    rounds: totalRounds,
    memory: {
      baseline: baseMem.result(),
      candidate: candMem.result(),
    },
  }
  if (baseAgg.totalMs.length) {
    out.totalMs = compareMetric(summarize(baseAgg.totalMs, "ms"), summarize(candAgg.totalMs, "ms"))
  }
  if (baseAgg.perOpMs.length) {
    out.perOpMs = compareMetric(summarize(baseAgg.perOpMs, "ms"), summarize(candAgg.perOpMs, "ms"))
  }
  if (baseAgg.perOpUs.length) {
    out.perOpUs = compareMetric(summarize(baseAgg.perOpUs, "us"), summarize(candAgg.perOpUs, "us"))
  }
  if (baseAgg.admissionMs.length) {
    out.admissionMs = compareMetric(summarize(baseAgg.admissionMs, "ms"), summarize(candAgg.admissionMs, "ms"))
  }
  if (baseAgg.totalWithAdmissionMs.length) {
    out.totalWithAdmissionMs = compareMetric(
      summarize(baseAgg.totalWithAdmissionMs, "ms"),
      summarize(candAgg.totalWithAdmissionMs, "ms"),
    )
  }
  return out
}

// Load both checkouts (verifying required dist/ modules before importing)
verifyDistFiles(candidateDir, "candidate")
const baselineHandle = resolveBaseline(cli.baseline, candidateDir)
try {
const baselineDir = baselineHandle.dir
const baseline = await loadPackage(baselineDir)
const candidate = await loadPackage(candidateDir)
const pkgs = { baseline, candidate }

// ---------- Deterministic Fixtures (Mulberry32) ----------
const rng = mulberry32(seed)

// 10,000 non-root nodes: 100 groups + 100 * 99 = 9,900 leaves = 10,000 nodes
const treeRoot10k = {
  id: "root",
  children: Array.from({ length: 100 }, (_, g) => ({
    id: `g${g}`,
    type: "group",
    children: Array.from({ length: 99 }, (_, l) => ({
      id: `${g}:${l}`,
      type: "text",
      text: "original",
    })),
  })),
}

const treePrimeBatch = [
  { op: "replace", nodeId: "0:0", node: { id: "0:0", type: "text", text: "original" } },
]

const treeBatches200 = Array.from({ length: 200 }, (_, i) => {
  const g = Math.floor(rng() * 100)
  const l = Math.floor(rng() * 99)
  const id = `${g}:${l}`
  const cents = Math.floor(rng() * 100000)
  return [{ op: "replace", nodeId: id, node: { id, type: "text", text: `v${i}-$${(cents / 100).toFixed(2)}` } }]
})

// 128-item flat surface: 1 field + 126 labels + 1 price
const flatStart = {
  type: "surface.started",
  data: {
    surfaceId: "shop:bench",
    revision: 0,
    root: {
      children: [
        { id: "note", type: "field", label: "Delivery note", value: "", placeholder: "Gate code" },
        ...Array.from({ length: 126 }, (_, i) => ({
          id: `label${i}`,
          type: "text",
          text: `Item ${i} description`,
        })),
        { id: "price", type: "text", text: "$100.00" },
      ],
    },
  },
}

const flatEvents1000 = Array.from({ length: 1000 }, (_, i) => {
  const cents = 1000 + Math.floor(rng() * 99000)
  return {
    type: "surface.updated",
    data: {
      surfaceId: "shop:bench",
      baseRevision: i,
      nextRevision: i + 1,
      patch: [
        {
          op: "replace",
          nodeId: "price",
          node: { id: "price", type: "text", text: `$${(cents / 100).toFixed(2)} (#${i + 1})` },
        },
      ],
    },
  }
})
const expectedFinalPrice = flatEvents1000.at(-1).data.patch[0].node.text
const expectedParseChecksum = 50 * ((1000 * 1001) / 2)

// Precompute flat states for Workload 5
const precomputedStates = {
  baseline: baseline.index.replay([flatStart, ...flatEvents1000]).snapshots,
  candidate: candidate.index.replay([flatStart, ...flatEvents1000]).snapshots,
}
assert.deepEqual(precomputedStates.baseline.at(-1), precomputedStates.candidate.at(-1))

// ---------- Workloads 1-6 (Interleaved A/B) ----------
const heavyWarmup = Math.min(2, Math.max(1, Math.floor(rounds / 2)))
const fastWarmup = 3

// Workload 1: 10,000-node tree, 200 sequential single-leaf replaces — stateless writable default patchTree
const w1 = runInterleaved({
  name: "tree_10k_200_writable_default",
  warmup: heavyWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].tree
    let snapshot = treeRoot10k
    const perOpMs = new Array(treeBatches200.length)
    const tStart = nowNs()
    for (let i = 0; i < treeBatches200.length; i++) {
      const opStart = nowNs()
      snapshot = api.patchTree(snapshot, treeBatches200[i])
      perOpMs[i] = nsToMs(nowNs() - opStart)
      assert(snapshot !== null)
    }
    const totalMs = nsToMs(nowNs() - tStart)
    return { totalMs, perOpMs, snapshot }
  },
  verify(b, c) {
    assert.deepEqual(c.snapshot, b.snapshot)
  },
})

// Workload 2: 10,000-node tree, single-leaf replace — stateless { immutable: true } patchTree
const w2 = runInterleaved({
  name: "tree_10k_200_immutable_stateless",
  warmup: fastWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].tree
    const admitStart = nowNs()
    let snapshot = api.patchTree(treeRoot10k, treePrimeBatch, { immutable: true })
    const admissionMs = nsToMs(nowNs() - admitStart)
    assert(snapshot !== null)
    const perOpUs = new Array(treeBatches200.length)
    const tStart = nowNs()
    for (let i = 0; i < treeBatches200.length; i++) {
      const opStart = nowNs()
      snapshot = api.patchTree(snapshot, treeBatches200[i], { immutable: true })
      perOpUs[i] = nsToUs(nowNs() - opStart)
      assert(snapshot !== null)
    }
    const totalMs = nsToMs(nowNs() - tStart)
    return { admissionMs, totalMs, totalWithAdmissionMs: admissionMs + totalMs, perOpUs, snapshot }
  },
  verify(b, c) {
    assert.deepEqual(c.snapshot, b.snapshot)
  },
})

// Workload 3: 10,000-node tree, single-leaf replace — createTreeSession
const w3 = runInterleaved({
  name: "tree_10k_200_session",
  warmup: fastWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].tree
    const admitStart = nowNs()
    const session = api.createTreeSession(treeRoot10k)
    const admissionMs = nsToMs(nowNs() - admitStart)
    assert(session !== null)
    const perOpUs = new Array(treeBatches200.length)
    let snapshot = session.snapshot()
    const tStart = nowNs()
    for (let i = 0; i < treeBatches200.length; i++) {
      const opStart = nowNs()
      snapshot = session.apply(treeBatches200[i])
      perOpUs[i] = nsToUs(nowNs() - opStart)
      assert(snapshot !== null)
    }
    const totalMs = nsToMs(nowNs() - tStart)
    return { admissionMs, totalMs, totalWithAdmissionMs: admissionMs + totalMs, perOpUs, snapshot }
  },
  verify(b, c) {
    assert.deepEqual(c.snapshot, b.snapshot)
  },
})

// Workload 4: 128-item flat surface (focused field + draft), 1,000 single-leaf price updates — apply + renderKeyed
const w4 = runInterleaved({
  name: "flat_128_1000_apply_and_renderKeyed",
  warmup: fastWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].index
    const { doc, root } = createSyntheticDom()
    const options = { drafts: new Map() }
    let state = api.apply(undefined, flatStart)
    api.renderKeyed(root, state, options)
    const input = root.children[0].children[1]
    input.focus()
    input.value = "Gate 4291"
    input.dispatchEvent("input")

    const perOpUs = new Array(flatEvents1000.length)
    const tStart = nowNs()
    for (let i = 0; i < flatEvents1000.length; i++) {
      const opStart = nowNs()
      state = api.apply(state, flatEvents1000[i])
      api.renderKeyed(root, state, options)
      perOpUs[i] = nsToUs(nowNs() - opStart)
    }
    const totalMs = nsToMs(nowNs() - tStart)

    assert.equal(doc.activeElement, input)
    assert.equal(input.value, "Gate 4291")
    assert.equal(options.drafts.get("note"), "Gate 4291")
    assert.equal(root.children[127].textContent, expectedFinalPrice)
    api.disposeKeyed(root)
    return { totalMs, perOpUs, finalText: root.children[127].textContent }
  },
  verify(b, c) {
    assert.equal(c.finalText, b.finalText)
  },
})

// Workload 4b: 128-item flat surface (focused field + draft), 1,000 single-leaf price updates — apply({ immutable: true }) + renderKeyed
const w4b = runInterleaved({
  name: "flat_128_1000_apply_and_renderKeyed_immutable",
  warmup: fastWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].index
    const { doc, root } = createSyntheticDom()
    const options = { drafts: new Map() }
    const applyOpts = { immutable: true }
    let state = api.apply(undefined, flatStart, applyOpts)
    api.renderKeyed(root, state, options)
    const input = root.children[0].children[1]
    input.focus()
    input.value = "Gate 4291"
    input.dispatchEvent("input")

    const perOpUs = new Array(flatEvents1000.length)
    const tStart = nowNs()
    for (let i = 0; i < flatEvents1000.length; i++) {
      const opStart = nowNs()
      state = api.apply(state, flatEvents1000[i], applyOpts)
      api.renderKeyed(root, state, options)
      perOpUs[i] = nsToUs(nowNs() - opStart)
    }
    const totalMs = nsToMs(nowNs() - tStart)

    assert.equal(doc.activeElement, input)
    assert.equal(input.value, "Gate 4291")
    assert.equal(options.drafts.get("note"), "Gate 4291")
    assert.equal(root.children[127].textContent, expectedFinalPrice)
    api.disposeKeyed(root)
    return { totalMs, perOpUs, finalText: root.children[127].textContent }
  },
  verify(b, c) {
    assert.equal(c.finalText, b.finalText)
  },
})

// Workload 5: 128-item flat surface, 1,000 single-leaf price updates — renderKeyed alone
const w5 = runInterleaved({
  name: "flat_128_1000_renderKeyed_alone",
  warmup: fastWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].index
    const states = precomputedStates[side]
    const { doc, root } = createSyntheticDom()
    const options = { drafts: new Map() }
    api.renderKeyed(root, states[0], options)
    const input = root.children[0].children[1]
    input.focus()
    input.value = "Gate 4291"
    input.dispatchEvent("input")

    const perOpUs = new Array(flatEvents1000.length)
    const tStart = nowNs()
    for (let i = 0; i < flatEvents1000.length; i++) {
      const opStart = nowNs()
      api.renderKeyed(root, states[i + 1], options)
      perOpUs[i] = nsToUs(nowNs() - opStart)
    }
    const totalMs = nsToMs(nowNs() - tStart)

    assert.equal(doc.activeElement, input)
    assert.equal(input.value, "Gate 4291")
    assert.equal(options.drafts.get("note"), "Gate 4291")
    assert.equal(root.children[127].textContent, expectedFinalPrice)
    api.disposeKeyed(root)
    return { totalMs, perOpUs, finalText: root.children[127].textContent }
  },
  verify(b, c) {
    assert.equal(c.finalText, b.finalText)
  },
})

// Workload 6: 50,000 parseSurfaceEvent calls
const w6 = runInterleaved({
  name: "events_50000_parseSurfaceEvent",
  warmup: fastWarmup,
  rounds,
  runSide(side) {
    const api = pkgs[side].events
    let sum = 0
    const tStart = nowNs()
    for (let pass = 0; pass < 50; pass++) {
      for (let i = 0; i < flatEvents1000.length; i++) {
        const parsed = api.parseSurfaceEvent(flatEvents1000[i])
        sum += parsed.data.nextRevision
      }
    }
    const totalMs = nsToMs(nowNs() - tStart)
    assert.equal(sum, expectedParseChecksum)
    return { totalMs, checksum: sum }
  },
  verify(b, c) {
    assert.equal(c.checksum, b.checksum)
  },
})

// ---------- Workload 7: Configured upper-limit & over-limit rejection matrix ----------
function buildDepthChain(depth) {
  let node = { id: `d${depth}`, type: "text", text: "leaf" }
  for (let d = depth - 1; d >= 1; d--) {
    node = { id: `d${d}`, type: "group", children: [node] }
  }
  return { id: "root", children: [node] }
}

function runLimitsMatrix(pkg) {
  const { index, events, tree } = pkg
  const mem = createMemoryTracker()
  const tStart = nowNs()

  // 1. GENUI_TREE_MAX_NODES (10,000 accepted vs 10,001 rejected)
  const maxNodes = tree.GENUI_TREE_MAX_NODES
  assert.equal(maxNodes, 10_000)
  const sessNodes = tree.createTreeSession(treeRoot10k)
  assert(sessNodes !== null && sessNodes.size === maxNodes)
  const validNodeSnap = sessNodes.snapshot()
  const okNodeReplace = sessNodes.apply([
    { op: "replace", nodeId: "0:0", node: { id: "0:0", type: "text", text: "updated" } },
  ])
  assert(okNodeReplace !== null && sessNodes.size === maxNodes)
  const prevNodeSnap = sessNodes.snapshot()
  const rejNodeInsert = sessNodes.apply([
    { op: "insert", parentId: "g0", index: 0, node: { id: "overflow-10001", type: "text", text: "nope" } },
  ])
  assert.equal(rejNodeInsert, null)
  assert.equal(sessNodes.snapshot(), prevNodeSnap)
  assert.equal(sessNodes.size, maxNodes)
  assert.equal(
    tree.patchTree(prevNodeSnap, [
      { op: "insert", parentId: "g0", index: 0, node: { id: "overflow-10001", type: "text", text: "nope" } },
    ]),
    null,
  )
  assert(validNodeSnap !== null)

  // 2. GENUI_TREE_MAX_DEPTH (64 accepted vs 65 rejected)
  const maxDepth = tree.GENUI_TREE_MAX_DEPTH
  assert.equal(maxDepth, 64)
  const chain64 = buildDepthChain(maxDepth)
  const chain65 = buildDepthChain(maxDepth + 1)
  const sessDepth = tree.createTreeSession(chain64)
  assert(sessDepth !== null && sessDepth.size === maxDepth)
  const okDepthReplace = sessDepth.apply([
    { op: "replace", nodeId: `d${maxDepth}`, node: { id: `d${maxDepth}`, type: "group", children: [] } },
  ])
  assert(okDepthReplace !== null)
  const prevDepthSnap = sessDepth.snapshot()
  const rejDepthInsert = sessDepth.apply([
    { op: "insert", parentId: `d${maxDepth}`, index: 0, node: { id: "d65", type: "text", text: "too deep" } },
  ])
  assert.equal(rejDepthInsert, null)
  assert.equal(sessDepth.snapshot(), prevDepthSnap)
  assert.equal(tree.createTreeSession(chain65), null)
  assert.equal(tree.patchTree(chain65, []), null)

  // 3. GENUI_STREAM_MAX_PATCHES (256 accepted vs 257 rejected)
  const maxPatches = events.GENUI_STREAM_MAX_PATCHES
  assert.equal(maxPatches, 256)
  const makePatches = (n) =>
    Array.from({ length: n }, (_, i) => ({
      op: "replace",
      nodeId: "price",
      node: { id: "price", type: "text", text: `p${i}` },
    }))
  const ev256 = {
    type: "surface.updated",
    data: { surfaceId: "shop:bench", baseRevision: 0, nextRevision: 1, patch: makePatches(maxPatches) },
  }
  const ev257 = {
    type: "surface.updated",
    data: { surfaceId: "shop:bench", baseRevision: 1, nextRevision: 2, patch: makePatches(maxPatches + 1) },
  }
  const s0 = index.apply(undefined, flatStart)
  const s1 = index.apply(s0, ev256)
  assert.equal(s1.revision, 1)
  const s1Before = JSON.stringify(s1)
  assert.throws(
    () => index.apply(s1, ev257),
    (err) => err instanceof index.SurfaceError && err.code === "invalid_event",
  )
  assert.equal(JSON.stringify(s1), s1Before)
  // Also check tree session maxPatches
  const treePatchSession = tree.createTreeSession({
    id: "root",
    children: [{ id: "price", type: "text", text: "0" }],
  })
  assert(treePatchSession.apply(makePatches(maxPatches)) !== null)
  const prevTreePatchSnap = treePatchSession.snapshot()
  assert.equal(treePatchSession.apply(makePatches(maxPatches + 1)), null)
  assert.equal(treePatchSession.snapshot(), prevTreePatchSnap)

  // 4. GENUI_MAX_ITEMS (128 accepted vs 129 rejected)
  const maxItems = index.GENUI_MAX_ITEMS
  assert.equal(maxItems, 128)
  assert.equal(s0.items.length, maxItems)
  const s0Before = JSON.stringify(s0)
  const insert129 = {
    type: "surface.updated",
    data: {
      surfaceId: "shop:bench",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        { op: "insert", parentId: "shop:bench", index: 0, node: { id: "extra-129", type: "text", text: "overflow" } },
      ],
    },
  }
  assert.throws(
    () => index.apply(s0, insert129),
    (err) => err instanceof index.SurfaceError && err.code === "too_many_items",
  )
  assert.equal(JSON.stringify(s0), s0Before)

  // 5. GENUI_STREAM_MAX_EVENT_BYTES (512 KiB wireBytes accepted vs 512 KiB + 1 rejected)
  const maxEventBytes = events.GENUI_STREAM_MAX_EVENT_BYTES
  assert.equal(maxEventBytes, 512 * 1024)
  const evOkWire = index.apply(s0, flatEvents1000[0], { wireBytes: maxEventBytes })
  assert.equal(evOkWire.revision, 1)
  const evOkBefore = JSON.stringify(evOkWire)
  assert.throws(
    () => index.apply(evOkWire, flatEvents1000[1], { wireBytes: maxEventBytes + 1 }),
    (err) => err instanceof index.SurfaceError && err.code === "event_too_large",
  )
  assert.equal(JSON.stringify(evOkWire), evOkBefore)

  const elapsedMs = roundNum(nsToMs(nowNs() - tStart), 3)
  return {
    passed: true,
    elapsedMs,
    memory: mem.result(),
    checks: {
      GENUI_TREE_MAX_NODES: { limit: maxNodes, accepted: maxNodes, rejected: maxNodes + 1, snapshotPreserved: true },
      GENUI_TREE_MAX_DEPTH: { limit: maxDepth, accepted: maxDepth, rejected: maxDepth + 1, snapshotPreserved: true },
      GENUI_STREAM_MAX_PATCHES: { limit: maxPatches, accepted: maxPatches, rejected: maxPatches + 1, snapshotPreserved: true },
      GENUI_MAX_ITEMS: { limit: maxItems, accepted: maxItems, rejected: maxItems + 1, snapshotPreserved: true },
      GENUI_STREAM_MAX_EVENT_BYTES: {
        limit: maxEventBytes,
        accepted: maxEventBytes,
        rejected: maxEventBytes + 1,
        snapshotPreserved: true,
      },
    },
  }
}

const w7 = {
  name: "limits_and_over_limit_rejection_matrix",
  baseline: runLimitsMatrix(baseline),
  candidate: runLimitsMatrix(candidate),
}
overallMem.sample()

// ---------- Workload 8: Scale & listener cleanup check ----------
function runScaleAndCleanup(pkg) {
  const { index, tree } = pkg
  const mem = createMemoryTracker()

  // Part A: 1,000 independent instances
  const tInstStart = nowNs()
  const scopes = index.createDraftScope()
  const instances = []
  for (let i = 0; i < 1000; i++) {
    const surfaceId = `surface:${i}`
    const { doc, root } = createSyntheticDom()
    const drafts = scopes.forSurface(surfaceId)
    let state = index.apply(undefined, {
      type: "surface.started",
      data: {
        surfaceId,
        revision: 0,
        root: {
          children: [
            { id: "price", type: "text", text: `$${i}.00` },
            { id: "note", type: "field", label: "Note" },
            { id: "go", type: "button", text: "Go" },
          ],
        },
      },
    })
    index.renderKeyed(root, state, { drafts })
    const input = root.children[1].children[1]
    input.focus()
    input.value = `draft-${i}`
    input.dispatchEvent("input")
    state = index.apply(state, {
      type: "surface.updated",
      data: {
        surfaceId,
        baseRevision: 0,
        nextRevision: 1,
        patch: [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text: `$${i}.50` } }],
      },
    })
    index.renderKeyed(root, state, { drafts })
    assert.equal(doc.activeElement, input)
    assert.equal(drafts.get("note"), `draft-${i}`)
    instances.push({ root, input, surfaceId })
  }
  let residualAfter1000 = 0
  for (const inst of instances) {
    index.disposeKeyed(inst.root)
    residualAfter1000 += countSubtreeListeners(inst.root)
  }
  assert.equal(residualAfter1000, 0)

  // Also test 1,000 independent tree sessions (+ subscribe/unsubscribe if supported)
  let residualSubscribers = 0
  for (let i = 0; i < 1000; i++) {
    const sess = tree.createTreeSession({ id: `t${i}`, children: [{ id: "a", type: "text", text: "x" }] })
    assert(sess !== null)
    if (typeof sess.subscribe === "function") {
      const unsub = sess.subscribe(() => {})
      sess.apply([{ op: "replace", nodeId: "a", node: { id: "a", type: "text", text: "y" } }])
      unsub()
      residualSubscribers += sess.stats().subscriberCount ?? 0
    }
  }
  assert.equal(residualSubscribers, 0)
  const instances1000Ms = roundNum(nsToMs(nowNs() - tInstStart), 3)
  mem.sample()

  // Part B: 100,000 mount/unmount cycles verifying listener count returns to 0
  const cycleState = index.apply(undefined, {
    type: "surface.started",
    data: {
      surfaceId: "cycle:1",
      revision: 0,
      root: {
        children: [
          { id: "note", type: "field", label: "Note" },
          { id: "ok", type: "button", text: "OK" },
        ],
      },
    },
  })
  const cycleDone = index.apply(cycleState, {
    type: "surface.completed",
    data: { surfaceId: "cycle:1", revision: 0 },
  })
  const { root: cycleRoot } = createSyntheticDom()
  const cycleDrafts = new Map()
  const onSelect = () => {}
  let maxResidualListeners = 0
  const tCyclesStart = nowNs()
  for (let i = 0; i < 100_000; i++) {
    index.renderKeyed(cycleRoot, cycleDone, { drafts: cycleDrafts, onSelect })
    const inputEl = cycleRoot.children[0].children[1]
    const btnEl = cycleRoot.children[1]
    index.disposeKeyed(cycleRoot)
    const remaining = countElementListeners(inputEl) + countElementListeners(btnEl)
    if (remaining > maxResidualListeners) maxResidualListeners = remaining
    cycleRoot.replaceChildren()
  }
  const cycles100kMs = roundNum(nsToMs(nowNs() - tCyclesStart), 3)
  assert.equal(maxResidualListeners, 0)
  assert.equal(countSubtreeListeners(cycleRoot), 0)

  return {
    passed: true,
    instances1000: {
      count: 1000,
      elapsedMs: instances1000Ms,
      residualDomListeners: residualAfter1000,
      residualTreeSubscribers: residualSubscribers,
    },
    mountUnmount100k: {
      cycles: 100_000,
      elapsedMs: cycles100kMs,
      maxResidualListeners,
      finalListeners: countSubtreeListeners(cycleRoot),
    },
    memory: mem.result(),
  }
}

const w8 = {
  name: "scale_1000_instances_and_100k_mount_unmount",
  baseline: runScaleAndCleanup(baseline),
  candidate: runScaleAndCleanup(candidate),
}
overallMem.sample()

// ---------- Workload 9: Compact batch wire compression + JSON round-trip check ----------
function runWireCompression(pkg) {
  const { index, events } = pkg
  const tStart = nowNs()
  const rawJson = JSON.stringify(flatEvents1000)
  const jsonBytes = Buffer.byteLength(rawJson, "utf8")
  const roundTripped = JSON.parse(rawJson)
  assert.deepEqual(roundTripped, flatEvents1000)

  const compact = events.encodeSurfaceEventBatch(flatEvents1000)
  assert(typeof compact === "string" && compact.length > 0)
  const compactBytes = Buffer.byteLength(compact, "utf8")
  const decoded = events.decodeSurfaceEventBatch(compact)
  assert.deepEqual(decoded, flatEvents1000)

  const finalRaw = index.replay([flatStart, ...flatEvents1000]).final
  const finalJson = index.replay([flatStart, ...roundTripped]).final
  const finalCompact = index.replay([flatStart, ...decoded]).final
  assert.deepEqual(finalJson, finalRaw)
  assert.deepEqual(finalCompact, finalRaw)

  const elapsedMs = roundNum(nsToMs(nowNs() - tStart), 3)
  return {
    passed: true,
    eventCount: flatEvents1000.length,
    jsonBytes,
    compactBytes,
    savedBytes: jsonBytes - compactBytes,
    reductionPct: roundNum(((jsonBytes - compactBytes) / jsonBytes) * 100, 2),
    compressionRatio: roundNum(jsonBytes / compactBytes, 3),
    elapsedMs,
  }
}

const w9 = {
  name: "compact_batch_wire_compression_and_roundtrip",
  baseline: runWireCompression(baseline),
  candidate: runWireCompression(candidate),
}

// ---------- dist/ Artifact Sizes ----------
const baseDist = distSizes(baselineDir)
const candDist = distSizes(candidateDir)
const distReport = {
  baseline: baseDist,
  candidate: candDist,
  deltaBytes: {
    "index.js": candDist["index.js"] - baseDist["index.js"],
    "events.js": candDist["events.js"] - baseDist["events.js"],
    "tree.js": candDist["tree.js"] - baseDist["tree.js"],
    jsTotal: candDist.jsTotal - baseDist.jsTotal,
    dtsTotal: candDist.dtsTotal - baseDist.dtsTotal,
    total: candDist.total - baseDist.total,
  },
  deltaPct: {
    jsTotal: baseDist.jsTotal ? roundNum(((candDist.jsTotal - baseDist.jsTotal) / baseDist.jsTotal) * 100, 2) : 0,
    total: baseDist.total ? roundNum(((candDist.total - baseDist.total) / baseDist.total) * 100, 2) : 0,
  },
}

const report = {
  meta: {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    seed,
    rounds,
    baselineSource: baselineHandle.label,
    candidateDir,
    timestamp: new Date().toISOString(),
    overallMemory: overallMem.result(),
  },
  distSizes: distReport,
  workloads: {
    w1_tree10kWritableDefault: w1,
    w2_tree10kImmutableStateless: w2,
    w3_tree10kSession: w3,
    w4_flat128ApplyAndRender: w4,
    w4b_flat128ApplyAndRenderImmutable: w4b,
    w5_flat128RenderAlone: w5,
    w6_parseSurfaceEvent50k: w6,
    w7_limitsRejectionMatrix: w7,
    w8_scaleAndListenerCleanup: w8,
    w9_compactWireAndRoundTrip: w9,
  },
}

// ---------- Human-readable Summary ----------
function fmtCompare(label, cmp) {
  const b = cmp.before
  const a = cmp.after
  const u = cmp.unit
  const dP50 = cmp.deltaPct.median >= 0 ? `+${cmp.deltaPct.median}%` : `${cmp.deltaPct.median}%`
  const dP95 = cmp.deltaPct.p95 >= 0 ? `+${cmp.deltaPct.p95}%` : `${cmp.deltaPct.p95}%`
  return (
    `  ${label.padEnd(46)} ` +
    `P50: ${b.median.toFixed(3)} -> ${a.median.toFixed(3)} ${u} (${dP50}, ${cmp.speedup.median}x) | ` +
    `P95: ${b.p95.toFixed(3)} -> ${a.p95.toFixed(3)} ${u} (${dP95})`
  )
}

console.log(`=== open-genui-protocol Extended Interleaved A/B Benchmark ===`)
console.log(`Node ${process.version} | seed=${seed} | rounds=${rounds}`)
console.log(`Baseline : ${baselineHandle.label}`)
console.log(`Candidate: ${candidateDir}`)
console.log("")
console.log("Workloads (interleaved A/B rounds):")
console.log(fmtCompare("1. 10k tree writable default (200-op total)", w1.totalMs))
console.log(fmtCompare("   10k tree writable default (per-op)", w1.perOpMs))
console.log(fmtCompare("2. 10k tree immutable stateless (per-op)", w2.perOpUs))
console.log(fmtCompare("   10k tree immutable stateless (200-op)", w2.totalMs))
console.log(fmtCompare("   10k tree immutable admission", w2.admissionMs))
console.log(fmtCompare("3. 10k tree createTreeSession (per-op)", w3.perOpUs))
console.log(fmtCompare("   10k tree createTreeSession (200-op)", w3.totalMs))
console.log(fmtCompare("   10k tree createTreeSession admission", w3.admissionMs))
console.log(fmtCompare("4. 128-item apply+renderKeyed (per-op)", w4.perOpUs))
console.log(fmtCompare("   128-item apply+renderKeyed (1000-op)", w4.totalMs))
console.log(fmtCompare("4b. 128-item apply+render immutable (per-op)", w4b.perOpUs))
console.log(fmtCompare("    128-item apply+render immutable (1000-op)", w4b.totalMs))
console.log(fmtCompare("5. 128-item renderKeyed alone (per-op)", w5.perOpUs))
console.log(fmtCompare("   128-item renderKeyed alone (1000-op)", w5.totalMs))
console.log(fmtCompare("6. 50,000 parseSurfaceEvent (total)", w6.totalMs))
console.log("")
console.log(
  `7. Limits matrix: baseline=${w7.baseline.passed} (${w7.baseline.elapsedMs}ms), ` +
    `candidate=${w7.candidate.passed} (${w7.candidate.elapsedMs}ms)`,
)
console.log(
  `8. Scale & cleanup: 1k instances=${w8.candidate.instances1000.elapsedMs}ms (residual=${w8.candidate.instances1000.residualDomListeners}), ` +
    `100k mount/unmount=${w8.candidate.mountUnmount100k.elapsedMs}ms (residual=${w8.candidate.mountUnmount100k.finalListeners})`,
)
console.log(
  `9. Compact batch (1,000 events): ${w9.candidate.jsonBytes} JSON bytes -> ` +
    `${w9.candidate.compactBytes} framed bytes (${w9.candidate.reductionPct}% smaller, ${w9.candidate.compressionRatio}x)`,
)
console.log(
  `dist/ sizes: JS ${baseDist.jsTotal} -> ${candDist.jsTotal} B (${distReport.deltaPct.jsTotal}%), ` +
    `total (incl .d.ts) ${baseDist.total} -> ${candDist.total} B (${distReport.deltaPct.total}%)`,
)
console.log(
  `Peak memory: RSS=${report.meta.overallMemory.peakRssMb} MB, heapUsed=${report.meta.overallMemory.peakHeapUsedMb} MB`,
)

if (cli.json) {
  const outPath = resolve(cli.json)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8")
  console.log(`JSON report written to ${outPath}`)
}
} finally {
  baselineHandle.cleanup()
}
