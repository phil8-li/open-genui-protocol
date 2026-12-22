import {
  apply, createDraftScope, createTreeSession, decodeSurfaceEventBatch,
  encodeSurfaceEventBatch, GENUI_STREAM_MAX_EVENT_BYTES, renderKeyed,
  renderText, replay, SurfaceError,
} from './dist/index.js';
import { patchTree } from './dist/tree.js';

const $ = selector => document.querySelector(selector);
const prices = [149, 145, 136, 132, 128, 115, 119, 108, 124];
const surfaceId = 'checkout';
function price(revision) {
  return { id: 'price', type: 'text', text: `$${prices[revision % prices.length]}.00` };
}
function start(revision = 0) {
  const children = [
    { id: 'product', type: 'heading', text: 'Studio headphones' },
    price(revision),
    { id: 'promo', type: 'field', label: 'Promo code', placeholder: 'Type a code here' },
    { id: 'confirm', type: 'button', text: 'Confirm order' },
  ];
  return { type: 'surface.started', data: { surfaceId, revision, root: { children } } };
}
function update(baseRevision, transition = 'none') {
  const nextRevision = baseRevision + 1;
  const patch = [{ op: 'replace', nodeId: 'price', node: price(nextRevision), transition }];
  return { type: 'surface.updated', data: { surfaceId, baseRevision, nextRevision, patch } };
}
function terminal(revision, status) {
  const data = { surfaceId, revision };
  if (status === 'failed') data.error = { code: 'expired', message: 'Price expired. Order disabled.' };
  return { type: `surface.${status}`, data };
}

// The keyed renderer consumes flat items. Mirror the same price operations into
// a nested tree so the shared and copied references can be inspected directly.
function sessionFor(state) {
  const [product, total, promo, confirm] = state.items;
  return createTreeSession({ id: state.id, children: [
    { id: 'item', type: 'group', children: [product, total] }, promo, confirm,
  ] });
}
function diff(previous, current) {
  const rows = [];
  function visit(node, old, depth) {
    const kind = !old ? 'initial' : node === old ? 'shared' : node.children ? 'path-copied' : 'replaced';
    rows.push({ id: node.id, kind, depth });
    node.children?.forEach((child, i) => visit(child, old?.children[i], depth + 1));
  }
  visit(current, previous, 0);
  return rows;
}
function timeline(events) {
  const wire = encodeSurfaceEventBatch(events);
  const { snapshots } = replay(decodeSurfaceEventBatch(wire));
  const session = sessionFor(snapshots[0]);
  let last;
  const frames = events.map((event, i) => {
    if (event.type === 'surface.updated') session.apply(event.data.patch);
    const tree = session.snapshot();
    const frame = { state: snapshots[i], changes: diff(last, tree) };
    last = tree;
    return frame;
  });
  return { frames, session, bytes: new TextEncoder().encode(wire).length };
}
function paintRange(input) {
  input.style.setProperty('--progress', `${100 * input.valueAsNumber / Number(input.max || 1)}%`);
}

// Orthographic drawing of the session. Coordinates, symbols and IDs are local
// constants; user drafts never enter SVG or markup.
function draw(container, frame) {
  const prefix = container.id;
  const art = container.querySelector('.art');
  const positions = [
    ['checkout', 256, 43, 'M-12-6h24v12h-24z M-12-1h24'],
    ['item', 130, 114, 'M-12-5h24v10h-24z M-5-5v10'],
    ['confirm', 382, 114, 'M-10 0l7 5L11-6'],
    ['promo', 256, 187, 'M-10 0h20 M-5-5v10 M5-5v10'],
    ['product', 64, 220, 'M-9 5V0a9 6 0 0 1 18 0v5 M-5 2v4 M5 2v4'],
    ['price', 382, 235, 'M9-5H-5Q-16-5-6 0L6 1Q16 6 4 6H-9 M0-8V9'],
  ];
  if (!art.firstChild) {
    art.innerHTML = `<svg viewBox="0 0 512 310" aria-hidden="true">
      <defs>
        <linearGradient id="${prefix}-side" x2="1" y2=".25"><stop stop-color="var(--accent)"/><stop offset=".48" stop-color="var(--ice)"/><stop offset=".52" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent-text)"/></linearGradient>
        <linearGradient id="${prefix}-face" x2=".85" y2="1"><stop stop-color="var(--ice)"/><stop offset="1" stop-color="var(--accent)"/></linearGradient>
        <g id="${prefix}-slab" stroke="var(--surface)" stroke-width="1.2" stroke-linejoin="round">
          <path d="M-41 0v12l41 23 41-23V0L0 23Z" fill="url(#${prefix}-side)"/>
          <path d="M-41 0 0-23 41 0 0 23Z" fill="url(#${prefix}-face)"/>
          <path d="M-34 0 0-19 34 0 0 19Z" fill="none" opacity=".45"/>
        </g>
      </defs>
      <g fill="none" stroke-linejoin="round">
        <path d="M256 55 382 126M256 55v144M130 126l-66 38v68" stroke="var(--accent)" stroke-width="2" stroke-dasharray="4 5" opacity=".6"/>
        <path class="route" d="M256 55 130 126v60l124 82h128v-21" stroke="var(--accent)" stroke-width="3"/>
      </g>
      ${positions.map(([id,x,y,path]) => `<g data-key="${id}" transform="translate(${x} ${y})">
        <g class="block"><use href="#${prefix}-slab" y="9" opacity=".35"/><use href="#${prefix}-slab"/>
        <path d="${path}" stroke="var(--surface)" stroke-width="2.6" fill="none" stroke-linejoin="round" stroke-linecap="round"/></g>
        <text x="${id === 'item' ? 54 : 0}" y="${id === 'checkout' ? -31 : id === 'item' ? 38 : 61}" text-anchor="middle">${id}</text></g>`).join('')}
    </svg>`;
  }
  for (const { id, kind } of frame.changes) {
    const node = art.querySelector(`[data-key="${id}"]`);
    node.dataset.kind = kind;
    if (id === 'price') node.querySelector('text').textContent = frame.state.items[1].text;
  }
  art.setAttribute('role', 'img');
  art.setAttribute('aria-label', frame.changes.map(row => `${row.id}: ${row.kind}`).join(', '));
}

function checkout(container) {
  const find = selector => container.querySelector(selector);
  const studio = container.id === 'studio';
  const mount = find('.mount');
  const feedback = find('.feedback');
  const slider = find('input[type=range]');
  const drafts = createDraftScope().forSurface(surfaceId);
  const options = { drafts, onSelect: () => { feedback.textContent = 'Confirm selected locally. No order was placed.'; } };
  let events, history, live, mode = 'dom';

  function display() {
    const reviewing = mode === 'replay';
    const index = reviewing ? slider.valueAsNumber : events.length - 1;
    const frame = history.frames[index];
    const state = reviewing ? frame.state : live;
    const streaming = live.status === 'streaming';
    find('.status').textContent = state.status;
    mount.hidden = mode === 'text';
    renderKeyed(mount, state, options);
    mount.querySelector('input').readOnly = reviewing;
    find('.row').hidden = reviewing;
    for (const button of find('.row').children) button.hidden = button.matches('.reset') ? streaming : !streaming;
    if (!studio) {
      find('.rev').textContent = `rev #${state.revision}`;
      draw(container, frame);
      return;
    }
    find('.plain').hidden = mode !== 'text';
    find('.plain').textContent = renderText(state, options);
    find('.history').hidden = !reviewing;
    find('output').textContent = `${index + 1} / ${events.length} · rev #${state.revision}`;
    slider.max = events.length - 1;
    paintRange(slider);
    find('.branches').replaceChildren(...frame.changes.map(({ id, kind, depth }) => {
      const row = document.createElement('div');
      row.style.paddingLeft = `${depth * 1.4}em`;
      row.dataset.kind = kind;
      const badge = document.createElement('span');
      badge.textContent = kind;
      row.append(depth ? `└ ${id}` : id, badge);
      return row;
    }));
    find('.bytes').textContent = `rev #${state.revision} · ${events.length} events · ${history.bytes} bytes framed`;
    for (const button of document.querySelectorAll('[data-error]')) button.disabled = !streaming || reviewing;
    $('.result').textContent = reviewing ? 'Return to a live view to test a batch.' : streaming ? 'Choose an invalid update to see its SurfaceError code.' : 'Restart the stream to test a batch.';
  }
  function reset() {
    events = [start(), ...Array.from({ length: 4 }, (_, i) => update(i))];
    history = timeline(events);
    live = history.frames.at(-1).state;
    display();
  }
  function send(event) {
    live = apply(live, event);
    events.push(event);
    // Keep a bounded, independently replayable window of price revisions.
    if (events.length > 128) events.splice(0, 2, start(events[1].data.nextRevision));
    history = timeline(events);
    display();
  }
  reset();
  const stream = find('.stream');
  // Pointer activation must not steal the insertion point. Keyboard activation
  // remains a native focusable button; preserve the user's chosen focus there.
  stream.onpointerdown = e => {
    if (document.activeElement === mount.querySelector('input')) e.preventDefault();
  };
  stream.onclick = () => {
    const input = mount.querySelector('input');
    const focused = document.activeElement === input;
    const draft = input.value;
    const caret = input.selectionStart;
    send(update(live.revision));
    const intact = input === mount.querySelector('input') && input.value === draft;
    const held = document.activeElement === input && caret === input.selectionStart;
    feedback.textContent = !intact || (focused && !held) ? 'The field changed unexpectedly.' :
      `rev #${live.revision} · ${focused ? 'Focus and draft kept' : 'Same input and draft'} · ${live.items[1].text}`;
  };
  for (const button of container.querySelectorAll('[data-end]')) {
    button.onclick = () => {
      send(terminal(live.revision, button.dataset.end));
      feedback.textContent = live.status === 'completed' ? 'Complete. Try the local order button.' : 'Failed. Restart to try again.';
      find('.reset').focus({ preventScroll: true });
    };
  }
  find('.reset').onclick = () => {
    reset();
    feedback.textContent = 'New stream. Your local draft stays here.';
    stream.focus({ preventScroll: true });
  };
  if (!studio) return;
  slider.oninput = display;
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.onclick = () => {
      mode = button.dataset.mode;
      for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b === button));
      slider.max = events.length - 1;
      slider.value = events.length - 1;
      feedback.textContent = mode === 'replay' ? 'Read-only history with your current local draft.' : 'The order is a local demo. Nothing is sent.';
      display();
    };
  }
  for (const button of document.querySelectorAll('[data-error]')) {
    button.onclick = () => {
      const event = update(live.revision);
      const bad = button.dataset.error;
      const ops = event.data.patch;
      if (bad === 'id') ops.push({ op: 'replace', nodeId: 'price', node: { ...price(0), id: 'other' } });
      if (bad === 'range') ops.push({ op: 'insert', parentId: surfaceId, index: 99, node: { ...price(0), id: 'fee' } });
      if (bad === 'missing') ops.push({ op: 'remove', nodeId: 'missing' });
      if (bad === 'size') ops.push({ op: 'replace', nodeId: 'price', node: { ...price(0), text: 'x'.repeat(GENUI_STREAM_MAX_EVENT_BYTES) } });
      const tree = history.session.snapshot();
      const before = JSON.stringify([live, tree]);
      const input = mount.querySelector('input');
      const draft = input.value;
      try {
        apply(live, event);
        $('.result').textContent = 'Unexpected acceptance. Update discarded.';
      } catch (error) {
        if (!(error instanceof SurfaceError)) throw error;
        // Size is an envelope limit, not a tree operation. Never forward it.
        const rejected = bad === 'size' || (patchTree(tree, ops) === null && history.session.apply(ops) === null);
        const intact = rejected && tree === history.session.snapshot() && before === JSON.stringify([live, tree]) &&
          input === mount.querySelector('input') && input.value === draft;
        $('.result').textContent = `SurfaceError: ${error.code} · rev #${live.revision} · ${intact ? 'Tree and draft unchanged' : 'Rollback check failed'}`;
      }
    };
  }
}

function inspector() {
  const specimen = $('#specimen');
  const slider = $('#scrub');
  const drafts = createDraftScope().forSurface(surfaceId);
  function show() {
    const revision = slider.valueAsNumber;
    const mode = $('#view').value;
    const hint = $('#hint').value;
    const events = [start(), ...Array.from({ length: revision }, (_, i) => update(i, hint))];
    const frame = timeline(events).frames.at(-1);
    const state = mode === 'Failed Alert' ? apply(frame.state, terminal(revision, 'failed')) : frame.state;
    paintRange(slider);
    $('#revision').textContent = revision;
    $('.tag').textContent = `rev #${revision} · COW`;
    draw(specimen, frame);
    const mount = $('#specimen .mount');
    const plain = $('#specimen .plain');
    plain.hidden = mode !== 'Plain Text';
    mount.hidden = !plain.hidden;
    renderKeyed(mount, state, { drafts });
    plain.textContent = renderText(state, { drafts });
    const total = mount.querySelector('[data-node-id="price"]');
    if (total.dataset.transition !== 'none' && total.dataset.transition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const animation of total.getAnimations()) animation.cancel();
      total.animate(hint === 'fade' ? [{ opacity: .25 }, { opacity: 1 }] : [{ transform: 'scale(.8)' }, { transform: 'scale(1)' }], { duration: 260 });
    }
  }
  slider.oninput = $('#hint').onchange = $('#view').onchange = show;
  $('#tick').onclick = () => {
    if (slider.value === slider.max) {
      if (Number(slider.max) === 128) slider.value = 0;
      else slider.max = Number(slider.max) + 1;
    }
    slider.stepUp();
    show();
  };
  show();
}
checkout($('#sample'));
checkout($('#studio'));
inspector();
document.documentElement.classList.add('interactive');
