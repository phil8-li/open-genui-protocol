// Builds the browser page into dist/, resolving @phil8-li/open-genui-protocol/* to this checkout's dist/.
import { copyFileSync, mkdirSync, rmSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const at = (path) => fileURLToPath(new URL(path, import.meta.url))
const repoDist = fileURLToPath(new URL("../../dist/", import.meta.url))
const exampleReact = at("node_modules/react")
const exampleReactDom = at("node_modules/react-dom")

const resolveLocalGenui = {
  name: "local-open-genui-protocol",
  setup(b) {
    b.onResolve({ filter: /^@phil8-li\/open-genui-protocol(?:\/(.*))?$/ }, (args) => {
      const sub = args.path.slice("@phil8-li/open-genui-protocol".length)
      const entry = sub === "" ? "index.js" : `${sub.slice(1)}.js`
      return { path: `${repoDist}${entry}` }
    })
    // Ensure dist/react.js resolves the example's single React instance instead of root devDependencies.
    b.onResolve({ filter: /^react(?:\/.*)?$/ }, (args) => {
      const subpath = args.path === "react" ? "/index.js" : `${args.path.slice("react".length)}.js`
      return { path: `${exampleReact}${subpath}` }
    })
    b.onResolve({ filter: /^react-dom(?:\/.*)?$/ }, (args) => {
      const subpath = args.path === "react-dom" ? "/index.js" : `${args.path.slice("react-dom".length)}.js`
      return { path: `${exampleReactDom}${subpath}` }
    })
  },
}

rmSync(at("dist"), { recursive: true, force: true })
mkdirSync(at("dist"), { recursive: true })

await build({
  entryPoints: [at("src/page.tsx"), at("src/page.css")],
  outdir: at("dist"),
  bundle: true,
  format: "esm",
  jsx: "automatic",
  minify: true,
  target: "es2022",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [resolveLocalGenui],
  logLevel: "warning",
})

copyFileSync(at("src/index.html"), at("dist/index.html"))
