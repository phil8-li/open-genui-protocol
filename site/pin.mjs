// Points every install command to a release commit: node site/pin.mjs <commit>. Then run node site/aeo-gen.mjs and commit.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).trim()
const read = file => readFileSync(join(root, file), 'utf8')
const commit = git('rev-parse', '--verify', `${process.argv[2] ?? 'HEAD'}^{commit}`)
const { version } = JSON.parse(read('package.json'))
const pinned = JSON.parse(git('show', `${commit}:package.json`)).version
if (pinned !== version) throw new Error(`${commit} has version ${pinned}, and this checkout has ${version}. Pin a commit of ${version}.`)
const { pinnedCommit: old } = JSON.parse(read('site/entity.json'))
for (const file of ['README.md', 'site/entity.json', 'site/index.html']) {
  const text = read(file)
  if (!text.includes(old)) throw new Error(`${file} does not have the present pin ${old}`)
  writeFileSync(join(root, file), text.replaceAll(old, commit))
}
console.log(`Pinned ${version} at ${commit}. Run node site/aeo-gen.mjs`)
