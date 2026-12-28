---
name: Open GenUI Protocol
hero_archetype: H6-exploded-checkout
footer_archetype: F8-assembled-checkout
closing_device: sample-receipt
tokens:
  --light: '#b8e34a'
  --light-2: '#b8e34a'
  --light-at: '50% 60%'
  --light-2-at: '50% 60%'
  --plate: '#242720'
  --plate-face: '#353931'
  --plate-edge: '#10120f'
  --plate-shadow: 'rgba(0, 0, 0, 0.54)'
  --lime-ink: '#588000'
  --paper: '#ffffff'
  --paper-raised: '#f5f5f5'
  --ink: '#0e1a20'
  --ink-2: 'rgba(14, 26, 32, 0.72)'
  --ink-3: 'rgba(14, 26, 32, 0.62)'
  --rule: 'rgba(12, 16, 20, 0.08)'
  --rule-strong: 'rgba(14, 26, 32, 0.14)'
  --stage: '#050505'
  --stage-section: '#080808'
  --stage-raised: '#121212'
  --on-stage: '#fafafa'
  --on-stage-2: 'rgba(255, 255, 255, 0.82)'
  --on-stage-3: 'rgba(255, 255, 255, 0.6)'
  --stage-rule: 'rgba(255, 255, 255, 0.1)'
  --stage-rule-strong: 'rgba(255, 255, 255, 0.2)'
  --focus: '#1d4ed8'
  --focus-on-stage: '#fafafa'
  --font-sans: '"Instrument Sans", ui-sans-serif, system-ui, sans-serif'
  --font-mono: '"Fragment Mono", ui-monospace, monospace'
  --text-poster: 'clamp(2.75rem, 5.5vw, 4.5rem)'
  --text-section: 'clamp(2rem, 4.5vw, 3.75rem)'
  --text-value: 'clamp(1.0625rem, 1.5vw, 1.375rem)'
  --text-lead: '1.125rem'
  --text-body: '1rem'
  --text-meta: '0.875rem'
  --wrap: '1184px'
  --gutter: 'clamp(20px, 5vw, 64px)'
  --section: 'clamp(72px, 10vw, 152px)'
  --nav-h: '56px'
  --radius-control: '10px'
  --radius-code: '12px'
  --radius-frame: 'clamp(16px, 3vw, 32px)'
  --radius-frame-super: 'clamp(40px, 9vw, 128px)'
  --ease-out: 'cubic-bezier(0.16, 1, 0.3, 1)'
  --ease-in-out: 'cubic-bezier(0.65, 0, 0.35, 1)'
  --grain-paper: 'url("data:image/svg+xml,%3Csvg xmlns=''http://www.w3.org/2000/svg'' width=''200'' height=''200''%3E%3Cfilter id=''n'' x=''0'' y=''0'' width=''100%25'' height=''100%25''%3E%3CfeTurbulence type=''fractalNoise'' baseFrequency=''.7'' numOctaves=''2'' seed=''7'' stitchTiles=''stitch''/%3E%3CfeColorMatrix values=''0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .12 0 0 0 -.0495''/%3E%3C/filter%3E%3Crect width=''200'' height=''200'' filter=''url%28%23n%29''/%3E%3C/svg%3E")'
  --grain-stage: 'url("data:image/svg+xml,%3Csvg xmlns=''http://www.w3.org/2000/svg'' width=''200'' height=''200''%3E%3Cfilter id=''n'' x=''0'' y=''0'' width=''100%25'' height=''100%25''%3E%3CfeTurbulence type=''fractalNoise'' baseFrequency=''.7'' numOctaves=''2'' seed=''7'' stitchTiles=''stitch''/%3E%3CfeColorMatrix values=''0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .17 0 0 0 -.0765''/%3E%3C/filter%3E%3Crect width=''200'' height=''200'' filter=''url%28%23n%29''/%3E%3C/svg%3E")'
---
# A form that keeps your place

The first and last frames use an obsidian stage. The same checkout appears twice: first in separate layers, then as one receipt. Lime light marks the active field and the changing price. The paper between them uses neutral ink and a static grain, so instructions look distinct from the live interface.

- Keep the promo field square to the reader. Only the surrounding plates tilt. The label, real caret and selection belong to the mounted control. A pointer press on Start updates must not take focus.
- Use Instrument Sans for headings, controls and body text. Reserve Fragment Mono for patches, commands and revision numbers. Use tabular numerals so the price can change without shifting the form.
- Run the demo through the shipped session and DOM renderer. Keep the result above the patch on small screens. Show the error code and last accepted revision when the session rejects a batch.
- Present install, scope and contribution on the same paper. The comparison page shares that type, spacing and utility navigation. Keep keyboard outlines visible on both paper and dark stages.
- Replay only the sample checkout in the closing frame. The ledger lists accepted revisions. The receipt and clipboard must never use a visitor's text.
- Reduce the phone composition to the price, button and field. Respect reduced motion with no pinned cover, entrance or timed playback. Without JavaScript the sample, install instructions and project links remain visible.
