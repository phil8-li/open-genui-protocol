// Regenerate the published guides and the marked block in the hand-authored home page.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

const path = name => join(import.meta.dirname, name)
const read = name => readFileSync(path(name), 'utf8')
const pkg = JSON.parse(read('../package.json'))
// The Pages job verifies the exact count, including tests generated in loops.
const declared = ['../test.mjs', ...readdirSync(path('../tests')).filter(file => file.endsWith('.test.mjs')).map(file => `../tests/${file}`)]
  .reduce((sum, file) => sum + (read(file).match(/^test\(/gm)?.length ?? 0), 0)
const e = JSON.parse(read('entity.json'))
export const tests = e.nodeTests
if (!Number.isInteger(tests) || tests < declared) throw new Error('Refresh nodeTests from npm test')
if (e.version !== pkg.version) throw new Error(`Version mismatch: entity.json (${e.version}) !== package.json (${pkg.version})`)
const { name, version, pinnedCommit, repository: repo, url, comparison: c, faq, author } = e
const docs = `${repo}/blob/main`
const spdxLicense = 'https://opensource.org/licenses/MIT'
const image = url + e.image
const tarballCmd = `npm install https://codeload.github.com/${author.handle}/${repo.split('/').at(-1)}/tar.gz/${pinnedCommit}`
const setup = [`git clone ${repo}.git`, `cd ${repo.split('/').at(-1)}`, ...e.commands].join('\n')
const commands = `\`\`\`sh\n${setup}\n\`\`\``
const tarballBlock = `\`\`\`sh\n${tarballCmd}\n\`\`\``
const links = `[Project](${url}) · [Setup](${url}setup.md) · [Comparison](${url}compare/) · [GitHub](${repo})`
const h = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const bots = ['*', 'Googlebot', 'Google-Extended', 'OAI-SearchBot', 'GPTBot', 'ChatGPT-User',
  'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User',
  'Applebot', 'Applebot-Extended', 'bingbot']

function jsonld(compare = false) {
  const id = fragment => ({ '@id': `${url}#${fragment}` })
  const page = compare ? `${url}compare/` : url
  const dateModified = e.modified[compare ? 'compare/' : '']
  const breadcrumbId = { '@id': `${page}#breadcrumb` }
  const faqId = { '@id': `${page}#faq` }
  const graph = [
    {
      '@type': 'Person', ...id('author'), name: author.name,
      alternateName: author.alternateName, url: author.url, sameAs: author.sameAs,
    },
    { '@type': 'WebSite', ...id('website'), name, url, inLanguage: 'en', publisher: id('author') },
    {
      '@type': 'SoftwareSourceCode', ...id('source'), name, url, codeRepository: repo,
      description: e.description, author: id('author'), programmingLanguage: 'TypeScript',
      license: spdxLicense, version: pkg.version, identifier: pkg.name, image,
    },
    {
      '@type': 'SoftwareApplication', ...id('app'), name, url,
      description: e.description, author: id('author'),
      applicationCategory: 'DeveloperApplication', operatingSystem: 'Browser (ES2022 DOM), Node.js 22+',
      softwareVersion: pkg.version, license: spdxLicense, isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, downloadUrl: repo, image,
    },
    {
      '@type': 'WebPage', '@id': `${page}#page`, url: page,
      name: compare ? c.title : e.title, description: compare ? c.description : e.description,
      dateModified, inLanguage: 'en', isPartOf: id('website'), about: [id('source'), id('app')],
      author: id('author'), image,
      mainEntity: compare ? faqId : id('source'),
      ...(compare ? { breadcrumb: breadcrumbId } : {}),
    },
  ]
  if (compare) {
    graph.push({
      '@type': 'BreadcrumbList', ...breadcrumbId,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name, item: url },
        { '@type': 'ListItem', position: 2, name: 'Compare', item: page },
      ],
    })
    graph.push({
      '@type': 'FAQPage', ...faqId, url: page,
      mainEntity: faq.map(([question, text]) => ({
        '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text },
      })),
    })
  }
  const data = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2)
  return `<script type="application/ld+json">\n${data.replaceAll('<', '\\u003c')}\n</script>`
}

function homepage() {
  const html = read('index.html').replace(/(<p class="facts-source">)\d+ Node tests,/, (_, prefix) => `${prefix}${tests} Node tests,`)
  const start = '<!-- AEO:JSONLD:START -->'
  const end = '<!-- AEO:JSONLD:END -->'
  const a = html.indexOf(start)
  const b = html.indexOf(end)
  if (a < 0 || a >= b || b >= html.indexOf('</head>') || html.lastIndexOf(start) !== a || html.lastIndexOf(end) !== b) {
    throw new Error('Expected one ordered AEO:JSONLD marker pair in the homepage head')
  }
  return `${html.slice(0, a + start.length)}\n  ${jsonld()}\n  ${html.slice(b)}`
}

const overview = `# ${name}

> ${name} v${version} by ${author.name} (${author.alternateName}, ${author.handle}) — MIT license, active 0.x release.

${e.description}

${links}

## Type while the form changes

[Try the checkout](${url}#demo). Edit a promo code, change the price, add a gift note or move the total. The demo uses protocol 2 and the DOM renderer. The field keeps its node, focus and selection during updates.

Select Bad update to send a new price and remove a missing node in one batch. The session rejects the entire batch with \`unknown_node\`. Check that the price, revision and draft did not change.

## Follow the checkout events

${e.workflow.map(([type, text]) => `- **\`${type}\`**: ${text}`).join('\n')}

For a second example, open the [standalone replay](${url}replay.html).

## What the package includes

For nested interfaces with tables, charts, user values and actions:

- \`${pkg.name}/surface\`: the headless session. It puts events in order, keeps what the user typed, gives each action an id and a result, and saves a checkpoint.
- \`${pkg.name}/compile\`: the streaming compiler from Markdown, declarative tags, and safe reactive state to protocol 2 events.
- \`${pkg.name}/dom\`, \`${pkg.name}/dom-core\`, \`${pkg.name}/theme\`, and \`${pkg.name}/react\`: draw a session with 25 built-in DOM components (or 13 core components via \`./dom-core\`, 47.7% smaller), an optional zero-specificity stylesheet, or your React components.
- \`${pkg.name}/inspect\`: record, redact, replay, and describe a stream. Try the [inspector](${url}inspector.html).

For flat surfaces, as in the standalone replay:

- \`${pkg.name}\`: apply one event with \`apply\`, restore a sequence with \`replay\`, and display the result with \`renderKeyed\` or \`renderText\`.
- \`${pkg.name}/events\`: validate JSON envelopes without a DOM.
- \`${pkg.name}/tree\`: index nodes of your own types and apply a batch of operations atomically. Bring your own renderer.

${e.limits} An update must advance the base revision by one. If any patch fails, the previous state remains intact.

## Compatibility and boundaries

- **Version & maturity:** \`v${version}\` (active 0.x release; 0.1.0 consumers continue to compile, and protocol 1 events still work in \`./surface\`).
- **What was tested (see docs/COMPATIBILITY.md):** Node.js 22, 24, and 26 (CI and local), TypeScript 5.9, React 19 (and React 18 on the server), Chrome 159/160, Firefox 162, and WebKitGTK 2.52.6 (with trusted browser IME events in Chrome and WebKitGTK, simulated IME events in Firefox, and ARIA/AXTree checks). Safari as an application, physical mobile touch keypads, OS system IMEs, screen readers, and native UIKit/Compose renderers are not yet verified or shipped.
- **Host boundary:** ${e.boundary}

## Get started

Install \`${pkg.name}@${version}\` from its pinned GitHub tarball (not published to the npm registry):

${tarballBlock}

Or clone and test from source with Git, npm and Node.js 22 or newer (CI uses Node.js 22, 24 and 26). The ${pkg.license}-licensed library has no runtime dependencies and ${Object.keys(pkg.exports).length} ES module entry points. The suite has ${tests} Node tests.

${commands}

Run \`node example.mjs\` for a forecast example, or \`node site/serve.mjs\` for the site. See the [setup guide](${url}setup.md) for the expected output and a checkout replay.

## Contribute

[Report a bug](${repo}/issues), read the [contributing guide](${docs}/CONTRIBUTING.md) or check the [test plan](${docs}/docs/TESTING.md). Use synthetic examples rather than real orders.

[${author.name} (${author.alternateName})](${author.url}) · [GitHub](https://github.com/${author.handle}) · [${pkg.license} license](${docs}/LICENSE) · [Guide index](${url}llms.txt)
`

const runbook = `# Set up ${name}

Run the checkout example from source (\`v${version}\`). It uses synthetic events and does not need a model, API key, account or live order.

## 1. Check prerequisites

Use Git, npm and Node.js 22 or newer (22, 24 and 26 in CI). Check \`git --version\`, \`node --version\` and \`npm --version\`. Start in a directory where Git can create a new checkout. If you already have a checkout, start at \`npm ci\` in its root. This command replaces the local dependency directory using the committed lockfile.

## 2. Install as a dependency or build from source

Install \`${pkg.name}@${version}\` from its pinned GitHub tarball (not published to the npm registry):

${tarballBlock}

Or clone, install dev tools, type-check, and run the test suite from source:

${commands}

Expect a clean type check and zero failing Node tests. The test command builds the TypeScript distribution first. Run \`node example.mjs\` to print the forecast card. Look for \`id: 'card'\`, revision 0 and status \`completed\`. Run \`node examples/headless.mjs\` for a nested form with an action. The last line is \`button: Book [done] Booked\`.

## 3. Replay the checkout

Run this from the repository root in a POSIX shell:

\`\`\`sh
node --input-type=module <<'EOF'
import { replay, renderText } from './dist/index.js'
import { checkoutEvents } from './fixtures/checkout-replay.mjs'
const { snapshots, final } = replay(checkoutEvents)
console.log(snapshots.length, final.status, final.revision, renderText(final))
EOF
\`\`\`

The output starts with \`4 completed 2\` and includes a total of $114.50. Completion does not increment the revision. For the browser version, run \`node site/serve.mjs\`, open the printed URL, press Start sample updates and type in the Promo code field of the Studio headphones checkout. Confirm the code and focus survive. To try the fixture shown above, open the [standalone replay](${url}replay.html). Stop the server with Ctrl+C.

## 4. Handle failures

- If installation fails, check the Node version and access to the npm registry. Keep the lockfile intact and report the first error. Do not skip type checks or tests.
- If a compiled module is missing, run \`npm run build\` from the repository root and retry the example.
- If an update is stale or invalid, preserve the last accepted state. Obtain the missing events in order or request a fresh snapshot from your host. Do not apply just part of the rejected batch.

${e.boundary}

[API and examples](${docs}/docs/API.md) · [Compatibility](${docs}/docs/COMPATIBILITY.md) · [Testing](${docs}/docs/TESTING.md) · [Comparison](${url}compare/index.md) · [Issues](${repo}/issues)
`

const index = `# ${name}

> ${e.description}

Version \`v${version}\` (active 0.x release) by [${author.name} (${author.alternateName})](${author.url}). ${pkg.license} license. TypeScript source, ${Object.keys(pkg.exports).length} ESM exports, zero runtime dependencies, React >=18 optional peer for \`./react\`. Node.js 22 or newer for development. ${e.limits}

## Guides

- [Setup and verification](${url}setup.md): Run the local fixtures first.
- [Overview](${url}index.md): Event lifecycle, entry points and host responsibilities.
- [Compare rendering approaches and read the FAQ](${url}compare/index.md): Keyed fields, redraws, components, text and nested trees.
- [Complete single-file documentation](${url}llms-full.txt): Combined overview, setup runbook, comparison matrix and FAQ.
- [Interactive checkout](${url}#demo): Change the price of Studio headphones while editing a promo code.
- [Standalone replay](${url}replay.html): Step through checkout revisions and keyed-draft behavior.
- [Protocol inspector](${url}inspector.html): Inspect protocol 2 interfaces or pasted recordings locally.

## Install

Pinned GitHub tarball (not on the npm registry):

${tarballBlock}

## Source

- [Repository](${repo}): What it does, the quick start and the entry points.
- [Author website (${author.name})](${author.url}): Profile and selected projects.
- [Protocol](${docs}/docs/PROTOCOL.md): Messages, components, order, user values and actions.
- [Compatibility](${docs}/docs/COMPATIBILITY.md): Verified runtimes, frameworks, and protocol versions.
- [API reference](${docs}/docs/API.md): Every public name, with examples that run.
- [Troubleshooting](${docs}/docs/TROUBLESHOOTING.md): Every error code and what to do.
- [Guide for coding agents](${docs}/AGENTS.md): Map of the files, invariants, commands and budgets.
- [Architecture](${docs}/docs/ARCHITECTURE.md): State, tree updates and integration boundaries.
- [Tests](${docs}/docs/TESTING.md): Acceptance scenario and package checks.
- [License](${docs}/LICENSE): ${pkg.license} terms.

## Run from source

${commands}

${e.boundary}
`

const tableRow = cells => `| ${cells.map(cell => cell.replaceAll('|', '\\|')).join(' | ')} |`
const comparison = `# ${c.headline}

${c.description}

${links}

## Choose a rendering approach

${[c.columns, c.columns.map(() => '---'), ...c.rows].map(tableRow).join('\n')}

## When to use ${name}

${c.fit}

## When to choose another approach

${c.alternative}

## Frequently asked questions

${faq.map(([q, a]) => `### ${q}\n\n${a}`).join('\n\n')}

[Checkout studio](${url}#demo) · [Renderer source](${docs}/src/index.ts) · [Test cases](${docs}/test.mjs)
`

// Share the project links and notices with the landing page, one directory up.
const utility = read('index.html').split('<div class="end">')[1].split('</footer>')[0]
  .replaceAll('href="./', 'href="../').replace('href="../index.md"', 'href="./index.md"')
  .replace('<a href="../compare/">Compare</a>', '<a href="../">Overview</a>')
const compareHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${h(c.title)}</title>
  <meta name="description" content="${h(c.description)}">
  <meta name="robots" content="index,follow,max-image-preview:large">
  <link rel="canonical" href="${url}compare/">
  <link rel="alternate" type="text/markdown" href="./index.md" title="Comparison in Markdown">
  <link rel="alternate" type="text/plain" href="../llms.txt" title="Agent index">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${name}">
  <meta property="og:url" content="${url}compare/">
  <meta property="og:title" content="${h(c.title)}">
  <meta property="og:description" content="${h(c.description)}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${h(e.imageAlt)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${h(c.title)}">
  <meta name="twitter:description" content="${h(c.description)}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${h(e.imageAlt)}">
  <link rel="icon" href="../favicon.ico" sizes="any">
  <link rel="icon" href="../favicon.svg" type="image/svg+xml">
  <link rel="preload" href="../fonts/InstrumentSans-wdth-wght-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="../fonts/FragmentMono-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="../styles.css">
  ${jsonld(true)}
</head>
<body id="top">
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="nav" data-nav data-on="white">
    <div class="nav-id"><a class="nav-name" href="../">${name}</a></div>
    <nav class="nav-links" aria-label="Project navigation">
      <a data-wide href="../#demo">Demo</a>
      <a href="../setup.md">Setup guide</a>
      <a href="${repo}">GitHub</a>
    </nav>
  </header>
  <main id="main" tabindex="-1">
    <article class="wrap doc">
      <h1 class="section-title">${h(c.headline)}</h1>
      <p class="section-lead">${h(c.description)}</p>
      <div class="links"><a class="link" href="../#demo">Try the checkout</a></div>
      <h2 id="approaches">Choose a rendering approach</h2>
      <div class="table" role="region" aria-labelledby="approaches" tabindex="0">
        <table aria-labelledby="approaches">
          <thead><tr>${c.columns.map(label => `<th scope="col">${h(label)}</th>`).join('')}</tr></thead>
          <tbody>
${c.rows.map(([label, ...cells]) => `            <tr><th scope="row">${h(label)}</th>${cells.map(text => `<td>${h(text)}</td>`).join('')}</tr>`).join('\n')}
          </tbody>
        </table>
      </div>
      <h2>When to use ${name}</h2>
      <p>${h(c.fit)}</p>
      <h2>When to choose another approach</h2>
      <p>${h(c.alternative)}</p>
      <h2 id="questions">Frequently asked questions</h2>
      <dl class="answers">
${faq.map(([q, a]) => `        <div><dt>${h(q)}</dt><dd>${h(a)}</dd></div>`).join('\n')}
      </dl>
      <nav class="links" aria-label="Source and tests">
        <a class="link" href="../#demo">Checkout studio</a>
        <a class="link" href="${docs}/src/index.ts">Renderer source</a>
        <a class="link" href="${docs}/test.mjs">Test cases</a>
      </nav>
    </article>
  </main>
  <footer class="footer" data-scheme="black" data-compact>
    <div class="end">${utility}</footer>
  <script type="module">
    import { initFamily } from '../family-motion.js'
    initFamily()
    const track = () => import('../track.js').then(m => m.initTracking()).catch(() => {})
    if (document.readyState === 'complete') track()
    else addEventListener('load', track, { once: true })
  </script>
</body>
</html>
`

const llmsFull = `# ${name} — Complete Documentation

> Canonical single-file documentation combining Overview (\`index.md\`), Setup Runbook (\`setup.md\`), and Comparison & FAQ (\`compare/index.md\`).

- Site: ${url}
- Repository: ${repo}
- Package: \`${pkg.name}\` (v${pkg.version}, ${pkg.license})
- Author: ${author.name} (${author.alternateName}) — ${author.url}
- Index: ${url}llms.txt

---

${overview.trim()}

---

${runbook.trim()}

---

${comparison.trim()}
`

const robots = bots.map(bot => `User-agent: ${bot}\nAllow: /\n`).join('\n') + `\nSitemap: ${url}sitemap.xml\n`
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${Object.entries(e.modified).map(([file, date]) => `  <url><loc>${h(url + file)}</loc><lastmod>${date}</lastmod></url>`).join('\n')}
</urlset>
`

export function outputs() {
  return new Map([
    ['index.html', homepage()], ['index.md', overview], ['setup.md', runbook], ['llms.txt', index],
    ['llms-full.txt', llmsFull], ['compare/index.md', comparison], ['compare/index.html', compareHtml],
    ['robots.txt', robots], ['sitemap.xml', sitemap],
  ])
}

if (realpathSync(process.argv[1] || '.') === import.meta.filename) {
  const { values } = parseArgs({ options: { check: { type: 'boolean' } } })
  const files = outputs()
  for (const [file, text] of files) {
    if (existsSync(path(file)) && read(file) === text) continue
    if (values.check) {
      console.error(`Stale or missing: ${file}. Run node site/aeo-gen.mjs`)
      process.exitCode = 1
    } else {
      mkdirSync(dirname(path(file)), { recursive: true })
      writeFileSync(path(file), text)
      console.log(`Updated ${file}`)
    }
  }
  if (!process.exitCode) console.log(`${files.size} generated files up to date`)
}
