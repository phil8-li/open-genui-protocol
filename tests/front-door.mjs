// Front-door check: extracts the install command, first runnable JS example, and public entry
// points table from README.md, installs the pinned commit in a fresh empty folder, runs card.mjs,
// checks every promise in README.md, and fails if the pinned commit lacks any entry, exported
// symbol, or version that HEAD ships. Pass --strict-dist to also require byte-identical dist/.
// Usage: node tests/front-door.mjs [--live] [--strict-dist] [--commit <sha>]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const defaultRootDir = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))

export function parseReadmeFrontDoor(readmeText) {
  const installMatch = readmeText.match(
    /^(npm install (https:\/\/codeload\.github\.com\/phil8-li\/open-genui-protocol\/tar\.gz\/([0-9a-f]{40}))((?: [a-z0-9@./-]+)*))$/m,
  )
  assert.ok(installMatch, "README.md must include the pinned tarball install command")
  const installCommand = installMatch[1]
  const tarballUrl = installMatch[2]
  const commit = installMatch[3]
  const extraPackages = installMatch[4].trim().split(/\s+/).filter(Boolean)

  const jsBlockMatch = readmeText.match(/^```js\b[^\n]*\n([\s\S]*?)^```/m)
  assert.ok(jsBlockMatch, "README.md must include a runnable first-step `js` block")
  const cardSource = jsBlockMatch[1]

  const sectionMatch = readmeText.match(/^## Public entry points\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
  assert.ok(sectionMatch, "README.md must include a `## Public entry points` section")
  const entryPoints = []
  for (const line of sectionMatch[1].split("\n")) {
    const row = line.match(/^\|\s*`(@phil8-li\/open-genui-protocol(?:\/[^`]+)?)`\s*\|/)
    if (!row) continue
    const specifier = row[1]
    const exportKey = specifier === "@phil8-li/open-genui-protocol" ? "." : `.${specifier.slice("@phil8-li/open-genui-protocol".length)}`
    if (!entryPoints.some((e) => e.specifier === specifier)) {
      entryPoints.push({ specifier, exportKey })
    }
  }
  assert.ok(entryPoints.length > 0, "README.md `## Public entry points` table must list at least one entry")

  return { installCommand, tarballUrl, commit, extraPackages, cardSource, entryPoints }
}

function splitExportList(listText) {
  return listText
    .split(",")
    .map((part) => part.replace(/\btype\s+/g, "").trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
      return m ? m[2] : part.match(/^([A-Za-z_$][\w$]*)$/)?.[1]
    })
    .filter(Boolean)
}

export function collectDtsExports(relPath, readDts, seen = new Set()) {
  if (seen.has(relPath)) return new Set()
  seen.add(relPath)
  const content = readDts(relPath)
  assert.ok(typeof content === "string", `Missing declaration file: ${relPath}`)
  const names = new Set()
  const baseDir = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/") + 1) : ""
  const resolveRef = (spec) => `${baseDir}${spec.replace(/^\.\//, "").replace(/\.ts$/, ".d.ts")}`

  for (const m of content.matchAll(/^export\s+(?:type\s+)?\*\s+from\s+"(\.\/[^"]+)";?/gm)) {
    for (const name of collectDtsExports(resolveRef(m[1]), readDts, seen)) names.add(name)
  }
  for (const m of content.matchAll(/^export\s+(?:type\s+)?\{([\s\S]*?)\}(?:\s+from\s+"[^"]+")?;?/gm)) {
    for (const name of splitExportList(m[1])) names.add(name)
  }
  for (const m of content.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(m[1])
  }
  return names
}

function run(cmd, args, cwd, env = process.env) {
  return execFileSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] })
}

function copyPkg(rootDir, name, destNodeModules) {
  const src = join(rootDir, "node_modules", name)
  if (!existsSync(src)) throw new Error(`Missing devDependency "${name}" in ${src}`)
  const dst = join(destNodeModules, name)
  mkdirSync(resolve(dst, ".."), { recursive: true })
  cpSync(src, dst, { recursive: true })
}

function verifyCardHtml(html) {
  assert.ok(html.startsWith("<!doctype html>"), "card output must start with <!doctype html>")
  assert.ok(html.includes('<meta charset="utf-8">'), "card output must include <meta charset=\"utf-8\">")
  assert.ok(html.includes("<title>Card</title>"), "card output must include <title>Card</title>")
  assert.equal((html.match(/<table\b/g) ?? []).length, 1, "card output must render exactly one <table>")
  assert.equal((html.match(/aria-sort="none"/g) ?? []).length, 2, "card output must render two aria-sort=\"none\" sortable columns")
  assert.equal((html.match(/<tr\s+data-row-id="/g) ?? []).length, 3, "card output must render three data-row-id rows")
  for (const route of ["Tram 4", "Bus 9", "Ferry"]) {
    assert.ok(html.includes(route), `card output must include route "${route}"`)
  }
  const bars = html.match(/border-block-start:6px solid[^"]*/g) ?? []
  assert.equal(bars.length, 6, "card output must render proportional border-block-start bars for 3 rows x 2 numeric columns")
  for (const expectedWidth of ["inline-size:77.419355%", "inline-size:100%", "inline-size:58.064516%", "inline-size:40%", "inline-size:32%"]) {
    assert.ok(html.includes(expectedWidth), `card output must include proportional bar width "${expectedWidth}"`)
  }
}

export function hasCommit(rootDir, ref) {
  try {
    const commit = run("git", ["rev-parse", "--verify", `${ref}^{commit}`], rootDir).trim()
    run("git", ["merge-base", "--is-ancestor", commit, "HEAD"], rootDir)
    return commit
  } catch {
    return null
  }
}

export function runFrontDoorCheck({
  rootDir = defaultRootDir,
  readmeText = readFileSync(join(rootDir, "README.md"), "utf8"),
  commitOverride = null,
  live = process.env.FRONT_DOOR_LIVE === "1",
  strictDist = process.env.FRONT_DOOR_STRICT_DIST === "1",
  workParent = tmpdir(),
} = {}) {
  const parsed = parseReadmeFrontDoor(readmeText)
  const rawCommit = commitOverride ?? parsed.commit
  const commit = run("git", ["rev-parse", "--verify", `${rawCommit}^{commit}`], rootDir).trim()

  // Verify the commit exists in history as an ancestor of HEAD.
  try {
    run("git", ["merge-base", "--is-ancestor", commit, "HEAD"], rootDir)
  } catch {
    throw new Error(`Pinned commit ${commit} is not an ancestor of HEAD`)
  }

  const workDir = mkdtempSync(join(workParent, "front-door-"))
  try {
    const appDir = join(workDir, "genui-quickstart")
    mkdirSync(appDir, { recursive: true })

    if (live) {
      const liveUrl = commitOverride
        ? parsed.tarballUrl.replace(parsed.commit, commit)
        : parsed.tarballUrl
      run("npm", ["init", "-y"], appDir)
      run("npm", ["install", "--no-audit", "--no-fund", liveUrl, ...parsed.extraPackages], appDir)
    } else {
      const tarballPath = join(workDir, `pkg-${commit.slice(0, 12)}.tar.gz`)
      execFileSync("git", ["archive", "--format=tar.gz", "--prefix=package/", "-o", tarballPath, commit], {
        cwd: rootDir,
        stdio: ["ignore", "pipe", "pipe"],
      })
      writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "genui-quickstart", private: true, type: "module" }))
      run("npm", ["install", "--offline", "--no-audit", "--no-fund", tarballPath], appDir)
      const nm = join(appDir, "node_modules")
      for (const dep of new Set([...parsed.extraPackages, "scheduler"])) {
        if (existsSync(join(rootDir, "node_modules", dep))) copyPkg(rootDir, dep, nm)
      }
    }

    // 1. Run README's first JS example verbatim and verify every promise.
    writeFileSync(join(appDir, "card.mjs"), parsed.cardSource)
    const cardHtml = run(process.execPath, ["card.mjs"], appDir).trim()
    verifyCardHtml(cardHtml)

    // 2. Verify package version and every public entry point listed in README exists and loads cleanly.
    const installedPkgDir = join(appDir, "node_modules", "@phil8-li", "open-genui-protocol")
    const installedPkg = JSON.parse(readFileSync(join(installedPkgDir, "package.json"), "utf8"))
    const headPkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"))
    assert.equal(
      installedPkg.version,
      headPkg.version,
      `Pinned commit ${commit.slice(0, 7)} has version ${installedPkg.version}, expected ${headPkg.version}`,
    )

    const missingExports = parsed.entryPoints.filter((e) => !installedPkg.exports?.[e.exportKey])
    assert.equal(
      missingExports.length,
      0,
      `Pinned commit ${commit.slice(0, 7)} is missing README entry points in package.json#exports: ${missingExports.map((e) => e.specifier).join(", ")}`,
    )

    const loadScript = `
for (const spec of ${JSON.stringify(parsed.entryPoints.map((e) => e.specifier))}) {
  const mod = await import(spec)
  if (!mod || Object.keys(mod).length === 0) throw new Error("Empty module: " + spec)
}
`
    writeFileSync(join(appDir, "check-entries.mjs"), loadScript)
    run(process.execPath, ["check-entries.mjs"], appDir)

    // 3. Verify every public symbol exported by HEAD's dist/*.d.ts is exported by the pinned commit's dist/*.d.ts.
    const readHeadDts = (rel) => readFileSync(join(rootDir, rel), "utf8")
    const readPinnedDts = (rel) => {
      const full = join(installedPkgDir, rel)
      return existsSync(full) ? readFileSync(full, "utf8") : undefined
    }
    const missingSymbols = []
    for (const entry of parsed.entryPoints) {
      const headTypes = headPkg.exports?.[entry.exportKey]?.types
      const pinTypes = installedPkg.exports?.[entry.exportKey]?.types
      if (!headTypes) continue
      assert.ok(pinTypes, `Pinned commit ${commit.slice(0, 7)} is missing types for ${entry.specifier}`)
      const headRel = headTypes.replace(/^\.\//, "")
      const pinRel = pinTypes.replace(/^\.\//, "")
      const headSyms = collectDtsExports(headRel, readHeadDts)
      const pinSyms = collectDtsExports(pinRel, readPinnedDts)
      for (const sym of headSyms) {
        if (!pinSyms.has(sym)) missingSymbols.push(`${entry.specifier}:${sym}`)
      }
    }
    assert.equal(
      missingSymbols.length,
      0,
      `Pinned commit ${commit.slice(0, 7)} is missing symbols exported by HEAD: ${missingSymbols.slice(0, 20).join(", ")}${missingSymbols.length > 20 ? ` (+${missingSymbols.length - 20} more)` : ""}`,
    )

    // 4. Optional strict release check: verify dist/ is byte-for-byte identical to HEAD.
    if (strictDist) {
      let distChanged = ""
      try {
        run("git", ["diff", "--quiet", commit, "HEAD", "--", "dist"], rootDir)
      } catch {
        distChanged = run("git", ["diff", "--name-only", commit, "HEAD", "--", "dist"], rootDir).trim()
      }
      assert.equal(
        distChanged,
        "",
        `Pinned commit ${commit.slice(0, 7)} has stale dist/ compared to HEAD:\n${distChanged}`,
      )
    }

    return {
      commit,
      live,
      entryCount: parsed.entryPoints.length,
      cardBytes: Buffer.byteLength(cardHtml),
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function parseCliArgs(argv) {
  let live = process.env.FRONT_DOOR_LIVE === "1"
  let strictDist = process.env.FRONT_DOOR_STRICT_DIST === "1"
  let commitOverride = null
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--live") live = true
    else if (argv[i] === "--strict-dist") strictDist = true
    else if (argv[i] === "--commit" && argv[i + 1]) commitOverride = argv[++i]
    else if (argv[i].startsWith("--commit=")) commitOverride = argv[i].slice("--commit=".length)
    else throw new Error(`Unknown argument: ${argv[i]}`)
  }
  return { live, strictDist, commitOverride }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { live, strictDist, commitOverride } = parseCliArgs(process.argv.slice(2))
  const res = runFrontDoorCheck({ live, strictDist, commitOverride })
  console.log(
    `front-door (${res.live ? "live" : "offline"}${strictDist ? ", strict-dist" : ""}): ${res.commit.slice(0, 7)} passed (${res.entryCount} entries, card.html ${res.cardBytes} bytes)`,
  )
}
