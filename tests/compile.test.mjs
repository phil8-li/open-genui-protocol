// The compiler: text in pieces becomes the same nodes, controls work before the text ends, and nothing that the user did is taken back.
import assert from "node:assert/strict"
import test from "node:test"
import { COMPILE_LIMITS, compileDocument, compilePlainTable, compileStream, createStreamCompiler } from "../dist/compile.js"
import { createSurfaceSession } from "../dist/surface.js"
import { compileAll, connect, document, find, nodesOf, result, sameForAnySplit, split } from "./compile-fixtures.mjs"
import { fakeClock, list, random } from "./surface-fixtures.mjs"

const texts = (view) => nodesOf(view).map(({ type, props }) => [type, props.text ?? props.label ?? props.title])
const one = (source) => { const { view } = compileAll([source]); return nodesOf(view)[0] }
const codes = (source, options) => compileAll([source], options).compiler.diagnostics().map(({ code }) => code)
const tick = () => new Promise((done) => setTimeout(done))

test("the whole language: the same nodes, state and diagnostics for every split, also inside an emoji", () => {
  const { nodes, state, diagnostics } = sameForAnySplit(document)
  assert.equal(nodes.length, 37)
  assert.deepEqual(state, { people: 4, price: 12.5, open: false, view: "all", winner: "a", label: "Bake sale" })
  assert.deepEqual(diagnostics.map(({ code }) => code), ["dropped_element"])
  assert.equal(nodes.filter(({ degraded }) => degraded).map(({ degraded }) => degraded.type).join(), "widget,gizmo")
  // Cut at each single place, so that every token is cut in two once.
  const whole = result(compileAll([document]))
  for (let at = 1; at < document.length; at++) assert.deepEqual(result(compileAll([document.slice(0, at), document.slice(at)])), whole, `cut at ${at}`)
})

test("every prefix of a document is a whole tree that a reader can show", () => {
  const { compiler, view: none, session } = connect()
  assert.equal(none, undefined)
  let size = 0
  for (const char of document) {
    assert.equal(compiler.write(char).ok, true)
    const view = session.surface("answer"), nodes = nodesOf(view)
    assert.ok(nodes.length >= size, "a node went away")
    size = nodes.length
    // A tag, a table line and an expression wait until they are complete. Nobody ever sees a part of one.
    for (const { type, props, degraded } of nodes) {
      assert.ok(!degraded || !["text", "metric", "slider", "button", "table", "row", "markdown", "heading"].includes(degraded.type), `${type} ${degraded?.reason}`)
      if (type === "markdown" && !props.text.includes("```")) assert.equal(/<(card|slider|row|metric|button)|\$\{(money|total)/.test(props.text), false, props.text)
    }
  }
})

test("an open element is on the screen before it ends, and its text grows", () => {
  const { compiler, session } = connect(), seen = () => texts(session.surface("answer"))
  compiler.write("# Pl")
  assert.deepEqual(seen(), [["heading", "Pl"]])
  compiler.write("an\n<card title=\"Trip\"><ro")
  assert.deepEqual(seen(), [["heading", "Plan"], ["card", "Trip"]])
  compiler.write("w><metric label=\"Cost\" value={4} /><button action=\"go\">Bo")
  assert.deepEqual(seen(), [["heading", "Plan"], ["card", "Trip"], ["group", undefined], ["metric", "Cost"], ["button", "Bo"]])
  compiler.write("ok</butt")
  assert.deepEqual(seen().at(-1), ["button", "Book"])
  assert.equal(session.surface("answer").info().status, "streaming")
  compiler.end()
  assert.deepEqual([seen().at(-1), session.surface("answer").info().status], [["button", "Book"], "completed"])
})

test("one chunk is one event, text goes as append, and ids count in the order of opening", () => {
  const compiler = createStreamCompiler({ surfaceId: "a1", epoch: "run-1" }), events = []
  for (const chunk of ["<state n={1} />Hello", " wor", "ld", "\n\n<card id=\"mine\">", "<text>x</text>", "</card>"]) events.push(compiler.write(chunk).events)
  assert.deepEqual(events.map((step) => step.length), [2, 1, 1, 1, 1, 0])
  assert.deepEqual(events[0], [
    { v: 2, type: "surface.started", data: { surfaceId: "a1", epoch: "run-1", revision: 0, root: { children: [], state: { n: 1 } } } },
    { v: 2, type: "surface.updated", data: { surfaceId: "a1", epoch: "run-1", baseRevision: 0, nextRevision: 1, patch: [{ op: "insert", parentId: "a1", node: { id: "c-1", type: "markdown", text: "Hello" } }] } }])
  assert.deepEqual(events[1][0].data.patch, [{ op: "append", nodeId: "c-1", text: " wor" }])
  assert.deepEqual(events[3][0].data.patch, [{ op: "insert", parentId: "a1", node: { id: "mine", type: "card", children: [] } }])
  assert.deepEqual(events[4][0].data.patch, [{ op: "insert", parentId: "mine", node: { id: "c-2", type: "text", text: "x" } }])
  assert.deepEqual(compiler.end().events, [{ v: 2, type: "surface.completed", data: { surfaceId: "a1", epoch: "run-1", revision: 5 } }])
  assert.deepEqual([compiler.write("more"), compiler.end().ok].map((step) => step.ok ?? step), [false, false])
})

test("more than 256 operations go out as several events, and a nested tree travels in one", () => {
  const { events } = createStreamCompiler().write(list(600, (i) => `<text>${i}</text>`).join(""))
  assert.deepEqual(events.map(({ data }) => data.patch?.length), [undefined, 256, 256, 88])
  assert.equal(createStreamCompiler().write(`<card>${"<text>x</text>".repeat(600)}</card>`).events[1].data.patch.length, 1)
  const { session, compiler } = connect({}, { limits: { maxOps: 10 } })
  compiler.write("<text>x</text>".repeat(35))
  assert.deepEqual([session.surface("answer").size, session.surface("answer").info().revision], [35, 4])
})

test("a control works while the rest still streams, and later chunks never take a value back", () => {
  const { compiler, session, changes } = connect()
  compiler.write(`<state people={4} price={12.5} total={people * price} />\n<slider bind="people" min={1} max={12} />\n<metric label="Total" value={total} />\n<field label="Name" />\nCosts **\${money(total)}** for \${people}`)
  const view = session.surface("answer"), slider = find(view, "slider"), field = find(view, "field")
  assert.deepEqual([slider.props.label, slider.input.value, view.info().status], ["People", "4", "streaming"])
  changes.length = 0
  assert.equal(view.setInput(slider.id, "8"), true)
  // The value of the control first, then what is calculated from it, both before setInput returns.
  assert.deepEqual([find(view, "metric").props.value, find(view, "markdown").props.text, changes.map(({ cause }) => cause)], [100, "Costs **$100.00** for 8", ["input", "input"]])
  view.setInput(field.id, "Ada")
  const nodes = new Map(nodesOf(view).map((node) => [node.id, view.getNode(node.id)]))
  for (const chunk of split(` people.\n\n<card title="More"><stepper bind="people" /><text>{people} again</text></card>\n<state late={people + 1} people={2} /><badge>\${late}</badge>`, 3)) {
    compiler.write(chunk)
    assert.deepEqual([view.getNode(slider.id).input.value, view.getNode(field.id).input.value], ["8", "Ada"])
  }
  compiler.end()
  for (const [id, node] of nodes) if (node.type !== "markdown") assert.equal(view.getNode(id), node, `${node.type} is another object`)
  assert.deepEqual([find(view, "stepper").input.value, find(view, "text").props.text, find(view, "badge").props.text, find(view, "markdown").props.text], ["8", "8 again", "9", "Costs **$100.00** for 8 people."])
  assert.deepEqual(compiler.diagnostics().map(({ code }) => code), ["duplicate_state"])
  // The expressions stay alive after the end.
  view.setInput(slider.id, "2")
  assert.deepEqual([find(view, "metric").props.value, find(view, "badge").props.text], [25, "3"])
})

test("buttons change local values with $set, $inc, $dec, $toggle and $select, and host actions stay with the host", () => {
  const { compiler, session, calls } = connect(), press = (nth) => session.surface("answer").act(find(session.surface("answer"), "button", nth).id)
  compiler.write(`<state n={1} open={false} view="a" /><button onPress={$inc("n", 2, { max: 4 })}>+</button><button onPress={$dec("n")}>-</button><button onPress={[$set("n", 9), $toggle("open"), $select("view", "b")]}>All</button><button onClick={$inc(n)}>Habit</button><button action="pay" args={{ n: n, double: n * 2 }}>Pay</button><notice visible={open}>Shown</notice>`)
  const state = () => session.getState("answer"), view = session.surface("answer")
  assert.equal(find(view, "notice").props.hidden, true)
  press(0); press(0)
  assert.equal(state().n, 4)
  press(1)
  assert.equal(state().n, 3)
  press(2)
  assert.deepEqual([state(), find(view, "notice").props.hidden], [{ n: 9, open: true, view: "b" }, false])
  press(3)
  assert.equal(state().n, 10)
  assert.deepEqual([press(4).code, calls.length], ["waiting", 0])
  compiler.end()
  assert.equal(press(4).ok, true)
  assert.deepEqual(calls.map(({ name, args }) => [name, args]), [["pay", { n: 10, double: 20 }]])
})

test("state: literals can change, expressions are derived, the first one wins, and order does not matter", () => {
  const { compiler, session } = connect()
  compiler.write(`<text>{later}</text><metric label="A" value={later} /><state sum={a + b} a={1} /><state b={2} a={9} sum={0} later="yes" />`)
  const view = session.surface("answer")
  assert.deepEqual([session.getState("answer"), find(view, "metric").props.value], [{ a: 1, b: 2, later: "yes" }, "yes"])
  // Between tags a name that nobody declared yet is only text.
  assert.equal(find(view, "text").props.text, "{later}")
  compiler.write("<metric label=\"S\" value={sum} />")
  assert.equal(find(view, "metric", 1).props.value, 3)
  assert.deepEqual(compiler.diagnostics().map(({ code }) => code), ["duplicate_state", "duplicate_state"])
  const block = compileAll([":::state\na: 1\nb: a + 1\nc: two words\nd = \"x\",\ne: ${a} items\nf: word\nbad\n:::\nAfter ${b} ${e} ${f}"])
  assert.deepEqual([block.session.getState("answer"), find(block.view, "markdown").props.text, block.compiler.diagnostics().map(({ code }) => code)], [{ a: 1, c: "two words", d: "x", f: "word" }, "After 2 1 items word", ["bad_attribute"]])
})

test("cycles, derived names and unknown names are reported, and everything else works", () => {
  assert.deepEqual(codes("<state a={b} b={a} c={c + 1} /><metric label=\"x\" value={a} />"), ["state_cycle", "state_cycle", "unknown_state"])
  assert.deepEqual(codes("<state a={1} b={a} /><slider label=\"x\" bind=\"b\" /><button onPress={$inc(\"b\")}>x</button>"), ["read_only_state", "read_only_state"])
  const long = Array.from({ length: 60 }, (_, i) => `s${i + 1}={s${i} + 1}`).join(" "), { view } = compileAll([`<state ${long} s0={0} /><metric label="x" value={s60} />`])
  assert.equal(find(view, "metric").props.value, 60)
})

test("prose: blocks, marks, breaks, lists, fences and what only looks like a tag", () => {
  const { view } = compileAll(["para one\nline two\n\npara two  \nafter a break\n## Head ##\n- a\n  - b\n\n- c\nstill c\n\nnot c\n```py\nx = \"<card>\" # ${x}\n\n  y\n```\nend a<b, 3 < 4, <3, <https://a.example>, List<string>, `<card>` and \\<card>\n---\n<br/>x"])
  assert.deepEqual(texts(view), [["markdown", "para one\nline two"], ["markdown", "para two  \nafter a break"], ["heading", "Head ##"], ["markdown", "- a\n  - b\n\n- c\nstill c"], ["markdown", "not c"], ["markdown", "```py\nx = \"<card>\" # ${x}\n\n  y\n```"], ["markdown", "end a<b, 3 < 4, <3, <https://a.example>, List<string>, `<card>` and <card>\n---  \nx"]])
})

test("inline marks of HTML become Markdown, and disappear in a plain text", () => {
  assert.equal(one("a <b>b</b> <i>c</i> <em>d</em> <strong>e</strong> <code>f</code><br>g <span class=\"x\">h</span>").props.text, "a **b** *c* *d* **e** `f`  \ng h")
  assert.equal(one("<text>a <b>b</b> &lt;c&gt; &amp;amp; <br/> d</text>").props.text, "a b <c> &amp; d")
  assert.equal(one("<b>Bold</b> starts").props.text, "**Bold** starts")
})

test("a table grows by one row for each line, with alignment, expressions and escaped pipes", () => {
  const { compiler, session, changes } = connect(), view = () => session.surface("answer")
  compiler.write("<state t={52} />\n### Weather\n| City | Temp |\n| -")
  assert.deepEqual(texts(view()), [["heading", "Weather"]])
  compiler.write("-- | --: |\n")
  assert.deepEqual([find(view(), "table").props.label, find(view(), "table").props.columns], ["Weather", [{ key: "c1", label: "City" }, { key: "c2", label: "Temp", align: "end" }]])
  changes.length = 0
  compiler.write("| Seattle \\| WA | ${t}° |\n| Port")
  // The calculated cell first, so nobody sees the row without it.
  assert.deepEqual([changes.map(({ cause }) => cause), find(view(), "row").props.cells], [["input", "event"], { c1: "Seattle | WA", c2: "52°" }])
  compiler.write("land | **60** |\n\nDone.")
  assert.deepEqual([find(view(), "row", 1).props.cells, texts(view()).at(-1)], [{ c1: "Portland", c2: "60" }, ["markdown", "Done."]])
  // A last line without its end is a row, and lines with pipes but without a rule are prose.
  assert.equal(nodesOf(compileAll(["| a |\n| - |\n| x"]).view).length, 2)
  assert.deepEqual(texts(compileAll(["| a |\n| b |"]).view), [["markdown", "| a |\n| b |"]])
  assert.deepEqual(texts(compileAll(["| a |"]).view), [["markdown", "| a |"]])
})

test("rows, columns, options and series take the short forms that models write", () => {
  const { view } = compileAll([`<state n={2} /><table label="T" rows={[{ item: "Flour", unitPrice: n * 1.5 }, { item: 'Salt', unitPrice: 1, }]} /><table label="U" columns={["City", "Temp"]} rows={[["Oslo", n]]} /><field label="Pick" options={["a", 2]} /><chart label="C" values={[1, 2]} /><table label="V" columns={[{ key: "a", label: "A" }]}><row cells={{ a: 1 }} /></table>`])
  assert.deepEqual(find(view, "table").props.columns, [{ key: "item", label: "Item" }, { key: "unitPrice", label: "Unit price" }])
  assert.deepEqual([0, 1, 2, 3].map((i) => find(view, "row", i).props.cells), [{ item: "Flour", unitPrice: 3 }, { item: "Salt", unitPrice: 1 }, { City: "Oslo", Temp: 2 }, { a: 1 }])
  assert.deepEqual([find(view, "field").props.options, find(view, "chart").props.series], [[{ value: "a", label: "a" }, { value: "2", label: "2" }], [{ name: "C", values: [1, 2] }]])
})

test("every component works with nothing but its tag, and none of them is degraded", () => {
  const tags = ["stack", "box", "row", "grid", "group", "card", "metric", "badge", "tabs", "tab", "slider", "stepper", "progress", "table", "field", "checkbox", "disclosure", "timeline items={[]}", "chart series={[]}", "diff before=\"a\" after=\"b\"", "diagram kind=\"bar\"", "sandbox html=\"x\"", "button", "notice", "heading", "text", "markdown"]
  for (const tag of tags) for (const source of [`<${tag} />`, `<${tag}></${tag.split(" ")[0]}>`, `<${tag}>`]) {
    const { view, compiler } = compileAll([source]), [node] = nodesOf(view)
    assert.deepEqual([node.degraded, compiler.diagnostics()], [undefined, []], source)
  }
  assert.deepEqual([one("<slider bind=\"tipPercent\" />").props.label, one("# Costs\n<metric value={5} />") && find(compileAll(["# Costs\n<metric value={5} />"]).view, "metric").props.label], ["Tip percent", "Costs"])
})

test("attributes: quotes, numbers, flags, data, templates and habits", () => {
  const props = one(`<state n={2} /><field label='It"s' min="1" max=9 required disabled="false" type="number" placeholder="\${n} \${n > 1 ? 'items' : 'item'}" extra={{ a: [1, { b: null }], c: n, 'd e': true, }}\n  value={-1.5} />`).props
  assert.deepEqual(props, { label: 'It"s', min: 1, max: 9, required: true, disabled: false, kind: "number", placeholder: "2 items", extra: { a: [1, { b: null }], c: 2, "d e": true }, value: -1.5 })
  assert.equal(one("<card title=\"a &amp; b > c\" />").props.title, "a & b > c")
  assert.equal(one("<metric label=\"d\" value={1} delta={2} />").props.delta, "2")
  assert.deepEqual(codes(`<card onClick="x()" onerror={y} style="a" className="b" __proto__="c" constructor={1} title={1 +} id="bad id" =5 />`), ["bad_attribute", "unknown_attribute", "unknown_attribute", "unknown_attribute", "unknown_attribute", "forbidden_name", "forbidden_name", "syntax", "bad_attribute"])
})

test("ids: an author's id is used once, and a counted one never meets it", () => {
  const { view, compiler } = compileAll(["<text id=\"c-2\">a</text><text>b</text><text>c</text><text id=\"c-2\">d</text><text id=\"answer\">e</text>"])
  assert.deepEqual([view.getChildIds("answer"), compiler.diagnostics().map(({ code }) => code)], [["c-2", "c-1", "c-3", "c-4", "c-5"], ["duplicate_id", "duplicate_id"]])
})

test("unclosed, crossed and extra tags recover, and say where", () => {
  const { view, compiler } = compileAll(["<card title=\"A\">\n<text>one\n<metric label=\"m\" value={1}>\n<card title=\"B\"></nothing>two</card>\n</card>\nthree <card title=\"C\" <badge>x</badge>"])
  assert.deepEqual(nodesOf(view).map(({ parent, type, props }) => [parent, type, props.text ?? props.title ?? props.label]), [["answer", "card", "A"], ["c-1", "text", "one"], ["c-1", "metric", "m"], ["c-1", "card", "B"], ["c-4", "markdown", "two"], ["answer", "markdown", "three"], ["answer", "card", "C"], ["c-7", "badge", "x"]])
  assert.deepEqual(compiler.diagnostics().map(({ code, line }) => [code, line]), [["unclosed_tag", 2], ["unexpected_close", 4], ["unclosed_tag", 6]])
})

test("a text that ends inside a tag, a line or an expression shows what is complete", () => {
  for (const [source, expected] of [["a <card titl", [["markdown", "a"]]], ["a <b", [["markdown", "a <b"]]], ["a < b and <c", [["markdown", "a < b and <c"]]], ["${a", [["markdown", "${a"]]], ["<text>x</te", [["text", "x"]]], ["x\n#", [["markdown", "x\n#"]]], ["<!-- a", []], ["`a", [["markdown", "`a"]]], ["```\na", [["markdown", "```\na"]]], ["", []], ["\n \n", []]]) {
    assert.deepEqual(texts(compileAll([source]).view), expected, source)
  }
  const { view } = compileAll([])
  assert.deepEqual([view.size, view.info().status], [0, "completed"])
})

test("expressions inside prose: values, text around them, errors and limits", () => {
  const { compiler, session } = connect()
  compiler.write("<state a={1} />x ${a} y ${a +} ${'${'} ${missing}! ${a\n} ${1 + 1} ${a / 0}.")
  const view = session.surface("answer")
  assert.equal(find(view, "markdown").props.text, "x 1 y ${a +} ${ ! ${a\n} 2 .")
  compiler.write(" More ${a * 2}")
  assert.equal(find(view, "markdown").props.text.endsWith(". More 2"), true)
  compiler.end()
  assert.deepEqual(compiler.diagnostics().map(({ code }) => code), ["syntax", "not_finite", "unknown_state"])
})

test("prose after an expression is one part, however many chunks bring it", () => {
  const { compiler, session, view } = connect(), at = () => find(session.surface("answer"), "markdown").props.text
  assert.equal(view, undefined)
  compiler.write("<state a={1} />\n\nx ${a} ")
  for (let i = 0; i < 20_000; i++) compiler.write("y")
  const from = performance.now()
  for (let i = 0; i < 200; i++) session.setState("answer", { a: i }, "user")
  assert.ok(performance.now() - from < 100, `${(performance.now() - from).toFixed(0)} ms`)
  assert.deepEqual([at().length, at().slice(0, 8)], [20_006, "x 199 yy"])
})

test("a heading and a cell show words without marks, and a table without a heading has the plain name", () => {
  const { view } = compileAll(split("## **Plan** `B` & a * b\n\n| [Docs](https://a.example) | AT&amp;T |\n| --- | --- |\n| **x** | `y` &lt; 2 |\n", 1))
  assert.deepEqual([find(view, "heading").props.text, find(view, "table").props.label, find(view, "table").props.columns.map(({ label }) => label), find(view, "row").props.cells], ["Plan B & a * b", "Plan B & a * b", ["Docs", "AT&T"], { c1: "x", c2: "y < 2" }])
  assert.equal(find(compileAll(["| a |\n| --- |\n| 1 |"]).view, "table").props.label, "Table")
})

test("prose with angle brackets is no tag without its end", () => {
  const { view, compiler } = compileAll(split(`see foo<bar="1"<3 and x`, 3))
  assert.deepEqual([find(view, "markdown").props.text, compiler.diagnostics()], [`see foo<bar="1"<3 and x`, []])
  assert.deepEqual(compileAll([`<card title="a" <text>x</text></card>`]).compiler.diagnostics().map(({ code }) => code), ["unclosed_tag"])
})

test("diagram: a shape without a value is left out alone, before and after a shape that follows the state", () => {
  const source = `<state n={2} /><diagram label="d" kind="shapes"><circle x={1 / 0} r={5} /><circle x={1} r={5} /><circle x={n} r={5} /><circle x={2 / 0} r={5} /><circle x={10 / n} r={6} /><circle x={3} r={8} /></diagram>`
  const { view, session, compiler } = compileAll(split(source, 7)), xs = () => find(view, "diagram").props.shapes.map(({ x }) => x)
  assert.deepEqual([xs(), compiler.diagnostics().map(({ code }) => code)], [[1, 2, 5, 3], ["not_finite", "not_finite"]])
  session.setState("answer", { n: 0 }, "user")
  assert.deepEqual(xs(), [1, 0, 3])
  session.setState("answer", { n: 5 }, "user")
  assert.deepEqual(xs(), [1, 5, 2, 3])
  assert.deepEqual(compileDocument(source).root.children[0].shapes.map(({ x }) => x), [1, 2, 5, 3])
})

test("a restored checkpoint shows no reference, and the same text with a new epoch brings the calculated values back", () => {
  const source = `<state people={4} total={people * 10} />\n\nFor **\${people}** it is \${money(total)}.\n\n<metric label="Total" value={total} /><slider label="People" bind="people" min={1} max={9} /><button action="pay" args={{ total: total }}>Pay</button>`
  for (const epoch of [undefined, "run-1"]) {
    const { session, view } = compileAll([source], { epoch })
    view.setInput(find(view, "slider").id, "6")
    const stored = JSON.parse(JSON.stringify(session.checkpoint())), calls = [], other = createSurfaceSession({ onAction: (request) => { calls.push(request.args) } })
    assert.equal(other.restore(stored).ok, true)
    const back = other.surface("answer"), button = find(back, "button").id
    assert.equal(/\$state|\[markdown\]/.test(JSON.stringify(nodesOf(back).filter(({ id }) => id !== button))), false)
    assert.deepEqual([find(back, "markdown").props, find(back, "metric").props.value, find(back, "slider").input.value], [{}, undefined, "6"])
    // The host never gets an argument that has no value.
    assert.equal(back.act(button).ok, false)
    assert.deepEqual(calls, [])
    // The same run again is a late copy.
    const late = createStreamCompiler({ epoch })
    late.pipe(other)
    late.write(source)
    assert.deepEqual([late.diagnostics().map(({ code }) => code), find(back, "metric").props.value], [["rejected"], undefined])
    const again = createStreamCompiler({ epoch: "run-2" })
    again.pipe(other)
    for (const chunk of split(source, 9)) again.write(chunk)
    again.end()
    const live = other.surface("answer")
    assert.deepEqual([again.diagnostics(), find(live, "markdown").props.text, find(live, "metric").props.value, other.getState("answer").people], [[], "For **6** it is $60.00.", 60, 6])
    live.setInput(find(live, "slider").id, "7")
    assert.equal(find(live, "metric").props.value, 70)
    live.act(find(live, "button").id)
    assert.deepEqual(calls, [{ total: 70 }])
  }
})

test("diagram: shapes inside the tag, with one of them following the state", () => {
  const { compiler, session } = connect(), view = () => session.surface("answer")
  compiler.write("<state r={5} /><diagram label=\"d\" kind=\"shapes\" width=\"200\"><circle x=\"1\" y={2} r=\"3\" />")
  assert.deepEqual(find(view(), "diagram").props.shapes, [{ shape: "circle", x: 1, y: 2, r: 3 }])
  compiler.write("<circle x={r} y={r * 2} r={1}></circle><label x=\"1\" y=\"1\" text=\"\${r} cm\" />")
  assert.deepEqual(find(view(), "diagram").props.shapes.slice(1), [{ shape: "circle", x: 5, y: 10, r: 1 }, { shape: "label", x: 1, y: 1, text: "5 cm" }])
  session.setState("answer", { r: 6 }, "user")
  assert.deepEqual(find(view(), "diagram").props.shapes[1], { shape: "circle", x: 6, y: 12, r: 1 })
  compiler.write("</diagram>after")
  assert.equal(texts(view()).at(-1)[1], "after")
})

test("a sandbox takes its markup as data, streamed or in an attribute", () => {
  const { compiler, session } = connect(), view = () => find(session.surface("answer"), "sandbox").props
  compiler.write("<sandbox label=\"s\">\n<svg><circle r=\"1\"/><script>x</scr")
  assert.equal(view().html, "<svg><circle r=\"1\"/><script>x</scr")
  compiler.write("ipt></svg></sand")
  compiler.write("box>after")
  assert.deepEqual([view().html, texts(session.surface("answer")).at(-1)], ["<svg><circle r=\"1\"/><script>x</script></svg>", ["markdown", "after"]])
})

test("assets: the hook starts when the tag ends, one answer patches the node, and buttons do not wait", async () => {
  const asked = [], waiting = [], { compiler, session, view: none, changes } = connect({ onResolveAsset: (request, { signal }) => { asked.push({ ...request, signal }); return new Promise((done, fail) => waiting.push({ done, fail })) } })
  assert.equal(none, undefined)
  compiler.write("<state q=\"cats\" /><asset label=\"Cat\" query=\"cute \${q}\" ")
  assert.equal(asked.length, 0)
  compiler.write("/><asset uri=\"https://a.example/b.png\" mediaType=\"image/png\" label=\"Known\" /><asset src=\"b.pdf\" alt=\"File\"></asset><button action=\"go\">Go</button>")
  const view = session.surface("answer")
  assert.deepEqual(asked.map(({ signal, ...request }) => request), [{ nodeId: "c-1", label: "Cat", query: "cute cats" }, { nodeId: "c-3", label: "File", uri: "b.pdf" }])
  assert.deepEqual([view.getNode("c-1").type, view.getNode("c-1").props.text, view.getNode("c-1").props.busy, view.getNode("c-2").props.busy], ["text", "Cat", true, undefined])
  changes.length = 0
  waiting[0].done({ uri: "https://a.example/cat.png", mediaType: "image/png", label: "A cat", extra: "x" })
  waiting[0].done({ uri: "https://a.example/other.png", mediaType: "image/png" })
  await tick()
  assert.deepEqual(changes.map(({ updated }) => updated), [["c-1"]])
  assert.deepEqual(view.getNode("c-1"), { id: "c-1", type: "asset", props: { label: "A cat", query: "cute cats", uri: "https://a.example/cat.png", mediaType: "image/png" } })
  compiler.end()
  assert.equal(find(view, "button").action.state, "ready")
  waiting[1].done(null)
  await tick()
  assert.deepEqual([view.getNode("c-3").props.busy, view.info().status, find(view, "button").action.state, compiler.diagnostics()], [undefined, "completed", "ready", []])
})

test("RT-24: an asset that fails, hangs, answers late or answers with a script leaves one plain node", async () => {
  const answers = [() => { throw new Error("no") }, () => Promise.reject(new Error("no")), () => ({ uri: "java\nscript:alert(1)", mediaType: "text/html" }), () => ({ uri: 5 }), () => "text", () => undefined, () => new Promise(() => {})]
  let calls = 0
  const signals = [], { compiler, session } = connect({ assetTimeoutMs: 20, onResolveAsset: (_, { signal }) => { signals.push(signal); return answers[calls++]() } })
  compiler.write("<asset label=\"a\" />".repeat(answers.length))
  compiler.end()
  await new Promise((done) => setTimeout(done, 60))
  const nodes = nodesOf(session.surface("answer"))
  assert.deepEqual(nodes.map(({ type, props }) => [type, props.busy, props.uri]), answers.map(() => ["text", undefined, undefined]))
  assert.deepEqual([compiler.diagnostics().map(({ code }) => code), signals.at(-1).aborted, session.surface("answer").info().status], [Array(6).fill("asset_failed"), true, "completed"])
  // After dispose nothing changes, and the host hears that it can stop.
  let done, seen
  const late = connect({ onResolveAsset: (_, { signal }) => { seen = signal; return new Promise((resolve) => { done = resolve }) } })
  late.compiler.write("<asset label=\"a\" />")
  late.compiler.dispose()
  assert.equal(seen.aborted, true)
  late.changes.length = 0
  done({ uri: "https://a.example", mediaType: "image/png" })
  await tick()
  assert.deepEqual([late.changes.length, late.compiler.write("x").ok, late.compiler.diagnostics()], [0, false, []])
})

test("at most 8 files are looked for at a time, and 64 for a document", async () => {
  let running = 0, most = 0, calls = 0
  const { compiler, session } = connect({ onResolveAsset: async () => { calls++; most = Math.max(most, ++running); await tick(); running--; return { uri: "https://a.example", mediaType: "image/png" } } })
  compiler.write("<asset label=\"a\" />".repeat(70))
  compiler.end()
  await new Promise((done) => setTimeout(done, 120))
  assert.deepEqual([calls, most, nodesOf(session.surface("answer")).filter(({ type }) => type === "asset").length, compiler.diagnostics().map(({ code }) => code)], [64, 8, 64, ["max_assets"]])
  assert.equal(nodesOf(session.surface("answer")).some(({ props }) => props.busy), false)
})

test("pipe: a session that joins late or after the end gets the whole document, and only one session at a time", () => {
  const compiler = createStreamCompiler(), first = createSurfaceSession(), second = createSurfaceSession(), half = document.length >> 1
  compiler.write(document.slice(0, half))
  compiler.pipe(first)
  assert.ok(first.surface("answer").size > 5)
  compiler.write(document.slice(half))
  const stop = compiler.pipe(second)
  const slider = (session) => find(session.surface("answer"), "slider")
  assert.equal(second.surface("answer").size, first.surface("answer").size)
  compiler.end()
  assert.deepEqual([first.surface("answer").info().status, second.surface("answer").info().status], ["streaming", "completed"])
  const whole = compileAll([document])
  assert.deepEqual(nodesOf(second.surface("answer")).map(({ props }) => props), nodesOf(whole.view).map(({ props }) => props))
  second.surface("answer").setInput(slider(second).id, "9")
  first.surface("answer").setInput(slider(first).id, "9")
  assert.deepEqual([find(second.surface("answer"), "metric").props.value, find(first.surface("answer"), "metric").props.value], [112.5, 50])
  stop()
  second.surface("answer").setInput(slider(second).id, "3")
  assert.equal(find(second.surface("answer"), "metric").props.value, 112.5)
})

test("schedule groups chunks: neighbouring appends become one operation, and the end goes out at once", () => {
  const frames = [], { compiler, changes, session } = connect({}, {}, { schedule: (run) => frames.push(run) })
  for (const word of ["Hello", " big", " world"]) { const { ok, events } = compiler.write(word); assert.deepEqual([ok, events], [true, []]) }
  assert.deepEqual([frames.length, changes.length], [1, 0])
  frames.shift()()
  assert.equal(find(session.surface("answer"), "markdown").props.text, "Hello big world")
  changes.length = 0
  compiler.write(" and"); compiler.write(" more")
  compiler.end()
  assert.deepEqual([changes.length, find(session.surface("answer"), "markdown").props.text], [2, "Hello big world and more"])
  frames.shift()()
  assert.equal(changes.length, 2)
})

test("schedule: a run that an earlier pipe asked for does nothing to the next session", () => {
  const frames = [], schedule = (run) => frames.push(run), { compiler } = connect({}, {}, { schedule }), second = createSurfaceSession()
  compiler.write("one")
  compiler.pipe(second, { schedule })
  compiler.write(" two")
  assert.equal(frames.length, 2)
  const seen = () => find(second.surface("answer"), "markdown").props.text
  frames[0]()
  assert.equal(seen(), "one")
  frames[1]()
  assert.equal(seen(), "one two")
})

test("a control that comes before its state keeps what the user gave it, and the state takes it over", () => {
  for (const [control, given, declared, state] of [[`<slider id="u" bind="n" min={1} max={10} />`, "7", "n={2}", 7], [`<field id="u" label="F" bind="n" />`, "7", "n={2}", 7], [`<field id="u" label="F" bind="n" />`, "Ada", `n="x"`, "Ada"], [`<checkbox id="u" label="C" bind="n" />`, true, "n={false}", true]]) {
    const { compiler, session, changes } = connect(), source = `<state ${declared} />\n\nlater`
    compiler.write(`${control}\n<text id="t">Now \${n}</text>\n`)
    const view = session.surface("answer")
    assert.equal(view.setInput("u", given), true)
    changes.length = 0
    for (const chunk of split(source, 4)) {
      compiler.write(chunk)
      assert.deepEqual([view.getNode("u").input.value, view.getNode("u").input.source], [given, "user"])
    }
    compiler.end()
    assert.deepEqual([session.getState("answer"), view.getNode("t").props.text, session.checkpoint().surfaces[0].inputs, session.checkpoint().surfaces[0].state, compiler.diagnostics()], [{ n: state }, `Now ${state}`, [], { n: state }, []], control)
    // Its own view is what it was, so only the readers of the state are told.
    const told = new Set(changes.flatMap(({ updated }) => updated))
    assert.deepEqual([told.has("t"), told.has("u")], [true, false])
    // The control and the state stay one value from here on.
    session.setState("answer", { n: state }, "user")
    assert.equal(view.clearInput("u"), true)
    assert.equal(view.getNode("u").input.source, "server")
  }
})

test("expressions between backticks inside expressions, in every split", () => {
  for (const [source, text] of [["<text text={`a ${1 > 0 ? \"x`y\" : \"z\"}`} />", "a x`y"], ["<text text={`${`${1 + 1}`}${\"}\"}`} />", "2}"], ["<text>${`a ${\"}`\"} b`} c</text>", "a }` b c"], ["<text text={`$${5}`} />", "$5"], ["<text text={`\\${x}`} />", "${x}"], ['<text text="C:\\\\${1 + 1}" />', "C:\\2"], ['<text text="a\\\\\\${b}" />', "a\\${b}"]]) {
    const { nodes, diagnostics } = sameForAnySplit(source)
    assert.deepEqual([nodes.map(({ props }) => props.text), diagnostics], [[text], []], source)
  }
})

test("the closing tag of an element that was left out is no text, also right after a word", () => {
  const { nodes, diagnostics } = sameForAnySplit("<text>a <foo>b</foo>, c <x>d</x></text>\n\nArray<string>x</string> stays")
  assert.deepEqual([nodes.map(({ props }) => props.text), diagnostics.map(({ code }) => code)], [["a b, c d", "Array<string>x</string> stays"], ["dropped_element", "dropped_element"]])
})

test("a session that refuses stops the pipe with one diagnostic, and the text goes on", () => {
  const { compiler, session, changes } = connect({}, { limits: { maxNodes: 2 } })
  compiler.write("<text>a</text><text>b</text>")
  const count = changes.length
  assert.equal(compiler.write("<text>c</text>").ok, true)
  assert.equal(compiler.write("<text>d</text>").events.length, 1)
  compiler.end()
  assert.deepEqual([session.surface("answer").size, changes.filter(({ cause }) => cause === "event").length, compiler.diagnostics().map(({ code }) => code)], [2, count - 1, ["rejected"]])
  // A closed surface does not come back.
  const other = connect()
  other.compiler.write("one")
  other.session.close("answer")
  other.compiler.write(" two")
  assert.deepEqual([other.session.surface("answer"), other.compiler.diagnostics()], [undefined, []])
})

test("a session of another copy of the package gets plain objects", async () => {
  const { readFileSync } = await import("node:fs"), urls = new Map()
  const url = (name) => {
    if (!urls.has(name)) urls.set(name, `data:text/javascript;base64,${Buffer.from(readFileSync(new URL(`../dist/${name}.js`, import.meta.url), "utf8").replace(/from "\.\/([\w-]+)\.js"/g, (_, next) => `from ${JSON.stringify(url(next))}`)).toString("base64")}`)
    return urls.get(name)
  }
  const other = await import(url("surface")), session = other.createSurfaceSession(), compiler = createStreamCompiler()
  compiler.pipe(session)
  for (const chunk of split(document, 20)) compiler.write(chunk)
  compiler.end()
  assert.deepEqual([session.surface("answer").size, session.surface("answer").info().status, compiler.diagnostics().length], [37, "completed", 1])
})

test("a host can change the events of a step without touching the session, and a recorder sees plain events", () => {
  const { compiler, session } = connect(), seen = [], { receive } = session
  session.receive = (event) => { seen.push(JSON.parse(JSON.stringify(event))); return receive(event) }
  const { events } = compiler.write("<card title=\"A\"><text>x</text></card>")
  events[1].data.patch[0].node.title = "changed"
  events[1].data.patch[0].node.children.length = 0
  assert.deepEqual([find(session.surface("answer"), "card").props.title, session.surface("answer").size], ["A", 2])
  assert.deepEqual(seen.map(({ type }) => type), ["surface.started", "surface.updated"])
})

test("userState: what the user chose before a reload counts as chosen", () => {
  const { compiler, session } = connect({ userState: { people: 9, total: 1, unknown: 5, "bad name": 1 } })
  compiler.write("<state people={4} total={people * 2} /><metric label=\"T\" value={total} /><slider bind=\"people\" />")
  const view = session.surface("answer")
  assert.deepEqual([session.getState("answer").people, find(view, "metric").props.value, find(view, "slider").input.source], [9, 18, "user"])
  session.receive({ type: "surface.updated", data: { surfaceId: "answer", baseRevision: 1, nextRevision: 2, patch: [{ op: "state", name: "people", value: 2 }] } })
  assert.equal(session.getState("answer").people, 9)
})

test("compileStream: many late states send a few times the source and not one long text for each of them", async () => {
  const names = Array.from({ length: 250 }, (_, i) => `x${i}`), text = `${names.map((name) => `\${${name}}`).join(" ")} ${"word ".repeat(50_000)}`
  const source = `${text}\n\n<table label="T" rows={[[x1, x2, x3]]} />\n${names.map((name, i) => `<state ${name}={${i}} />\n`).join("")}`
  for (const size of [64, 1024, source.length]) {
    const session = createSurfaceSession()
    let again = 0, largest = 0
    for await (const event of compileStream(split(source, size))) {
      const json = JSON.stringify(event)
      for (const op of event.data.patch ?? []) if (op.op === "set") again += JSON.stringify(op).length
      largest = Math.max(largest, json.length)
      assert.equal(session.receive(json).outcome, "applied")
    }
    // Four times the source, the free part, one that passed the limit and one at the end.
    assert.ok(again < 6.5 * source.length && largest < 2.5 * source.length, `chunks of ${size}: ${(again / source.length).toFixed(1)} times the source again, largest event ${largest}`)
    // Whatever waited is right at the end.
    const view = session.surface("answer"), [first, table] = view.getChildIds("answer")
    assert.equal(view.getNode(first).props.text, `${names.map((_, i) => i).join(" ")} ${"word ".repeat(50_000)}`.trim())
    assert.deepEqual(Object.values(view.getNode(view.getChildIds(table)[0]).props.cells), [1, 2, 3])
  }
  // A short text is right after each chunk, and one chunk writes a property once.
  const events = []
  for await (const event of compileStream(["${a} and ${b}\n\n", "<state a={1} />\n<state b={2} />\n", "end"])) events.push(event)
  assert.deepEqual(events.flatMap(({ data }) => data.patch ?? []).filter(({ op }) => op === "set"), [{ op: "set", nodeId: "c-1", props: { text: "1 and 2" } }])
})

test("a mark with attributes tells which words it leaves out", () => {
  const { compiler, view } = compileAll(["a<b then c>d and <b>bold</b> <br /> line"])
  assert.deepEqual(compiler.diagnostics().map(({ code, at }) => [code, at]), [["unknown_attribute", 3]])
  assert.match(compiler.diagnostics()[0].message, /"then c"/)
  assert.ok(find(view, "markdown"))
})

test("compileStream: fixed values, a repair when a later declaration changes one, and late files at the end", async () => {
  const events = []
  const chunks = (async function* () { for (const chunk of split("<metric label=\"T\" value={a * b} />Sum ${a + b}!\n<state a={2} />\n<asset label=\"x\" query=\"y\" />\n<state b={5} />Done", 6)) yield chunk })()
  for await (const event of compileStream(chunks, { onResolveAsset: async () => { await tick(); return { uri: "https://a.example/x.png", mediaType: "image/png" } } })) events.push(event)
  const session = createSurfaceSession({ clock: fakeClock() })
  for (const event of events) assert.equal(session.receive(JSON.stringify(event)).outcome, "applied")
  const view = session.surface("answer")
  assert.deepEqual([find(view, "metric").props.value, find(view, "markdown").props.text, find(view, "asset").props.uri, view.info().status], [10, "Sum 7!", "https://a.example/x.png", "completed"])
  assert.equal(JSON.stringify(events).includes("\"="), false)
  const plain = []
  for await (const event of compileStream(split(document, 9))) plain.push(event)
  const other = createSurfaceSession()
  for (const event of plain) assert.equal(other.receive(event).outcome, "applied")
  assert.deepEqual(nodesOf(other.surface("answer")).map(({ props }) => props.text ?? props.value), nodesOf(compileAll([document]).view).map(({ props }) => props.text ?? props.value))
  // A reader that stops early stops the compiler.
  let aborted
  for await (const _ of compileStream(["<asset label=\"x\" />", "more"], { onResolveAsset: (_, { signal }) => { aborted = signal; return new Promise(() => {}) } })) break
  assert.equal(aborted.aborted, true)
})

test("compileDocument: a root for a start, with diagnostics", () => {
  const { root, diagnostics } = compileDocument(document), session = createSurfaceSession()
  assert.equal(session.receive({ v: 2, type: "surface.started", data: { surfaceId: "doc", revision: 0, root } }).outcome, "applied")
  assert.deepEqual(nodesOf(session.surface("doc")).map(({ id, type }) => [id, type]), nodesOf(compileAll([document]).view).map(({ id, type }) => [id, type]))
  assert.deepEqual(root.state, { people: 4, price: 12.5, open: false, view: "all", winner: "a", label: "Bake sale" })
  assert.ok(diagnostics.some(({ code }) => code === "static_expression"))
})

test("compileDocument takes nodes with $expr, $state and templates", () => {
  const nodes = [{ id: "s", type: "state", count: 4, double: { $expr: "count * 2" } }, { id: "m", type: "metric", label: "Sum ${double}", value: { $expr: "count + double" } }, { id: "c", type: "card", title: "x", children: [{ id: "t", type: "text", text: { $state: "count" } }, { id: "r", type: "row", cells: { a: { $state: "double" }, b: { $bind: "/x" }, c: [1, { $expr: "count" }] } }] }, { id: "c", type: "text", text: "twice" }]
  const { root, diagnostics } = compileDocument(nodes)
  assert.deepEqual(root, { state: { count: 4 }, children: [{ id: "m", type: "metric", label: "Sum 8", value: 12 }, { id: "c", type: "card", title: "x", children: [{ id: "t", type: "text", text: { $state: "count" } }, { id: "r", type: "row", cells: { a: 8, b: { $bind: "/x" }, c: [1, 4] } }] }, { id: "c-1", type: "text", text: "twice" }] })
  assert.deepEqual([...new Set(diagnostics.map(({ code }) => code))], ["static_expression", "duplicate_id"])
})

test("limits: each one has a code, what came before stays, and the end still completes", () => {
  const run = (source, limits) => { const { compiler, session } = connect({ limits }), step = compiler.write(source); compiler.end(); return [step.ok, session.surface("answer").size, [...new Set(compiler.diagnostics().map(({ code }) => code))], session.surface("answer").info().status] }
  assert.deepEqual(run("<text>a</text>".repeat(5), { maxNodes: 3 }), [false, 3, ["max_nodes"], "completed"])
  assert.deepEqual(run("abc\n\ndef", { maxSource: 5 }), [false, 1, ["max_source"], "completed"])
  assert.deepEqual(run(`<card title="${"x".repeat(50)}">a</card>b`, { maxPending: 20 }), [true, 1, ["max_pending", "unexpected_close"], "completed"])
  assert.deepEqual(run("<card><card><card><text>x</text></card></card></card>y", { maxDepth: 3 }), [true, 4, ["max_depth"], "completed"])
  assert.deepEqual(run("<state a={1} b={2} c={3} /><text>x</text>", { maxState: 2 }), [true, 1, ["max_state"], "completed"])
  assert.deepEqual(run("<state a={1} />${a} ${a} ${a}", { maxPrograms: 2 }), [true, 1, ["max_programs"], "completed"])
  assert.throws(() => createStreamCompiler({ limits: { maxNodes: -1 } }), /maxNodes/)
  assert.throws(() => createStreamCompiler({ surfaceId: "bad id" }), RangeError)
  assert.throws(() => createStreamCompiler({ epoch: "" }), RangeError)
  assert.deepEqual(COMPILE_LIMITS, { maxSource: 1_048_576, maxPending: 65_536, maxNodes: 2_000, maxDepth: 32, maxState: 256, maxPrograms: 500, maxAssets: 64 })
})

test("diagnostics: the first 100, frozen, with a place, and a callback that may throw", () => {
  const seen = [], { compiler } = connect({ onDiagnostic: (diagnostic) => { seen.push(diagnostic); throw new Error("host") } })
  compiler.write("line\n".repeat(3) + "</a> </b2>\n".repeat(80))
  assert.deepEqual([compiler.diagnostics().length, seen.length, compiler.diagnostics()[2]], [100, 100, { code: "unexpected_close", at: 26, line: 5, message: "</a> closes nothing." }])
  assert.ok(Object.isFrozen(compiler.diagnostics()) && Object.isFrozen(seen[0]))
})

test("random use while the text arrives: choices stay, calculated values are right, and the end is the same", () => {
  const next = random(2027), pick = (n) => Math.floor(next() * n)
  for (let round = 0; round < 60; round++) {
    const { compiler, session, calls } = connect(), chunks = split(document, 1 + pick(60)), chosen = {}
    for (const chunk of chunks) {
      compiler.write(chunk)
      const view = session.surface("answer"), nodes = nodesOf(view)
      if (next() < 0.3 && nodes.length) {
        const node = nodes[pick(nodes.length)]
        if (node.type === "slider" && view.setInput(node.id, `${1 + pick(12)}`)) chosen.people = session.getState("answer").people
        if (node.type === "checkbox" && view.setInput(node.id, next() < 0.5)) chosen.open = session.getState("answer").open
        if (node.type === "tabs" && view.setInput(node.id, "mine")) chosen.view = "mine"
        if (node.type === "button" && view.act(node.id).ok) Object.assign(chosen, { people: session.getState("answer").people, open: true })
      }
      const state = session.getState("answer") ?? {}
      for (const [name, value] of Object.entries(chosen)) assert.equal(state[name], value, name)
      const total = nodes.length && nodesOf(view).find(({ type, props }) => type === "metric" && props.label === "Total")
      if (total) assert.equal(total.props.value, state.people * state.price)
    }
    compiler.end()
    assert.equal(calls.length, 0)
    const fresh = compileAll([document], { userState: chosen })
    assert.deepEqual(nodesOf(session.surface("answer")).map(({ props }) => props), nodesOf(fresh.view).map(({ props }) => props))
  }
})

test("paired marks beside punctuation in document tables", () => {
  for (const [left, right] of [["", ", hot"], ["(", ")"], ["", "."], ["", "!"], ["", "?"], ["", ":"], ["", " / cup"], ["", ""], ["“", "”"], ["Hot ", " today"]]) {
    const { root } = compileDocument(`| Drink |\n| --- |\n| ${left}**Tea**${right} |`)
    assert.equal(root.children[0].children[0].cells.c1, left + "Tea" + right)
  }
})

test("bold labels preserve interior stars in both table compilers", () => {
  for (const label of ["A*B", "3*4", "y*z", "a * b", "A*B*C", "2 * 3", "茶*水", "A*", "*B", "Tea", "3 kg", "A B"]) {
    const input = `|Name|Cost|\n|---|---|\n|**${label}**|7|\n|B|19|`
    assert.equal(compileDocument(input).root.children[0].children[0].cells.c1, label)
    assert.equal(compilePlainTable(input).table.rows[0].cells.c1, label)
  }
})
