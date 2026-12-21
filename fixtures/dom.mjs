/**
 * Minimal browser-accurate synthetic DOM (zero external deps).
 * Crucially blurs `doc.activeElement` whenever the focused node (or an ancestor)
 * is removed or moved via `removeChild`, `insertBefore`, or `replaceChildren`.
 */
export function createSyntheticDom() {
  const doc = {
    activeElement: null,
    createElement(tagName) {
      return createElement(tagName)
    },
  }

  function contains(ancestor, descendant) {
    let cur = descendant
    while (cur) {
      if (cur === ancestor) return true
      cur = cur.parentNode
    }
    return false
  }

  function blurIfInside(node) {
    if (doc.activeElement && contains(node, doc.activeElement)) {
      doc.activeElement = null
    }
  }

  function createElement(tagName) {
    const attrs = new Map()
    const listeners = new Map()
    const el = {
      tagName: tagName.toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      children: [],
      textContent: "",
      type: "",
      value: "",
      placeholder: "",
      disabled: false,
      onclick: null,
      oninput: null,
      setAttribute(name, value) {
        attrs.set(name, String(value))
      },
      removeAttribute(name) {
        attrs.delete(name)
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn)
      },
      listenerCount(type) {
        return listeners.get(type)?.size ?? 0
      },
      dispatchEvent(type) {
        if (type === "input" && typeof el.oninput === "function") el.oninput({ target: el })
        const set = listeners.get(type)
        if (set) {
          for (const fn of set) fn({ target: el })
        }
      },
      focus() {
        doc.activeElement = el
      },
      blur() {
        if (doc.activeElement === el) doc.activeElement = null
      },
      appendChild(child) {
        return el.insertBefore(child, null)
      },
      removeChild(child) {
        const idx = el.children.indexOf(child)
        if (idx < 0) throw new Error("Node not found")
        blurIfInside(child)
        el.children.splice(idx, 1)
        child.parentNode = null
        return child
      },
      insertBefore(child, refNode) {
        if (child.parentNode) {
          // Moving an already-attached element in a real DOM drops focus inside it.
          blurIfInside(child)
          const oldIdx = child.parentNode.children.indexOf(child)
          if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1)
        }
        child.parentNode = el
        if (refNode == null) {
          el.children.push(child)
        } else {
          const refIdx = el.children.indexOf(refNode)
          if (refIdx < 0) throw new Error("Reference node not found")
          el.children.splice(refIdx, 0, child)
        }
        return child
      },
      replaceChildren(...nodes) {
        for (const existing of [...el.children]) {
          el.removeChild(existing)
        }
        for (const next of nodes) {
          el.appendChild(next)
        }
      },
      queryByNodeId(id) {
        return el.children.find((child) => child.getAttribute("data-node-id") === id)
      },
      queryAlert() {
        return el.children.find((child) => child.getAttribute("role") === "alert")
      },
    }
    return el
  }

  return { doc, root: createElement("main") }
}
