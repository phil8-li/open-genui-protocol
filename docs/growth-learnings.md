# Growth Learnings — Open GenUI Protocol

Marketing-only growth operating log for the Open GenUI Protocol landing site (`https://phil8-li.github.io/open-genui-protocol/`).
This document is never published to GitHub Pages or bundled into `@phil8-li/open-genui-protocol`.

---

## 1. Funnel Math & Source of Truth

| Stage | Metric | Exact Formula (Numerator / Denominator) | Source of Truth |
| --- | --- | --- | --- |
| Acquisition | Traffic by channel | Unique pageviews segmented by `source:<val>`, `campaign:<val>`, and preserved `utm_source` / `utm_medium` / `utm_campaign` / `utm_content` | GoatCounter |
| Intent | Deep reading & demo engagement | `engaged:30s / visits`, `scroll:50 / visits`, `demo:interaction / visits` | GoatCounter |
| Activation (Primary) | Developer setup & package activation | `(copy:install-commands + copy:clone-commands + copy:test-commands + download:tarball + download:zip + download:dmg) / visits` | GoatCounter |
| Activation (Secondary) | Code & docs exploration | `(click:github-repo + click:compare + click:docs + click:releases) / visits` | GoatCounter |
| Downstream Proof | Organic adoption | GitHub repo unique visitors, referring sites, git clones, stars, and release downloads | GitHub Insights / Releases |
| Search Visibility | Organic search discovery | Queries, impressions, clicks, and CTR for `https://phil8-li.github.io/open-genui-protocol/` | Google Search Console |

**Tracked event contract (`site/track.js`)**:
- First-touch: `source:<clean_source>`, `campaign:<clean_campaign>`
- Primary conversions: `copy:install-commands`, `copy:clone-commands`, `copy:test-commands`, `copy:snippet`, `download:tarball`, `download:zip`, `download:dmg`
- Secondary exploration: `click:github-repo`, `click:releases`, `click:compare`, `click:docs`
- Engagement: `demo:interaction` (`#sample`, `#demo`, `.footer-stage`), `scroll:50`, `scroll:90`, `engaged:30s`

---

## 2. Standardized UTM Link Matrix

Base landing URL: `https://phil8-li.github.io/open-genui-protocol/`
Keep GoatCounter **"ignore query strings" OFF** so `window.goatcounter.path` retains the four standard UTM keys.

| Channel | `utm_source` | `utm_medium` | Ready-to-Use URL |
| --- | --- | --- | --- |
| X (Twitter) | `x` | `social` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=x&utm_medium=social&utm_campaign=ogp-launch-v1&utm_content=post-01` |
| LinkedIn | `linkedin` | `social` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=linkedin&utm_medium=social&utm_campaign=ogp-launch-v1&utm_content=post-01` |
| Hacker News | `hn` | `community` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=hn&utm_medium=community&utm_campaign=ogp-launch-v1&utm_content=show-hn` |
| Reddit | `reddit` | `community` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=reddit&utm_medium=community&utm_campaign=ogp-launch-v1&utm_content=typescript-post` |
| Ruanyifeng Weekly | `ruanyifeng` | `newsletter` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=ruanyifeng&utm_medium=newsletter&utm_campaign=ogp-launch-v1&utm_content=weekly-issue` |
| GitHub README | `github_readme` | `referral` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=github_readme&utm_medium=referral&utm_campaign=ogp-launch-v1&utm_content=readme-hero` |
| Directories / Awesome lists | `directory` | `referral` | `https://phil8-li.github.io/open-genui-protocol/?utm_source=directory&utm_medium=referral&utm_campaign=ogp-launch-v1&utm_content=listing-01` |

---

## 3. Hard Judgment Rules

1. **Boldness bar (`>= 20%` relative lift)**: Only prioritize conversion experiments expected to deliver at least **+20% relative activation lift** (or unblock measurable distribution/indexing). Skip cosmetic micro-tweaks.
2. **One hypothesis per PR**: Isolate each change to a single measurable hypothesis so wins and regressions stay attributable.
3. **Honest sample-size gate**: Wait at least **7 full days** AND at least **100 visits** (or **30 conversion events**) before calling `KEEP` or `REVERT`. Below threshold, record `EARLY SIGNAL` and focus on objective UX/friction fixes.
4. **Zero-fabrication rule**: Never invent numbers, extrapolate tiny samples, or report unverified metrics.
5. **Non-negotiable product & quality firewall**:
   - **Zero runtime analytics**: Never add tracking or telemetry to `src/`, `dist/`, `example.mjs`, `fixtures/`, or `package.json#files`.
   - **Performance & AEO gates**: Every PR must keep `site/track.js` < 2,900 B (< 3 KB), pass `node site/check.mjs --only static` (Core <= 160 KiB, Pages artifact <= 1024 KiB), `node site/aeo-gen.mjs --check`, `node site/aeo-audit.mjs`, and `node site/track-smoke.mjs`.

---

## 4. Experiment Ledger

| ID | Date | Lane (A:Conversion / B:Dist-AEO) | Channel/UTM | Hypothesis | Predicted Lift | PR URL | Target Metric | Window | Baseline | Result | Delta | Prediction Accuracy | Verdict (KEEP / REVERT / INCONCLUSIVE / EARLY SIGNAL) | Distilled Rule |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| EXP-001 | 2026-12-24 | B:Dist-AEO | All (`source:*`, `campaign:*`) | Ship cookieless `site/track.js` (safe no-op until owner sets site code), multi-size `site/favicon.ico` (16/32/48), and generator-backed `site/llms-full.txt` to enable funnel measurement and single-file LLM ingestion with zero first-view JS bloat | Measurement baseline + full-doc AEO surface | Pending PR (`feat/cookieless-tracking-growth`) | Activation rate & Search/AI citations | PENDING OWNER GOATCOUNTER CODE | — | — | — | — | PENDING OWNER GOATCOUNTER CODE | Defer `track.js` after `load` via dynamic import so Core budget stays untouched; never publish `entity.json` or smoke scripts |

---

## 5. Proven Rules, Do Not Repeat & Initial ICE-Ranked Experiment Queue

### Proven Rules
- *(Baseline guardrail)* Post-`load` dynamic import of `site/track.js` keeps Core first-view JS/CSS under budget while preserving zero-cookie, DNT-respecting attribution.
- *(Baseline guardrail)* Single-source `site/aeo-gen.mjs` keeps `index.html`, `compare/index.html`, `llms.txt`, `llms-full.txt`, and `sitemap.xml` synchronized without manual drift.

### Do Not Repeat
- Do not add runtime telemetry to `src/` or `dist/` (violates zero-dependency library trust boundary).
- Do not modify root `index.html` (local demo stub) when iterating on the GitHub Pages landing site under `site/`.
- Do not publish `site/entity.json`, `site/track-smoke.mjs`, or `docs/growth-learnings.md` into the staged Pages artifact.

### Initial ICE-Ranked Experiment Queue (Top 5 Repo-Specific Hypotheses)

Scored on **Impact (1–10) × Confidence (1–10) × Ease (1–10)**, each targeting `>= 20%` relative activation lift:

| Rank | ID | Lane | Hypothesis | Target Metric | Impact | Confidence | Ease | ICE Score |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | QUEUE-01 | A:Conversion | Add a one-click copyable `npm install` command card (alongside the source-clone card) in `#start` and surface a quick "Install in 10s" jump link inside `#demo` right after a user triggers a rejected batch or price stream, capturing high-intent studio users who currently have to scroll past `#facts` to copy commands. | `(copy:install-commands + copy:clone-commands) / visits` | 9 | 8 | 9 | **648** |
| 2 | QUEUE-02 | A:Conversion | Add a prominent "React vs DOM vs Headless" quick-snippet switcher inside `#start` with dedicated copy buttons so React engineers immediately see `@phil8-li/open-genui-protocol/react` alongside flat DOM usage instead of assuming the library is vanilla-DOM only. | `copy:install-commands / demo:interaction` | 8 | 8 | 8 | **512** |
| 3 | QUEUE-03 | A:Conversion | Add an inline "Before vs After: Full Redraw loses your promo code" toggle inside the hero `#sample` checkout so first-time visitors immediately experience the failure mode (`demo:interaction`) before scrolling, raising `demo:interaction / visits` and downstream command copies. | `demo:interaction / visits` & activation rate | 9 | 7 | 7 | **441** |
| 4 | QUEUE-04 | B:Dist-AEO | Add a direct top-level comparison callout linking to `./compare/` right below the hero checkout and add concrete benchmark/code snippets to `compare/index.html` answering "Open GenUI Protocol vs A2UI / Vercel AI SDK RSC / custom React state", capturing comparison-intent organic search traffic. | `click:compare / visits` & organic clicks | 8 | 7 | 7 | **392** |
| 5 | QUEUE-05 | A:Conversion | Add a sticky "Copy setup prompt for your coding agent" action referencing `./setup.md` and `./llms-full.txt` inside `#start` so agent-driven developers convert in one click without manually constructing a prompt. | `(copy:install-commands + click:docs) / visits` | 7 | 7 | 8 | **392** |

---

## 6. Reusable Cross-Project Growth Playbook, Weekly Cycle & Owner Checklist

### Reusable Cross-Project Growth Playbook
- **Firewall first**: Landing pages measure marketing funnels only; MIT packages stay 100% telemetry-free.
- **Interactive proof before install**: Let developers trigger the real library invariant (here: keyed focus preservation + atomic rollback) before asking them to copy an install command.
- **Generator-backed AEO**: Emit `llms.txt`, `llms-full.txt`, `index.md`, `setup.md`, `compare/`, `robots.txt`, and `sitemap.xml` from one `entity.json` source and enforce parity in CI.
- **UTM discipline**: Always tag outbound social, newsletter, and directory links using the Section 2 matrix so every channel's activation efficiency is measurable.

### Autonomous Weekly Growth Cycle (7 Steps)
1. **Read the log**: Review Sections 3–5 of `docs/growth-learnings.md` to avoid repeating failed tests.
2. **Pull fresh exports (stop if missing)**: Export last 7–14 days from GoatCounter, GitHub Traffic/Releases, and Search Console; stop and report if GoatCounter is not yet configured or data is missing.
3. **Score Prediction Accuracy & update verdicts**: Fill `Baseline`, `Result`, `Delta`, `Prediction Accuracy`, and `Verdict` (`KEEP` / `REVERT` / `INCONCLUSIVE` / `EARLY SIGNAL`) for active rows in Section 4.
4. **Diagnose the #1 funnel leak**: Compare `visits -> demo:interaction -> engaged:30s -> copy/download activation -> GitHub clones/stars` to locate the steepest drop-off.
5. **Rank top 3 ICE hypotheses**: Re-score candidate fixes from Section 5 against the #1 leak (`>= 20%` relative lift target).
6. **Execute #1 as a single-hypothesis draft PR**: Implement cleanly on a feature branch, run the full static, AEO, unit test, and `track-smoke.mjs` gates, and open a draft PR.
7. **Output a numbers-first brief**: Report exact channel visits, intent rates, primary activation rate, verdict updates, and the single proposed experiment.

### Manual Owner Setup Checklist
- [ ] **GoatCounter activation**: Create a GoatCounter site for `open-genui-protocol` (or shared portfolio site), set `export const GOATCOUNTER_SITE_CODE = "<your-code>"` in `site/track.js`, and set **"ignore query strings" to OFF** in GoatCounter site settings so UTM parameters are recorded. *(Privacy transparency: first-party `site/track.js` sets zero cookies, reads/writes zero Web Storage, and stays 100% network-, listener-, and storage-free while `GOATCOUNTER_SITE_CODE === ""`. Once enabled, upstream `gc.zgo.at/count.js` sends standard GoatCounter cookieless telemetry — including referrer, screen width, query string, and checks `localStorage.skipgc` for owner opt-out — strictly on the marketing landing site, never inside the library runtime.)*
- [ ] **GitHub Social Preview**: Upload `site/og.jpg` (1200×630) in GitHub repository **Settings -> General -> Social preview**.
- [ ] **Google Search Console**: Add a `google-site-verification` meta tag (or DNS verification) for `https://phil8-li.github.io/open-genui-protocol/` and submit `https://phil8-li.github.io/open-genui-protocol/sitemap.xml`.
