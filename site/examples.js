// Declarative Markdown + Reactive State + JSX showcase sources for Open GenUI Protocol v0.4.0.
// Every tag, attribute, operator, and function conforms to the ./compile and core@1 catalog contracts.

/** @typedef {{ id: string, title: string, prompt: string, source: string, chunk?: number, note: string }} Example */

/**
 * @type {{
 *   hero: Example,
 *   showcase: Example[],
 *   weather: { before: string[], after: Example },
 *   bakeSale: Example,
 *   wristwatch: Example,
 *   sunset: Example,
 *   streamTimeline: Example,
 *   sandboxDemo: Example,
 *   pipeline: Example,
 * }}
 */
export const examples = {
  hero: {
    id: 'hero-compiler',
    title: 'Live streaming compiler',
    prompt: 'Split a weekend cabin trip among 4 friends and let us adjust guests or nights.',
    chunk: 26,
    note: 'Streams three source blocks — reactive state, Markdown prose, and JSX primitives — into atomic protocol 2 patches while keeping sliders live before stream completion.',
    source: `<state people={4} nights={2} rate={185} total={nights * rate} each={round(total / people)} />

### Weekend cabin split

Splitting **\${nights} nights** across **\${people} guests** comes to **\${money(each, "$", 0)}** per person.

<card title="Cost breakdown">
  <slider label="Guests" bind="people" min={2} max={10} step={1} />
  <slider label="Nights" bind="nights" min={1} max={7} step={1} />
  <row>
    <metric label="Cabin total" value={money(total, "$", 0)} />
    <metric label="Per guest" value={money(each, "$", 0)} tone="positive" />
  </row>
  <row>
    <button onPress={$inc("people", 1, { min: 2, max: 10 })}>Add guest</button>
    <button onPress={$set("people", 4)}>Reset to 4</button>
    <button action="share_split" tone="primary" args={{ people: people, nights: nights, each: each }}>Share split</button>
  </row>
</card>`,
  },

  showcase: [
    {
      id: 'star-trails',
      title: 'Star trails exposure',
      prompt: 'Why do star trails curve?',
      chunk: 28,
      note: 'Drag the exposure slider to watch Earth rotation degrees and concentric polar arcs update without eval.',
      source: `<state minutes={25} degrees={minutes * 0.25} />

Stars trace concentric arcs around the celestial pole because Earth rotates **15° per hour** beneath the night sky.

<card title="Long-exposure star trails">
  <diagram label="Star trail arcs around Polaris" kind="arc" values={{ sweep: degrees, count: 14, start: 210 }} width={320} height={176} unit="°" />
  <slider label="Exposure time" bind="minutes" min={5} max={60} step={5} unit="min" />
  <row>
    <metric label="Exposure" value={minutes} unit="min" />
    <metric label="Earth rotation" value={fixed(degrees, 2)} unit="°" tone="positive" />
  </row>
</card>`,
    },

    {
      id: 'draft-diff',
      title: 'Draft revision diff',
      prompt: 'What changed in this draft?',
      chunk: 32,
      note: 'Switch between Diff, Original, and Revised views while keeping all tab panels mounted.',
      source: `<state view="diff" />

The revision narrows the claim to keyed node patches and specifies caret preservation.

<card title="Release note edit">
  <tabs label="Draft view" bind="view">
    <tab label="Diff" value="diff">
      <diff label="Word diff between drafts" kind="words" beforeLabel="Original" afterLabel="Revised" before="Streaming updates replace the checkout container on every price tick, which clears any promo code the buyer was typing and resets keyboard focus." after="Keyed updates patch only the price node on every tick, preserving any promo code the buyer is typing along with keyboard focus and caret position." />
      <row>
        <badge text="Removed" tone="negative" />
        <badge text="Added" tone="positive" />
      </row>
    </tab>
    <tab label="Original" value="original">
      Streaming updates replace the checkout container on every price tick, which clears any promo code the buyer was typing and resets keyboard focus.
    </tab>
    <tab label="Revised" value="revised">
      Keyed updates patch only the price node on every tick, preserving any promo code the buyer is typing along with keyboard focus and caret position.
    </tab>
  </tabs>
</card>`,
    },

    {
      id: 'polyrhythm',
      title: '3-against-2 polyrhythm',
      prompt: 'Teach me to clap three against two.',
      chunk: 28,
      note: 'Step through six even pulses to see when left (2) and right (3) hands align.',
      source: `<state pulse={1} rightHit={pulse == 1 || pulse == 3 || pulse == 5} leftHit={pulse == 1 || pulse == 4} cue={pulse == 1 ? "Both hands — Nice" : pulse == 3 ? "Right hand — cup" : pulse == 4 ? "Left hand — of" : pulse == 5 ? "Right hand — tea" : "Rest"} />

Count six even pulses per bar. Clap **right** on 1, 3, 5 and **left** on 1 and 4 — *"Nice — cup of tea"*.

<card title="6-pulse polyrhythm grid">
  <diagram label="Three against two rhythm grid" kind="rhythm" values={{ a: 3, b: 2, step: pulse - 1 }} width={320} height={132} />
  <row>
    <badge text={leftHit ? "Left hand (2): CLAP" : "Left hand (2): rest"} tone={leftHit ? "info" : "neutral"} />
    <badge text={rightHit ? "Right hand (3): CLAP" : "Right hand (3): rest"} tone={rightHit ? "positive" : "neutral"} />
  </row>
  <metric label="Active pulse" value={pulse + " / 6"} delta={cue} />
  <row>
    <stepper label="Pulse" bind="pulse" min={1} max={6} step={1} />
    <button onPress={$inc("pulse", 1, { min: 1, max: 6 })} tone="primary">Next pulse</button>
    <button onPress={$set("pulse", 1)}>Beat 1</button>
  </row>
</card>`,
    },

    {
      id: 'bagel',
      title: 'Bagel recipe scaler',
      prompt: 'Scale my recipe from 3 bagels to 7.',
      chunk: 28,
      note: 'Closed arithmetic expressions recalculate flour, water, salt, and yeast with zero eval.',
      source: `<state bagels={7} flour={bagels * 110} water={bagels * 64} salt={bagels * 2.2} yeast={bagels * 0.8} dough={round(flour + water + salt + yeast)} />

Scaled by **\${fixed(bagels / 3, 2)}×** from a 3-bagel base at 58% hydration — **\${dough} g** total dough.

<card title="Scaled ingredients">
  <stepper label="Bagels" bind="bagels" min={1} max={24} step={1} unit="bagels" />
  <grid columns={2}>
    <metric label="Bread flour" value={flour} unit="g" />
    <metric label="Warm water" value={water} unit="g" />
    <metric label="Fine sea salt" value={fixed(salt, 1)} unit="g" />
    <metric label="Instant yeast" value={fixed(yeast, 1)} unit="g" />
  </grid>
  <row>
    <button onPress={$set("bagels", 3)}>Base (3)</button>
    <button onPress={$set("bagels", 7)} tone="primary">Batch of 7</button>
    <button onPress={$set("bagels", 12)}>Dozen (12)</button>
  </row>
</card>`,
    },

    {
      id: 'time-zones',
      title: 'Dual-timezone overlap',
      prompt: 'When are we both awake?',
      chunk: 30,
      note: 'Scrub San Francisco PDT against London BST with live Awake/Asleep badges and a 24-hour overlap bar.',
      source: `<state sfMin={540} lonMin={(sfMin + 480) % 1440} sfAwake={420 <= sfMin && sfMin <= 1350} lonAwake={420 <= lonMin && lonMin <= 1350} bothAwake={sfAwake && lonAwake} cursorX={10 + round(sfMin * 300 / 1440)} />

San Francisco (PDT) and London (BST) overlap for **7.5 hours** between **07:00–14:30 PDT** (15:00–22:30 BST).

<card title="24-hour overlap scrubber">
  <diagram label="San Francisco and London awake overlap" kind="shapes" width={320} height={88}>
    <rect x={10} y={18} w={300} h={16} tone="neutral" />
    <rect x={98} y={18} w={194} h={16} tone="info" />
    <rect x={10} y={46} w={300} h={16} tone="neutral" />
    <rect x={10} y={46} w={181} h={16} tone="info" />
    <rect x={298} y={46} w={12} h={16} tone="info" />
    <rect x={98} y={14} w={93} h={52} tone="positive" />
    <line x={cursorX} y={6} x2={cursorX} y2={76} tone={bothAwake ? "positive" : "warning"} />
    <label x={12} y={12} text="SF PDT" tone="neutral" />
    <label x={12} y={82} text="London BST · overlap 07:00–14:30 PDT" tone="neutral" />
  </diagram>
  <slider label="San Francisco time" bind="sfMin" min={0} max={1410} step={30} unit="min" />
  <row>
    <metric label="San Francisco (PDT)" value={time(sfMin)} />
    <metric label="London (BST)" value={time(lonMin)} />
  </row>
  <row>
    <badge text={sfAwake ? "SF: Awake" : "SF: Asleep"} tone={sfAwake ? "positive" : "neutral"} />
    <badge text={lonAwake ? "London: Awake" : "London: Asleep"} tone={lonAwake ? "positive" : "neutral"} />
    <badge text={bothAwake ? "Both awake" : "Outside overlap"} tone={bothAwake ? "positive" : "warning"} />
  </row>
</card>`,
    },

    {
      id: 'five-k',
      title: 'Eight 5K runs',
      prompt: 'Plot my last eight 5Ks.',
      chunk: 30,
      note: 'Select any run to inspect its exact clock time, pace per kilometer, and delta versus Run 1.',
      source: `<state run={8} sec={run == 1 ? 1632 : run == 2 ? 1605 : run == 3 ? 1614 : run == 4 ? 1558 : run == 5 ? 1521 : run == 6 ? 1489 : run == 7 ? 1455 : 1428} runClock={floor(sec / 60) + ":" + pad(sec % 60, 2)} diffSec={sec - 1632} absDiff={abs(diffSec)} deltaLabel={diffSec == 0 ? "Baseline" : (diffSec < 0 ? "-" : "+") + floor(absDiff / 60) + ":" + pad(absDiff % 60, 2)} paceSec={round(sec / 5)} paceClock={floor(paceSec / 60) + ":" + pad(paceSec % 60, 2)} />

You trimmed **3:24** across eight 5K runs, improving from **27:12** on Run 1 to **23:48** on Run 8.

<card title="5K progression">
  <diagram label="Eight 5K run times in minutes" kind="bar" values={{ "R1": 27.2, "R2": 26.8, "R3": 26.9, "R4": 26.0, "R5": 25.4, "R6": 24.8, "R7": 24.3, "R8": 23.8 }} width={320} height={148} unit="m" />
  <slider label="Inspect run" bind="run" min={1} max={8} step={1} />
  <row>
    <metric label={"Run " + run} value={runClock} unit="min" />
    <metric label="vs Run 1" value={deltaLabel} tone={diffSec <= 0 ? "positive" : "warning"} />
    <metric label="Pace" value={paceClock} unit="/km" />
  </row>
  <row>
    <button onPress={$set("run", 1)} tone={run == 1 ? "primary" : "neutral"}>Run 1</button>
    <button onPress={$set("run", 4)} tone={run == 4 ? "primary" : "neutral"}>Run 4</button>
    <button onPress={$set("run", 8)} tone={run == 8 ? "primary" : "neutral"}>Run 8</button>
  </row>
</card>`,
    },
  ],

  weather: {
    before: [
      `<card title="Seattle, WA — Sunday">
  <row>
    <metric label="High" value="54°F" />
    <metric label="Low" value="43°F" />
  </row>
  <row>
    <metric label="Rain" value="75%" />
    <metric label="Wind" value="12 mph" />
  </row>
  <badge text="Light rain after 10:00 · 0.34 in" tone="warning" />
</card>`,
      `<card title="Portland, OR — Sunday">
  <row>
    <metric label="High" value="62°F" />
    <metric label="Low" value="45°F" />
  </row>
  <row>
    <metric label="Rain" value="20%" />
    <metric label="Wind" value="6 mph" />
  </row>
  <badge text="Partly cloudy · 0.03 in" tone="info" />
</card>`,
    ],
    after: {
      id: 'weather-compare',
      title: 'Task-shaped weather comparison',
      prompt: "Compare Sunday's weather in Seattle and Portland.",
      chunk: 34,
      note: 'Instead of stacking two identical prebuilt city cards, Open GenUI composes a direct comparison, winner badge, and time-of-day guidance.',
      source: `<state window="afternoon" />

**Portland is the clear pick for Sunday** — 8°F warmer with light wind and a dry eight-hour afternoon window, while Seattle stays wet after 10:00.

<card title="Sunday weather comparison">
  <row>
    <badge text="Best outdoors: Portland" tone="positive" />
    <badge text="Steady showers in Seattle" tone="warning" />
  </row>
  <grid columns={2}>
    <metric label="Portland high" value="62°F" delta="+8°F warmer" tone="positive" />
    <metric label="Seattle high" value="54°F" delta="75% rain" tone="warning" />
  </grid>

| Metric | Seattle | Portland | Edge |
| --- | --- | --- | --- |
| High / Low | 54°F / 43°F | 62°F / 45°F | Portland (+8°F) |
| Rain chance | 75% (0.34 in) | 20% (0.03 in) | Portland (-55 pts) |
| Wind | 12 mph SSW | 6 mph NW | Portland (calmer) |
| Dry window | Before 09:30 | 11:00–19:00 | Portland (8 hrs) |

  <tabs label="Plan by window" bind="window">
    <tab label="Morning" value="morning">
      Both cities start cool (46–48°F). Seattle gets light showers by 10:00; Portland stays overcast and dry.
    </tab>
    <tab label="Afternoon" value="afternoon">
      Portland clears to 62°F with sunbreaks — best window for a hike or patio lunch. Seattle peaks at 54°F in steady rain.
    </tab>
    <tab label="Evening" value="evening">
      Showers taper in Seattle after 20:00 (45°F). Portland cools smoothly to 49°F under partly cloudy skies.
    </tab>
  </tabs>
</card>`,
    },
  },

  bakeSale: {
    id: 'bake-sale',
    title: 'Bake sale counter',
    prompt: 'Build a minimal cookie counter starting at $20 raised.',
    chunk: 20,
    note: 'Nine lines of familiar Markdown, declarative state, and two buttons — zero style props, zero eval.',
    source: `<state cookies={10} price={2} raised={cookies * price} />

### Bake sale

**\${money(raised, "$", 0)} raised** from \${cookies} cookies sold.

<row>
  <button onPress={$inc("cookies", 1)} tone="primary">Sell a cookie</button>
  <button onPress={$set("cookies", 10)}>Reset</button>
</row>`,
  },

  wristwatch: {
    id: 'wristwatch',
    title: 'Wristwatch dimensions guide',
    prompt: 'How are wristwatch dimensions measured?',
    chunk: 36,
    note: 'Switch between 36 mm, 40 mm, and 44 mm cases to update the proportional SVG callouts, metrics, and fit guidance in lockstep.',
    source: `<state size={40} lugToLug={size == 36 ? 43 : size == 40 ? 47 : 51} lugWidth={size == 36 ? 19 : size == 40 ? 20 : 22} thickness={size == 36 ? 9.8 : size == 40 ? 11.2 : 12.8} caseR={round(size * 1.4)} lugHalf={round(lugToLug * 1.52)} strapHalf={round(lugWidth * 1.25)} fitNote={size == 36 ? "Classic dress fit (wrists 14.5–17 cm)" : size == 40 ? "Balanced everyday fit (wrists 16–18.5 cm)" : "Bold sport presence (wrists 17.5 cm+)"} />

**Lug-to-lug distance** governs wrist comfort more than case diameter alone — lugs that overhang the wrist make even a thin watch wear large.

<card title="Interactive wristwatch proportions">
  <row>
    <button onPress={$set("size", 36)} tone={size == 36 ? "primary" : "neutral"}>36 mm</button>
    <button onPress={$set("size", 40)} tone={size == 40 ? "primary" : "neutral"}>40 mm</button>
    <button onPress={$set("size", 44)} tone={size == 44 ? "primary" : "neutral"}>44 mm</button>
  </row>
  <diagram label="Wristwatch case diameter, lug-to-lug, and lug width callouts" kind="shapes" width={340} height={220}>
    <rect x={160 - strapHalf} y={114 - lugHalf} w={strapHalf * 2} h={lugHalf * 2} tone="neutral" />
    <rect x={160 + caseR - 2} y={107} w={9} h={14} tone="neutral" />
    <circle x={160} y={114} r={caseR} tone="info" />
    <circle x={160} y={114} r={caseR - 9} tone="neutral" />
    <line x={160} y={114} x2={160} y2={114 - caseR + 22} tone="neutral" />
    <line x={160} y={114} x2={160 + caseR - 28} y2={114} tone="neutral" />
    <line x={160 - caseR} y={114} x2={160 + caseR} y2={114} tone="positive" />
    <label x={14} y={118} text={size + " mm"} tone="positive" />
    <line x={256} y={114 - lugHalf} x2={256} y2={114 + lugHalf} tone="warning" />
    <label x={264} y={118} text={lugToLug + " mm"} tone="warning" />
    <line x={160 - strapHalf} y={114 - lugHalf - 8} x2={160 + strapHalf} y2={114 - lugHalf - 8} tone="info" />
    <label x={130} y={18} text={lugWidth + " mm lug"} tone="info" />
  </diagram>
  <grid columns={4}>
    <metric label="Diameter" value={size} unit="mm" />
    <metric label="Lug-to-lug" value={lugToLug} unit="mm" />
    <metric label="Lug width" value={lugWidth} unit="mm" />
    <metric label="Thickness" value={fixed(thickness, 1)} unit="mm" />
  </grid>
  <badge text={fitNote} tone="info" />

| Dimension | Measured between | Why it matters |
| --- | --- | --- |
| Case diameter | 9 o'clock to 3 o'clock (excluding crown) | Visual dial footprint on the wrist |
| Lug-to-lug | Tip of upper lug to tip of lower lug | Determines whether lugs overhang the wrist |
| Lug width | Inside edges of the two lugs | Sets the exact replacement strap width |
| Case thickness | Caseback to top of crystal | Affects cuff clearance and balance |
</card>`,
  },

  sunset: {
    id: 'coastal-sunset',
    title: 'Coastal sunset simulator',
    prompt: 'Why does the sun set in different places on the coast?',
    chunk: 32,
    note: 'Scrub any day of the year to compute solar declination and sunset bearing (240°–300°) along the 38°N Pacific horizon.',
    source: `<state doy={172} decl={23.44 * sin((doy - 80) * 360 / 365)} bearing={270 + asin(clamp(sin(decl) / cos(38), -1, 1))} offset={bearing - 270} direction={285 <= bearing ? "West-Northwest" : bearing <= 255 ? "West-Southwest" : "Due West"} />

At 38°N on the Pacific coast, Earth's **23.4° axial tilt** shifts the sunset **60° along the horizon** between winter (240° WSW) and summer (300° WNW).

<card title="Coastal sunset bearing (38°N)">
  <diagram label="Coastal horizon sunset bearing" kind="horizon" values={{ azimuth: bearing, altitude: 2, from: 225, to: 315 }} width={320} height={164} unit="°" />
  <slider label="Day of year" bind="doy" min={1} max={365} step={1} />
  <row>
    <metric label="Date" value={day(doy)} />
    <metric label="Bearing" value={fixed(bearing, 1)} unit="°" tone="positive" />
    <metric label="From due West" value={(offset < 0 ? "" : "+") + fixed(offset, 1)} unit="°" />
  </row>
  <row>
    <badge text={direction} tone="info" />
    <button onPress={$set("doy", 80)}>Mar 21</button>
    <button onPress={$set("doy", 172)}>Jun 21</button>
    <button onPress={$set("doy", 265)}>Sep 22</button>
    <button onPress={$set("doy", 355)}>Dec 21</button>
  </row>
</card>`,
  },

  streamTimeline: {
    id: 'stream-timeline',
    title: 'Streaming while incomplete',
    prompt: 'Show what becomes interactive at each chunk of a live answer.',
    chunk: 26,
    note: 'Early state and sliders are usable at 25% streamed while later chunks append below and host actions wait for completion.',
    source: `<state stage={2} pct={stage * 25} />

<card title="Progressive stream checkpoints">
  <row>
    <button onPress={$set("stage", 1)} tone={stage == 1 ? "primary" : "neutral"}>25%</button>
    <button onPress={$set("stage", 2)} tone={stage == 2 ? "primary" : "neutral"}>50%</button>
    <button onPress={$set("stage", 3)} tone={stage == 3 ? "primary" : "neutral"}>75%</button>
    <button onPress={$set("stage", 4)} tone={stage == 4 ? "primary" : "neutral"}>100%</button>
  </row>
  <progress label="Tokens received" value={pct / 100} status={stage == 4 ? "done" : "running"} detail={pct + "% streamed — user controls already live"} />
  <timeline label="Compiler & runtime milestones" items={[
    { label: "Declare <state> & auto-close root", detail: "Surface opens on the first chunk; defaults enter local state.", time: "0.08 ms", status: "done" },
    { label: "Sliders & tabs interactive mid-stream", detail: "User changes write to user-owned state and survive later chunks.", time: "0.19 ms", status: stage >= 2 ? "done" : "running" },
    { label: "Async assets & tables patched by ID", detail: "onResolveAsset fires as each tag closes; unrelated nodes stay untouched.", time: "0.26 ms", status: stage >= 3 ? "done" : stage == 2 ? "running" : "waiting" },
    { label: "surface.completed enables host actions", detail: "Primary submit button unlocks only after stream completion.", time: "0.29 ms", status: stage == 4 ? "done" : stage == 3 ? "running" : "waiting" }
  ]} />
</card>`,
  },

  sandboxDemo: {
    id: 'sandbox-escape',
    title: 'Opt-in scriptless sandbox',
    prompt: 'Render a custom optical wavelength badge inside an isolated frame that inherits page tokens.',
    chunk: 30,
    note: 'Off by default (allowSandbox: false). When enabled, HTML renders in an inert iframe with sandbox="" and CSP default-src none while inheriting allowlisted --genui-* tokens.',
    source: `<sandbox label="Isolated spectrum card (no scripts, shared tokens)" height={124}>
  <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;border:1px solid var(--genui-line);border-radius:var(--genui-radius);background:var(--genui-sunken);">
    <div style="display:grid;gap:4px;">
      <strong style="font-size:14px;color:var(--genui-ink);">Opt-in scriptless iframe</strong>
      <span style="font-size:12px;color:var(--genui-ink-soft);">Inherits --genui-surface, --genui-ink, --genui-accent, and --genui-line under sandbox="" + CSP.</span>
    </div>
    <span style="flex:none;padding:6px 10px;border-radius:999px;background:var(--genui-accent);color:var(--genui-on-accent);font:600 12px/1 var(--genui-font-mono);">CSP locked</span>
  </div>
</sandbox>`,
  },

  pipeline: {
    id: 'launch-tasks',
    title: 'Launch checklist pipeline',
    prompt: 'Track our launch tasks as checkboxes with live completion count.',
    chunk: 24,
    note: 'Demonstrates the 3-stage pipeline: Model Output streams into ./compile, updates ./surface state, and renders coherent controls.',
    source: `<state qa={true} notes={false} done={(qa ? 1 : 0) + (notes ? 1 : 0)} />

### Launch tasks

<card title="Release checklist">
  <row>
    <metric label="Completed" value={done + "/2"} tone={done == 2 ? "positive" : "neutral"} />
    <badge text={done == 2 ? "Ready to ship" : "In progress"} tone={done == 2 ? "positive" : "info"} />
  </row>
  <progress label="Checklist progress" value={done / 2} status={done == 2 ? "done" : "running"} detail={done + " of 2 tasks complete"} />
  <checkbox label="QA pass" bind="qa" />
  <checkbox label="Draft notes" bind="notes" />
  <button action="publish_release" tone="primary" args={{ done: done }}>Publish v0.4.0</button>
</card>`,
  },
}
