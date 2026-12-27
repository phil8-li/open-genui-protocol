// Powers every live Open GenUI Protocol v0.4.0 showcase on the editorial landing page.
// Every demo compiles and renders live through ./dist/compile.js, ./dist/surface.js, ./dist/dom.js, and ./dist/theme.js.
import { createStreamCompiler } from './dist/compile.js';
import { createSurfaceSession } from './dist/surface.js';
import { mountSurface } from './dist/dom.js';
import { installGenUITheme } from './dist/theme.js';
import { examples } from './examples.js';

const $ = selector => document.querySelector(selector);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

installGenUITheme(document);

function splitBlocks(source) {
  const lines = source.split('\n');
  const stateLines = [];
  const mdLines = [];
  const jsxLines = [];
  let mode = 'state';
  for (const line of lines) {
    const trimmed = line.trim();
    if (mode === 'state' && (trimmed.startsWith('<state') || (!trimmed && stateLines.length === 0))) {
      stateLines.push(line);
      if (trimmed.endsWith('/>')) mode = 'markdown';
      continue;
    }
    if (mode !== 'jsx' && /^<(?:card|row|grid|tabs|slider|stepper|metric|badge|button|checkbox|diagram|timeline|sandbox|diff|progress|table)\b/.test(trimmed)) {
      mode = 'jsx';
    }
    if (mode === 'jsx') jsxLines.push(line);
    else mdLines.push(line);
  }
  return {
    state: stateLines.join('\n').trim(),
    markdown: mdLines.join('\n').trim(),
    jsx: jsxLines.join('\n').trim(),
  };
}

function renderBlocks(container, text) {
  const parts = splitBlocks(text);
  for (const kind of ['state', 'markdown', 'jsx']) {
    const pre = container.querySelector(`[data-block="${kind}"] pre`);
    const wrap = container.querySelector(`[data-block="${kind}"]`);
    if (!pre || !wrap) continue;
    pre.textContent = parts[kind];
    wrap.hidden = !parts[kind];
  }
}

function createActionResponder(prefix) {
  return request => {
    const args = request.args && typeof request.args === 'object' ? request.args : {};
    if (request.name === 'share_split') {
      return {
        status: 'succeeded',
        message: `Split ready locally: ${args.people ?? '?'} guests, ${args.nights ?? '?'} nights ($${args.each ?? '?'} each).`,
      };
    }
    if (request.name === 'publish_release') {
      return {
        status: 'succeeded',
        message: Number(args.done) >= 2
          ? 'Release gate checked locally (2/2 tasks complete).'
          : `Checked locally: ${args.done ?? 0}/2 tasks complete.`,
      };
    }
    return { status: 'succeeded', message: `${prefix}: ${request.name} handled locally.` };
  };
}

function mountStatic(target, surfaceId, source, options = {}) {
  if (!target) return null;
  target.replaceChildren();
  const session = createSurfaceSession({ onAction: createActionResponder(surfaceId) });
  const compiler = createStreamCompiler({ surfaceId });
  compiler.pipe(session);
  const mounted = mountSurface(target, session, surfaceId, { allowSandbox: Boolean(options.allowSandbox) });
  compiler.write(source);
  compiler.end();
  return {
    session,
    compiler,
    mounted,
    dispose() {
      compiler.dispose();
      mounted.dispose();
      session.dispose();
    },
  };
}

function initHeroStage() {
  const stage = $('#hero-compiler');
  if (!stage) return;
  const sourceWrap = $('#hero-source');
  const live = $('#hero-live');
  const meta = $('#hero-meta');
  const done = $('#hero-done');
  const structureBtn = $('#hero-structure');
  const replayBtn = $('#hero-replay');
  const ex = examples.hero;
  let timer = 0;
  let active = null;

  function teardown() {
    clearInterval(timer);
    timer = 0;
    if (active) {
      active.compiler.dispose();
      active.mounted.dispose();
      active.session.dispose();
      active = null;
    }
  }

  function updateMeta(session, compiler, opCount) {
    const view = session.surface(ex.id);
    const info = view?.info();
    const rev = info ? info.revision : 0;
    const status = info ? info.status : 'streaming';
    const diags = compiler.diagnostics().length;
    meta.textContent = `rev #${rev} · ${opCount} ops · ${diags} diagnostics · ${status}`;
  }

  function runStream(animate, announce = false) {
    teardown();
    live.replaceChildren();
    done.textContent = '';
    const session = createSurfaceSession({ onAction: createActionResponder(ex.id) });
    const compiler = createStreamCompiler({ surfaceId: ex.id });
    compiler.pipe(session);
    const mounted = mountSurface(live, session, ex.id);
    active = { session, compiler, mounted };
    let ops = 0;
    const countOps = step => {
      for (const ev of step.events) {
        if (ev.type === 'surface.updated') ops += ev.data.patch.length;
        else ops += 1;
      }
    };

    if (!animate) {
      countOps(compiler.write(ex.source));
      countOps(compiler.end());
      renderBlocks(sourceWrap, ex.source);
      updateMeta(session, compiler, ops);
      return;
    }

    let cursor = 0;
    const stepSize = ex.chunk ?? 26;
    renderBlocks(sourceWrap, '');
    const tick = () => {
      if (cursor >= ex.source.length) {
        clearInterval(timer);
        timer = 0;
        countOps(compiler.end());
        renderBlocks(sourceWrap, ex.source);
        updateMeta(session, compiler, ops);
        // The counters change with each chunk. A screen reader hears the end only.
        if (announce) done.textContent = 'The answer is complete.';
        return;
      }
      const next = Math.min(ex.source.length, cursor + stepSize);
      const chunk = ex.source.slice(cursor, next);
      cursor = next;
      countOps(compiler.write(chunk));
      renderBlocks(sourceWrap, ex.source.slice(0, cursor));
      updateMeta(session, compiler, ops);
    };
    tick();
    timer = setInterval(tick, 38);
  }

  if (structureBtn) {
    structureBtn.onclick = () => {
      const next = structureBtn.getAttribute('aria-pressed') !== 'true';
      structureBtn.setAttribute('aria-pressed', String(next));
      stage.classList.toggle('structure-on', next);
    };
  }
  if (replayBtn) {
    replayBtn.onclick = () => runStream(true, true);
  }

  runStream(!reduced.matches);
}

function initShowcases() {
  for (const ex of examples.showcase) {
    const card = document.querySelector(`[data-showcase="${ex.id}"]`);
    if (!card) continue;
    const target = card.querySelector('.showcase-mount');
    const sourcePre = card.querySelector('.showcase-source pre');
    if (sourcePre) sourcePre.textContent = ex.source;
    mountStatic(target, ex.id, ex.source);
  }
}

function initWeatherComparison() {
  const beforeHost = $('#weather-before');
  if (beforeHost) {
    beforeHost.replaceChildren();
    examples.weather.before.forEach((src, index) => {
      const slot = document.createElement('div');
      slot.className = 'genui-stage';
      beforeHost.append(slot);
      mountStatic(slot, `weather-before-${index}`, src);
    });
  }
  const afterHost = $('#weather-after');
  if (afterHost) mountStatic(afterHost, examples.weather.after.id, examples.weather.after.source);
}

function initBakeSale() {
  const live = $('#bake-sale-live');
  const sourceWrap = $('#bake-sale-source');
  const stateOut = $('#bake-sale-state');
  const toggleBtn = $('#bake-sale-structure');
  const split = $('#bake-sale-split');
  if (!live || !sourceWrap) return;

  renderBlocks(sourceWrap, examples.bakeSale.source);
  const handle = mountStatic(live, examples.bakeSale.id, examples.bakeSale.source);
  const syncState = () => {
    const st = handle?.session.getState(examples.bakeSale.id) ?? {};
    const cookies = Number(st.cookies ?? 10);
    const price = Number(st.price ?? 2);
    if (stateOut) {
      stateOut.textContent = `state: { cookies: ${cookies}, price: ${price}, raised: ${cookies * price} }`;
    }
  };
  syncState();
  handle?.session.subscribe(syncState);

  if (toggleBtn && split) {
    toggleBtn.onclick = () => {
      const next = toggleBtn.getAttribute('aria-pressed') !== 'true';
      toggleBtn.setAttribute('aria-pressed', String(next));
      split.classList.toggle('structure-on', next);
    };
  }
}

function initDeepExamples() {
  mountStatic($('#wristwatch-live'), examples.wristwatch.id, examples.wristwatch.source);
  mountStatic($('#sunset-live'), examples.sunset.id, examples.sunset.source);
}

/** A real stream that stops where the reader wants. Each button writes the next characters to the same compiler. */
function initIncompleteStream() {
  const live = $('#stream-live');
  const sourcePre = $('#stream-source');
  const status = $('#stream-status');
  const nextBtn = $('#stream-next');
  const restBtn = $('#stream-rest');
  const againBtn = $('#stream-again');
  if (!live || !sourcePre || !status) return;
  const ex = examples.streaming;
  const chunks = ex.source.match(new RegExp(`[^]{1,${ex.chunk}}`, 'g'));
  let run = null;

  function report() {
    const { session, compiler, sent } = run;
    const text = chunks.slice(0, sent).join('');
    const open = text.lastIndexOf('<') > text.lastIndexOf('>') ? ` · inside ${text.slice(text.lastIndexOf('<')).split(/\s/)[0]}` : '';
    sourcePre.textContent = text;
    status.textContent = `chunk ${sent} of ${chunks.length}${open} · ${session.surface(ex.id)?.size ?? 0} nodes · ${compiler.diagnostics().length} diagnostics · ${session.surface(ex.id)?.info().status}`;
    // The button that has the focus stays usable, so the focus does not get lost.
    for (const button of [nextBtn, restBtn]) button.setAttribute('aria-disabled', String(sent === chunks.length));
  }
  function send(count) {
    const to = Math.min(run.sent + count, chunks.length);
    if (to === run.sent) return;
    for (const chunk of chunks.slice(run.sent, to)) run.compiler.write(chunk);
    run.sent = to;
    if (to === chunks.length) run.compiler.end();
    report();
  }
  function start() {
    if (run) {
      run.compiler.dispose();
      run.mounted.dispose();
      run.session.dispose();
    }
    live.replaceChildren();
    const session = createSurfaceSession({ onAction: createActionResponder(ex.id) });
    const compiler = createStreamCompiler({ surfaceId: ex.id });
    compiler.pipe(session);
    run = { session, compiler, mounted: mountSurface(live, session, ex.id), sent: 0 };
    send(ex.start);
  }

  nextBtn.onclick = () => send(1);
  restBtn.onclick = () => send(chunks.length);
  againBtn.onclick = start;
  start();
}

function initSandboxEscape() {
  const host = $('#sandbox-live');
  const toggle = $('#sandbox-toggle');
  const status = $('#sandbox-status');
  const sourcePre = $('#sandbox-source');
  if (!host) return;
  if (sourcePre) sourcePre.textContent = examples.sandboxDemo.source;

  let enabled = true;
  let handle = null;

  const render = () => {
    handle?.dispose();
    handle = mountStatic(host, examples.sandboxDemo.id, examples.sandboxDemo.source, { allowSandbox: enabled });
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(enabled));
      toggle.textContent = enabled ? 'allowSandbox: true (click to lock)' : 'allowSandbox: false (click to opt in)';
    }
    if (status) {
      status.textContent = enabled
        ? 'Opt-in active: rendered inside <iframe sandbox="" inert> with CSP default-src none and allowlisted --genui-* tokens.'
        : 'Default posture: allowSandbox is false, so untrusted HTML renders only a safe refusal caption.';
    }
  };

  if (toggle) {
    toggle.onclick = () => {
      enabled = !enabled;
      render();
    };
  }

  render();
}

function initPipelineDemo() {
  const live = $('#pipeline-live');
  const sourcePre = $('#pipeline-source');
  const logEl = $('#pipeline-log');
  const replayBtn = $('#pipeline-replay');
  const done = $('#pipeline-done');
  if (!live || !sourcePre || !logEl) return;

  const ex = examples.pipeline;
  let timer = 0;
  let active = null;

  function teardown() {
    clearInterval(timer);
    timer = 0;
    if (active) {
      active.compiler.dispose();
      active.mounted.dispose();
      active.session.dispose();
      active = null;
    }
  }

  function formatEvent(ev) {
    if (ev.type === 'surface.started') return `surface.started rev#${ev.data.revision} (${ev.data.root.children.length} root nodes)`;
    if (ev.type === 'surface.updated') return `surface.updated rev#${ev.data.baseRevision}->#${ev.data.nextRevision} (${ev.data.patch.length} op${ev.data.patch.length === 1 ? '' : 's'})`;
    return `${ev.type} rev#${ev.data.revision}`;
  }

  function run(animate) {
    teardown();
    live.replaceChildren();
    const session = createSurfaceSession({ onAction: createActionResponder(ex.id) });
    const compiler = createStreamCompiler({ surfaceId: ex.id });
    compiler.pipe(session);
    const mounted = mountSurface(live, session, ex.id);
    active = { session, compiler, mounted };
    done.textContent = '';
    const lines = [];
    const record = step => {
      for (const ev of step.events) lines.push(formatEvent(ev));
      logEl.textContent = lines.slice(-7).join('\n');
    };

    if (!animate) {
      sourcePre.textContent = ex.source;
      record(compiler.write(ex.source));
      record(compiler.end());
      return;
    }

    let cursor = 0;
    const stepSize = ex.chunk ?? 24;
    sourcePre.textContent = '';
    logEl.textContent = 'streaming…';
    const tick = () => {
      if (cursor >= ex.source.length) {
        clearInterval(timer);
        timer = 0;
        sourcePre.textContent = ex.source;
        record(compiler.end());
        done.textContent = 'The checklist is complete.';
        return;
      }
      const next = Math.min(ex.source.length, cursor + stepSize);
      const chunk = ex.source.slice(cursor, next);
      cursor = next;
      sourcePre.textContent = ex.source.slice(0, cursor);
      record(compiler.write(chunk));
    };
    tick();
    timer = setInterval(tick, 40);
  }

  if (replayBtn) replayBtn.onclick = () => run(true);
  run(false);
}

initHeroStage();
initShowcases();
initWeatherComparison();
initBakeSale();
initDeepExamples();
initIncompleteStream();
initSandboxEscape();
initPipelineDemo();
document.documentElement.classList.add('v04-ready');
