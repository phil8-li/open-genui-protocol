// Pack the package tarball, install it in a clean folder, and verify old + new consumers
// with and without React installed.
// Usage: node tests/packed-consumer.mjs [--entries surface,dom,react,inspect] [--tmp <dir>]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const argv = process.argv.slice(2)
function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback
}

const rootDir = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))
const entriesFlag = flag("entries", "surface,compile,dom,theme,react,inspect")
const extraEntries = entriesFlag.split(",").map((s) => s.trim()).filter(Boolean)

const baseTmp = flag("tmp", tmpdir())
const workDir = join(baseTmp, `packed-consumer-${process.pid}-${Date.now()}`)
mkdirSync(workDir, { recursive: true })

function run(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
}

function copyPkg(name, destNodeModules) {
  const src = join(rootDir, "node_modules", name)
  if (!existsSync(src)) throw new Error(`Missing devDependency "${name}" in ${src}`)
  const dst = join(destNodeModules, name)
  mkdirSync(resolve(dst, ".."), { recursive: true })
  cpSync(src, dst, { recursive: true })
}

try {
  // 1. Pack tarball
  const packOut = run("npm", ["pack", "--pack-destination", workDir], rootDir).trim()
  const tgzName = packOut.split("\n").pop().trim()
  const tgzPath = join(workDir, tgzName)
  const size = statSync(tgzPath).size
  const tarList = run("tar", ["-tzf", tgzPath], workDir).trim().split("\n")
  console.log(`Packed ${tgzName}: ${size} bytes (${(size / 1024).toFixed(2)} KB), ${tarList.length} entries`)
  for (const entry of tarList) console.log(`  ${entry}`)

  // 2. Clean install WITHOUT React
  const noReactDir = join(workDir, "no-react")
  mkdirSync(noReactDir, { recursive: true })
  writeFileSync(join(noReactDir, "package.json"), JSON.stringify({ name: "consumer-no-react", private: true, type: "module" }))
  run("npm", ["install", "--offline", "--no-audit", "--no-fund", tgzPath], noReactDir)
  copyPkg("typescript", join(noReactDir, "node_modules"))

  // Type-check and run legacy 0.1.0 consumer unchanged
  cpSync(join(rootDir, "fixtures/consumer.mts"), join(noReactDir, "consumer.mts"))
  writeFileSync(
    join(noReactDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmitOnError: true,
      },
      include: ["consumer.mts"],
    }),
  )
  const tscNoReact = join(noReactDir, "node_modules/typescript/bin/tsc")
  run(process.execPath, [tscNoReact], noReactDir)
  run(process.execPath, ["consumer.mjs"], noReactDir)
  console.log("0.1.0 consumer.mts: typecheck + run passed without React")

  if (["surface", "inspect"].every((entry) => extraEntries.includes(entry))) {
    cpSync(join(rootDir, "fixtures/consumer-session.mts"), join(noReactDir, "consumer-session.mts"))
    writeFileSync(join(noReactDir, "tsconfig.json"), readFileSync(join(noReactDir, "tsconfig.json"), "utf8").replace('"consumer.mts"', '"consumer-session.mts"'))
    run(process.execPath, [tscNoReact], noReactDir)
    run(process.execPath, ["consumer-session.mjs"], noReactDir)
    console.log("consumer-session.mts: typecheck + run passed without React")
  }

  if (["surface", "compile", "theme", "inspect"].every((entry) => extraEntries.includes(entry))) {
    cpSync(join(rootDir, "fixtures/consumer-v04.mts"), join(noReactDir, "consumer-v04.mts"))
    writeFileSync(join(noReactDir, "tsconfig.json"), readFileSync(join(noReactDir, "tsconfig.json"), "utf8").replace('"consumer-session.mts"', '"consumer-v04.mts"'))
    run(process.execPath, [tscNoReact], noReactDir)
    run(process.execPath, ["consumer-v04.mjs"], noReactDir)
    console.log("consumer-v04.mts: typecheck + run passed without React")
  }

  // Import every non-React entry without React
  const nonReactSpecs = [
    "@phil8-li/open-genui-protocol",
    "@phil8-li/open-genui-protocol/events",
    "@phil8-li/open-genui-protocol/tree",
    ...extraEntries.filter((e) => e !== "react").map((e) => `@phil8-li/open-genui-protocol/${e}`),
  ]
  const checkNoReactScript = `
for (const spec of ${JSON.stringify(nonReactSpecs)}) {
  const mod = await import(spec)
  if (!mod || Object.keys(mod).length === 0) throw new Error("Empty module: " + spec)
}
let reactErr = null
try {
  await import("@phil8-li/open-genui-protocol/react")
} catch (err) {
  reactErr = err
}
if (!reactErr) throw new Error("./react unexpectedly loaded without react installed")
if (reactErr.code !== "ERR_MODULE_NOT_FOUND" || !String(reactErr.message).includes("react")) {
  throw new Error("Expected clear react module error, got: " + reactErr.code + " " + reactErr.message)
}
console.log("Without React: imported " + ${JSON.stringify(nonReactSpecs)}.join(", ") + "; ./react failed clearly with " + reactErr.code)
`
  writeFileSync(join(noReactDir, "check.mjs"), checkNoReactScript)
  console.log(run(process.execPath, ["check.mjs"], noReactDir).trim())

  // 3. Clean install WITH React
  if (extraEntries.includes("react")) {
    const withReactDir = join(workDir, "with-react")
    mkdirSync(withReactDir, { recursive: true })
    writeFileSync(join(withReactDir, "package.json"), JSON.stringify({ name: "consumer-with-react", private: true, type: "module" }))
    run("npm", ["install", "--offline", "--no-audit", "--no-fund", tgzPath], withReactDir)
    const nm = join(withReactDir, "node_modules")
    for (const dep of ["typescript", "react", "react-dom", "scheduler", "@types/react", "@types/react-dom", "csstype"]) {
      if (existsSync(join(rootDir, "node_modules", dep))) copyPkg(dep, nm)
    }

    cpSync(join(rootDir, "fixtures/consumer.mts"), join(withReactDir, "consumer.mts"))
    cpSync(join(rootDir, "fixtures/consumer-surface.mts"), join(withReactDir, "consumer-surface.mts"))
    cpSync(join(rootDir, "fixtures/consumer-v05.mts"), join(withReactDir, "consumer-v05.mts"))
    writeFileSync(
      join(withReactDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmitOnError: true,
        },
        include: ["consumer.mts", "consumer-surface.mts", "consumer-v05.mts"],
      }),
    )
    const tscWithReact = join(withReactDir, "node_modules/typescript/bin/tsc")
    run(process.execPath, [tscWithReact], withReactDir)
    run(process.execPath, ["consumer.mjs"], withReactDir)
    run(process.execPath, ["consumer-surface.mjs"], withReactDir)
    run(process.execPath, ["consumer-v05.mjs"], withReactDir)

    const allSpecs = [...nonReactSpecs, "@phil8-li/open-genui-protocol/react"]
    writeFileSync(
      join(withReactDir, "check-all.mjs"),
      `for (const s of ${JSON.stringify(allSpecs)}) { const m = await import(s); if (!Object.keys(m).length) throw new Error(s) }\n`,
    )
    run(process.execPath, ["check-all.mjs"], withReactDir)
    console.log("With React: consumer.mts + consumer-surface.mts + consumer-v05.mts typecheck & run passed; all entries imported")

    // 4. README first-step check: execute the first js block verbatim in a fresh empty directory
    const readmeText = readFileSync(join(rootDir, "README.md"), "utf8")
    const installMatch = readmeText.match(/^npm install https:\/\/codeload\.github\.com\/phil8-li\/open-genui-protocol\/tar\.gz\/[0-9a-f]{40} react react-dom$/m)
    assert.ok(installMatch, "README.md install line must include the pinned tarball address and `react react-dom`")
    const jsBlockMatch = readmeText.match(/^```js\b.*\n([\s\S]*?)^```/m)
    assert.ok(jsBlockMatch, "README.md must include a runnable first-step `js` block")

    const readmeDir = join(workDir, "readme-first-step")
    mkdirSync(readmeDir, { recursive: true })
    writeFileSync(join(readmeDir, "package.json"), JSON.stringify({ name: "readme-first-step", private: true, type: "module" }))
    run("npm", ["install", "--offline", "--no-audit", "--no-fund", tgzPath], readmeDir)
    const readmeNm = join(readmeDir, "node_modules")
    for (const dep of ["react", "react-dom", "scheduler"]) {
      if (existsSync(join(rootDir, "node_modules", dep))) copyPkg(dep, readmeNm)
    }
    writeFileSync(join(readmeDir, "card.mjs"), jsBlockMatch[1])
    const cardHtml = run(process.execPath, ["card.mjs"], readmeDir)
    assert.equal((cardHtml.match(/<table\b/g) ?? []).length, 1, "README first-step must render exactly one <table>")
    assert.equal((cardHtml.match(/aria-sort="none"/g) ?? []).length, 2, "README first-step must render two sortable columns")
    assert.equal((cardHtml.match(/<tr\s+data-row-id="/g) ?? []).length, 3, "README first-step must render three data rows")
    assert.ok(cardHtml.includes("Tram 4") && cardHtml.includes("Bus 9") && cardHtml.includes("Ferry"), "README first-step must render all three routes")
    console.log("README first-step card.mjs: ran verbatim in empty directory against packed tarball (1 table, 2 sortable cols, 3 rows)")
  }
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
