// Builds the page into dist/: one script, one stylesheet, a sprite with the icons that the source names, and two pictures.
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { findIllustrations } from "@phil8-li/open-illustration/catalog"

const at = path => fileURLToPath(new URL(path, import.meta.url))
rmSync(at("dist"), { recursive: true, force: true })
mkdirSync(at("dist/variants/webp"), { recursive: true })

// Pictures by meaning. No drawing means failure, so the error state asks for one about going on.
const [empty] = findIllustrations({ context: "empty", intent: "start", targetWidth: 224, text: "open a new project" })
const [problem] = [...findIllustrations({ context: "error" }), ...findIllustrations({ context: "recovery", intent: "resume", targetWidth: 160 })]
const pictures = fileURLToPath(new URL("styles/command-space-ink/variants/webp/", import.meta.resolve("@phil8-li/open-illustration/package.json")))
for (const { name } of [empty, problem]) {
  for (const file of readdirSync(pictures)) if (new RegExp(`^${name}-\\d+w\\.webp$`).test(file)) copyFileSync(pictures + file, at(`dist/variants/webp/${file}`))
}

const icons = fileURLToPath(new URL("bin/open-icons.mjs", import.meta.resolve("@phil8-li/open-icon-library/package.json")))
execFileSync(process.execPath, [icons, "sprite", "--scan", at("src"), "--out", at("dist/icons.svg")], { stdio: "inherit" })

const shared = { bundle: true, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', EMPTY_SCENE: JSON.stringify(empty.name), PROBLEM_SCENE: JSON.stringify(problem.name) }, logLevel: "warning" }
await build({ ...shared, entryPoints: [at("src/page.tsx"), at("src/page.css")], outdir: at("dist"), splitting: true, minify: true, target: "es2022" })
// The same components for the tests: they draw a session as text without a browser.
await build({ ...shared, entryPoints: [at("tests/markup.tsx")], outfile: at("dist/markup.mjs"), platform: "node", packages: "external" })
copyFileSync(at("src/index.html"), at("dist/index.html"))
