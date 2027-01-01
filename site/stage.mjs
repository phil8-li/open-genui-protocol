// One explicit manifest for the offline checks, preview server and Pages artifact.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const root = dirname(import.meta.dirname)
const landing = [
  'index.html', 'styles.css', 'app.js', 'family-motion.js', 'track.js', 'favicon.ico', 'favicon.svg',
  'fonts/InstrumentSans-wdth-wght-latin.woff2', 'fonts/FragmentMono-latin.woff2',
  'fonts/OFL-InstrumentSans.txt', 'fonts/OFL-FragmentMono.txt', 'og.jpg',
  'index.md', 'setup.md', 'llms.txt', 'llms-full.txt', 'compare/index.md', 'compare/index.html',
  'robots.txt', 'sitemap.xml',
]
const library = [
  'dist/events.js', 'dist/index.js', 'dist/tree.js', 'replay.html', 'fixtures/checkout-replay.mjs', 'LICENSE',
  'dist/surface.js', 'dist/protocol.js', 'dist/json-size.js', 'dist/window-recovery.js', 'dist/live-tree.js', 'dist/components.js', 'dist/actions.js', 'dist/catalog.js',
  'dist/dom.js', 'dist/dom-core.js', 'dist/dom-engine.js', 'dist/dom-primitives.js', 'dist/sandbox-css.js', 'dist/theme.js', 'dist/compile.js', 'dist/plain-table.js', 'dist/table-text.js', 'dist/expr.js', 'dist/native-adapter.js',
  'dist/inspect.js', 'inspector.html', 'fixtures/interfaces.mjs',
]

export function publication({ preview = false } = {}) {
  const files = new Map()
  for (const name of [...landing, ...library]) {
    const source = join(root, landing.includes(name) ? 'site' : '', name)
    if (preview && name === 'og.jpg' && !existsSync(source)) continue
    if (realpathSync(source) !== source) throw new Error(`Refusing symlink: ${name}`)
    files.set(name, readFileSync(source))
  }
  files.set('.nojekyll', Buffer.alloc(0))
  return files
}

function stage(destination, files) {
  mkdirSync(destination, { recursive: true })
  // Only refresh a previous artifact; never recursively delete a caller-supplied path.
  if (!lstatSync(destination).isDirectory() ||
      (readdirSync(destination).length && !existsSync(join(destination, '.nojekyll')))) {
    throw new Error('Choose an empty directory or a previous Pages stage')
  }
  const allowed = new Set([...landing, ...library, '.nojekyll'])
  const retired = new Set([
    'entity.json', 'headphones.svg', 'compare/compare.css', 'studio.js', 'intelligent-ui.js', 'examples.js', 'shader.js', 'family-shader.js',
    'fonts/InstrumentSans-latin.woff2', 'fonts/InterVariable-latin.woff2', 'fonts/LICENSE-OFL.txt', 'fonts/LICENSE-Inter.txt',
  ])
  const directories = new Set([...allowed].map(dirname))
  const previous = []
  function inspect(prefix) {
    for (const entry of readdirSync(join(destination, prefix), { withFileTypes: true })) {
      const name = prefix + entry.name
      if (entry.isDirectory() && directories.has(name)) inspect(`${name}/`)
      else if (entry.isFile() && (allowed.has(name) || retired.has(name))) previous.push(join(destination, name))
      else throw new Error(`Unexpected staging entry: ${name}`)
    }
  }
  inspect('')
  for (const file of previous) unlinkSync(file)
  for (const [name, contents] of files) {
    const target = join(destination, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents, { flag: 'wx' })
  }
  console.log(`Staged ${files.size} files in ${destination}`)
}

if (realpathSync(process.argv[1] || '.') === import.meta.filename) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { preview: { type: 'boolean' } } })
  if (positionals.length !== 1) throw new Error('Usage: node site/stage.mjs <directory> [--preview]')
  stage(resolve(positionals[0]), publication(values))
}
