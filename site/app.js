import { initFamily } from './family-motion.js'

initFamily()
const track = () => import('./track.js').then(m => m.initTracking()).catch(() => {})
if (document.readyState === 'complete') track()
else addEventListener('load', track, { once: true })

const $ = selector => document.querySelector(selector)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const checkout = {
  children: [
    { id: 'title', type: 'text', text: 'Checkout' },
    { id: 'item', type: 'text', text: 'Studio headphones' },
    { id: 'price', type: 'text', text: '$129.00' },
    { id: 'promo', type: 'field', label: 'Promo code', value: 'SUMMER' },
    { id: 'confirm', type: 'button', text: 'Confirm order', action: { name: 'confirm', repeat: true } },
  ],
}
const set = (nodeId, text) => ({ op: 'set', nodeId, props: { text } })
const updates = [
  [set('price', '$125.00'), set('title', 'Updating order')],
  [set('price', '$119.00'), set('item', 'Studio headphones × 1')],
  [set('price', '$115.00')],
  [set('price', '$112.00'), set('title', 'Review order')],
  [set('price', '$109.00'), set('title', 'Checkout'), set('item', 'Studio headphones')],
]

// Produce the same protocol messages for the live checkout, the footer sample and the copied example.
function stream(createSurfaceSession, surfaceId, onAction) {
  const session = createSurfaceSession({ onAction })
  const send = (type, data) => session.receive(JSON.stringify({
    v: 2, type: `surface.${type}`, data: { surfaceId, epoch: 'sample', ...data },
  }))
  send('started', { revision: 0, root: checkout })
  const view = session.surface(surfaceId)
  function update(patch) {
    const baseRevision = view.info().revision
    return send('updated', { baseRevision, nextRevision: baseRevision + 1, patch })
  }
  const complete = () => send('completed', { revision: view.info().revision })
  return { session, view, update, complete }
}

// Keep keyboard focus where the visitor already put it when they click a sample button.
function keepFocus(trigger, form) {
  trigger.addEventListener('pointerdown', event => {
    if (event.target.closest('button') && form.contains(document.activeElement) && document.activeElement.matches('input')) {
      event.preventDefault()
    }
  })
}

function install(createSurfaceSession, mountSurface) {
  const run = $('#hero-run')
  const info = $('#hero-status')
  const status = $('#demo-status')
  const outcome = $('#demo-outcome')
  const tabs = $('#demo [data-tabs]')
  const mount = (id, output) => {
    const form = document.createElement('div')
    const target = document.getElementById(id)
    form.className = target.className
    form.id = id
    const order = stream(createSurfaceSession, id, () => {
      output.textContent = 'Sample confirmed locally. No order was placed.'
      return { status: 'succeeded' }
    })
    const mounted = mountSurface(form, order.session, id)
    mounted.element('item').prepend(target.querySelector('.headphones'))
    const field = form.querySelector('input')
    field.autocomplete = 'off'
    field.spellcheck = false
    target.replaceWith(form)
    return { ...order, form }
  }

  const hero = mount('order', info)
  keepFocus(run, hero.form)
  run.disabled = false
  info.textContent = 'Edit the promo code, then start sample updates.'
  run.addEventListener('click', async () => {
    if (run.getAttribute('aria-disabled') === 'true') return
    run.setAttribute('aria-disabled', 'true')
    for (const [i, patch] of updates.entries()) {
      if (i && !reduced.matches) await new Promise(resolve => setTimeout(resolve, 1100))
      const result = hero.update(patch)
      if (result.outcome !== 'applied') {
        info.textContent = `Update stopped: ${result.code}.`
        break
      }
      info.textContent = `Update ${i + 1} of ${updates.length} · Your text did not change`
      if (!reduced.matches) {
        hero.form.querySelector('[data-node-id="price"]').animate(
          [{ translate: '0 -4px', opacity: 0.55 }, { translate: '0 0', opacity: 1 }],
          { duration: 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        )
      }
      if (i === updates.length - 1) hero.complete()
    }
    run.removeAttribute('aria-disabled')
  })

  const demo = mount('preview-form', status)
  keepFocus(tabs, demo.form)
  for (const button of tabs.querySelectorAll('button')) button.disabled = false
  $('#demo-copy').disabled = false
  function change(value) {
    const { view, form } = demo
    const previous = view.getNode('price').props.text
    const hasNote = Boolean(view.getNode('note'))
    const priceFirst = view.getNextId('item') === 'price'
    const parentId = view.id
    const price = previous === '$119.00' ? '$109.00' : '$119.00'
    const operations = {
      price: [set('price', price)],
      field: [hasNote ? { op: 'remove', nodeId: 'note' } : {
        op: 'insert', parentId, index: 4, node: { id: 'note', type: 'field', label: 'Gift note' },
      }],
      bad: [set('price', '$0.00'), { op: 'remove', nodeId: 'missing' }],
      move: [{ op: 'move', nodeId: 'price', parentId, index: priceFirst ? 3 : 2 }],
    }
    const patch = operations[value]
    if (!patch) return
    const result = demo.update(patch)
    $('#operation').textContent = '[\n  ' + patch.map(op => JSON.stringify(op)).join(',\n  ') + '\n]'
    if (result.outcome !== 'applied') {
      const kept = view.getNode('price').props.text
      const rev = view.info().revision
      status.textContent = `Rejected: ${result.code} · Revision ${rev} and total ${kept} unchanged.`
      outcome.dataset.tone = 'rejected'
      outcome.textContent = `Rejected (${result.code}). Revision ${rev} and total ${kept} stayed intact.`
      return
    }
    demo.complete()
    const messages = {
      price: `Total changed from ${previous} to ${price}.`,
      field: hasNote ? 'Gift note removed.' : 'Gift note added.',
      move: `Total moved ${priceFirst ? 'below' : 'above'} the promo code.`,
    }
    status.textContent = `Revision ${result.revision} · ${messages[value]}`
    outcome.dataset.tone = 'applied'
    outcome.textContent = `Applied · Revision ${result.revision}`
    if (!reduced.matches) form.querySelector(`[data-node-id="${value === 'field' ? 'note' : 'price'}"]`)
      ?.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 200 })
  }
  tabs.addEventListener('tabs:change', event => change(event.detail.value))
  change('price')

  // Independent replay: neither the closing scene nor the clipboard reads either mounted form.
  const sample = stream(createSurfaceSession, 'receipt')
  const ledger = $('#ledger')
  const rows = []
  for (const patch of updates) {
    const result = sample.update(patch)
    if (result.outcome !== 'applied') return
    const row = document.createElement('li')
    const revision = document.createElement('span')
    revision.textContent = `0${result.revision}`
    row.append(revision, sample.view.getNode('price').props.text)
    rows.push(row)
  }
  sample.complete()
  ledger.replaceChildren(...rows)
  $('.slit-code').textContent = sample.view.getNode('promo').props.value
  $('.slit-note').textContent = `Sample checkout · ${sample.view.info().revision} updates`
  $('#footer-run').dataset.copy = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Sample checkout</title>
<main></main>
<script type="module">
const dist = './node_modules/@phil8-li/open-genui-protocol/dist/'
const { createSurfaceSession } = await import(dist + 'surface.js')
const { mountSurface } = await import(dist + 'dom.js')
const checkout = ${JSON.stringify(checkout, null, 2)}
const updates = ${JSON.stringify(updates, null, 2)}
${stream}
const order = stream(createSurfaceSession, 'order', () => ({ status: 'succeeded', message: 'Sample only' }))
mountSurface(document.querySelector('main'), order.session, 'order')
for (const patch of updates) {
  await new Promise(resolve => setTimeout(resolve, 1500))
  order.update(patch)
}
order.complete()
</script>
</html>`
  $('#footer-run').disabled = false
}

Promise.all([import('./dist/surface.js'), import('./dist/dom.js')])
  .then(([surface, dom]) => install(surface.createSurfaceSession, dom.mountSurface))
  .catch(() => {
    $('#hero-status').textContent = $('#demo-status').textContent = 'The live demo did not load. Reload to try again.'
  })
