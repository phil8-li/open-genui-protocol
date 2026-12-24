// The invariants over many schedules: node tests/stress.mjs --rounds 5000 --seed 1
import { existsSync, writeFileSync } from "node:fs"
import { invariants, runSchedule } from "./invariants.mjs"

const option = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : Number(process.argv[at + 1]) }
const rounds = option("rounds", 5_000), seed = option("seed", 1), steps = option("steps", 40)
const markup = new URL("../dist/markup.mjs", import.meta.url)
const { render } = existsSync(markup) ? await import(markup) : {}
const totals = Object.fromEntries(Object.keys(invariants).map(name => [name, { checks: 0, problems: 0 }])), problems = []
let current = seed
const crash = error => { totals["no-crash"].problems++; problems.push({ name: "no-crash", seed: current, text: String(error?.stack ?? error).split("\n").slice(0, 2).join(" ") }) }
process.on("unhandledRejection", crash)
let effects = 0, refused = 0
const began = performance.now()
for (let i = 0; i < rounds; i++) {
  current = seed + i
  totals["no-crash"].checks++
  const result = await runSchedule(current, { steps, render }).catch(error => { crash(error) })
  if (!result) continue
  for (const [name, count] of Object.entries(result.counts)) totals[name].checks += count
  for (const problem of result.problems) { totals[problem.name].problems++; problems.push(problem) }
  effects += result.effects
  refused += result.refused
  if ((i + 1) % 1_000 === 0) console.log(`${i + 1} schedules, ${problems.length} problems`)
}
for (const [name, { checks, problems: bad }] of Object.entries(totals)) console.log(`${bad || !checks ? "FAILED" : "ok"}  ${name}: ${checks} checks, ${bad} problems. ${invariants[name]}.`)
console.log(`${rounds} schedules from seed ${seed} with ${steps} steps, ${effects} requests ran, ${refused} old offers refused, ${((performance.now() - began) / 1000).toFixed(1)} s${render ? "" : ". The markup was not compared: run the build first"}`)
for (const { name, seed: at, text } of problems.slice(0, 12)) console.log(`  ${name}, seed ${at}: ${text}`)
const out = process.argv.indexOf("--out")
if (out > 0) writeFileSync(process.argv[out + 1], JSON.stringify({ rounds, seed, steps, effects, refused, totals }))
process.exitCode = Object.values(totals).some(({ checks, problems: bad }) => bad || !checks) ? 1 : 0
