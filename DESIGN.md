---
name: Open GenUI Protocol
hero_archetype: still-point-band
footer_archetype: insertion-point-slit
closing_device: vertical-slit-of-light
tokens:
  --light: '#e6eefc'
  --light-shadow: 'rgba(0, 0, 0, 0.56)'
  --field-surface: '#f7faff'
  --field-edge: '#c7d6f2'
  --reject: '#9f1239'
  --reject-bg: '#fff1f2'
  --reject-line: 'rgba(159, 18, 57, 0.24)'
  --paper: '#ffffff'
  --paper-soft: '#f5f5f5'
  --ink: '#0e1a20'
  --ink-2: 'rgba(14, 26, 32, 0.72)'
  --ink-3: 'rgba(14, 26, 32, 0.66)'
  --rule: 'rgba(14, 26, 32, 0.08)'
  --rule-strong: 'rgba(14, 26, 32, 0.14)'
  --stage: '#080808'
  --stage-raised: '#161616'
  --on-stage: '#fafafa'
  --on-stage-2: 'rgba(255, 255, 255, 0.76)'
  --on-stage-3: 'rgba(255, 255, 255, 0.6)'
  --stage-rule: 'rgba(255, 255, 255, 0.1)'
  --stage-rule-strong: 'rgba(255, 255, 255, 0.24)'
  --focus: '#1d4ed8'
  --focus-on-stage: '#fafafa'
  --font-sans: '"Instrument Sans", ui-sans-serif, system-ui, sans-serif'
  --font-mono: '"Fragment Mono", ui-monospace, monospace'
  --text-hero: 'clamp(2.5rem, 5.6vw, 5.25rem)'
  --text-close: 'clamp(2.75rem, 8vw, 8rem)'
  --text-section: 'clamp(2rem, 4.5vw, 3.75rem)'
  --text-value: 'clamp(1.75rem, 3.2vw, 2.75rem)'
  --text-lead: '1.125rem'
  --text-body: '1rem'
  --text-meta: '0.875rem'
  --w-thought: '800px'
  --w-rows: '980px'
  --w-proof: '1040px'
  --w-wide: '1200px'
  --gutter: 'clamp(20px, 5vw, 64px)'
  --chapter: 'clamp(80px, 10vw, 144px)'
  --thought-gap: 'clamp(32px, 4vw, 56px)'
  --nav-h: 'max(56px, 3.5rem)'
  --radius-control: '10px'
  --radius-code: '12px'
  --radius-stage: 'clamp(14px, 1.8vw, 24px)'
  --ease-out: 'cubic-bezier(0.16, 1, 0.3, 1)'
  --ease-in-out: 'cubic-bezier(0.65, 0, 0.35, 1)'
  --grain-paper: 'url("data:image/svg+xml,%3Csvg xmlns=''http://www.w3.org/2000/svg'' width=''200'' height=''200''%3E%3Cfilter id=''n'' x=''0'' y=''0'' width=''100%25'' height=''100%25''%3E%3CfeTurbulence type=''fractalNoise'' baseFrequency=''.7'' numOctaves=''2'' seed=''7'' stitchTiles=''stitch''/%3E%3CfeColorMatrix values=''0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .12 0 0 0 -.0495''/%3E%3C/filter%3E%3Crect width=''200'' height=''200'' filter=''url%28%23n%29''/%3E%3C/svg%3E")'
  --grain-stage: 'url("data:image/svg+xml,%3Csvg xmlns=''http://www.w3.org/2000/svg'' width=''200'' height=''200''%3E%3Cfilter id=''n'' x=''0'' y=''0'' width=''100%25'' height=''100%25''%3E%3CfeTurbulence type=''fractalNoise'' baseFrequency=''.7'' numOctaves=''2'' seed=''7'' stitchTiles=''stitch''/%3E%3CfeColorMatrix values=''0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .17 0 0 0 -.0765''/%3E%3C/filter%3E%3Crect width=''200'' height=''200'' filter=''url%28%23n%29''/%3E%3C/svg%3E")'
---
# The still point

Every chapter is one centered thought with one wider proof under it. The page opens on an obsidian stage that stays still while its inner contents recede under white paper, moves through alternating white and soft paper chapters, and lifts off a black closing frame where the hero's insertion point has grown to wall scale.

## The six beats

| Beat | Ground | What it shows | Why |
| --- | --- | --- | --- |
| Hero (`still-point-band`) | Black (`#080808`) | One level horizontal checkout line inside a narrow band of cool light (`#e6eefc`), anchored by a single real editable promo code field beside a live changing total. No exploded plates or enclosing card. | The product keeps one field steady while values change around it, so the opening holds a single calm plane instead of flying layers apart. |
| Story (`#story`) | White (`#ffffff`) | Three pinned states: Draft typed, Update arrives, Draft still there. Static markup with no inputs; the promo code field and cursor stay at the exact same position in all three states. | Keeping the field locked across the wipe proves the update targets only the price node. |
| Demo (`#demo`) | Soft (`#f5f5f5`) | Four choices (`price`, `field`, `bad`, `move`) above a white paper frame holding the live mounted checkout beside the exact JSON patch and outcome. | Visitors edit the real field and send updates, including an invalid batch that shows the rejection next to the untouched last valid total. |
| Start (`#start`) | White (`#ffffff`) | One centered step stack: install the pinned GitHub tarball, save `index.html` from the README, and serve the folder locally. | There is one primary browser route, so a single vertical stack avoids inventing a second column. |
| Facts (`#compatibility`) | Soft (`#f5f5f5`) | Four hairline-separated facts (value before label), the source test line, one limit sentence, links to docs and tools, and `#contribute` with a closed "Verify from source" disclosure. | Decision facts and limits stay side by side and easy to verify. |
| Last frame (`insertion-point-slit`) | Black (`#080808`) | A monumental vertical slit of cool light aligned with the end of the static sample `SUMMER` field. Old sample totals recede on the right; the lower obsidian region stays quiet for the closing line and copy action. | Reverses the hero's scale from a horizontal line to the vertical insertion point itself, using sample values only. |

## Rules

- Keep every raw color in the `:root` block of `site/styles.css`. `site/check.mjs` verifies that this frontmatter matches `:root` entry for entry.
- Reserve `--light` (`#e6eefc`) for the hero band and the footer slit. Middle chapters stay on neutral paper and ink, using `--reject` only when the session rejects a batch in the demo.
- Never replace the mounted input node or call `.focus()` in script. Pressing **Start sample updates** or a demo tab with a pointer preserves existing input focus with `preventDefault` on `pointerdown`.
- Use Instrument Sans at normal width (500 display, 400 section titles) for headings and UI, and Fragment Mono (with ligatures disabled) for patches, commands and revision labels. Use tabular numerals so changing totals never shift the layout.
- Replay only the static sample checkout in the closing frame and clipboard example. Neither `#footer` nor `#footer-run` ever reads text typed by a visitor.
- Keep `data-theme="light"` on `<html>`. Respect `prefers-reduced-motion`, `prefers-contrast: more`, `forced-colors: active` and JavaScript-off viewing: every chapter and story state remains visible without scroll pinning.
