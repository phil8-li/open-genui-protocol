/**
 * Minimal browser-accurate synthetic DOM (zero external deps).
 * Crucially blurs `doc.activeElement` and resets selection whenever the focused
 * node (or an ancestor) is removed or moved via `removeChild`, `insertBefore`,
 * or `replaceChildren`.
 */

function containsNode(ancestor, descendant) {
  let cur = descendant
  while (cur) {
    if (cur === ancestor) return true
    cur = cur.parentNode
  }
  return false
}

function blurIfInside(doc, node) {
  const active = doc.activeElement
  if (active && containsNode(node, active)) {
    doc.activeElement = null
    if (typeof active._resetSelection === "function") active._resetSelection()
  }
}

function resetSelectSelection(selectEl) {
  let hasSelected = false
  let firstEnabled = null
  const children = selectEl.children
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]
    if (child.tagName !== "OPTION") continue
    if (child._selected) {
      hasSelected = true
      break
    }
    if (!firstEnabled && !child.disabled) firstEnabled = child
  }
  if (!hasSelected && firstEnabled) {
    firstEnabled._selected = true
  }
}

class SyntheticElement {
  constructor(tag, doc) {
    this.tagName = tag
    this.ownerDocument = doc
    this.parentNode = null
    this.children = []
    this._attrs = new Map()
    this._listeners = null
    this._textContent = ""
    this.mutationStats = {
      textWrites: 0,
      attrWrites: 0,
      moves: 0,
      inserts: 0,
      removes: 0,
    }
    this.type = ""
    this.placeholder = ""
    this.disabled = false
    this.onclick = null
    this.oninput = null
    this.onchange = null
    this.onblur = null
  }

  get textContent() {
    return this._textContent
  }

  set textContent(next) {
    this._textContent = next == null ? "" : String(next)
    this.mutationStats.textWrites += 1
    this.ownerDocument.mutationStats.textWrites += 1
  }

  contains(other) {
    return containsNode(this, other)
  }

  setAttribute(name, value) {
    this._attrs.set(name, String(value))
    this.mutationStats.attrWrites += 1
    this.ownerDocument.mutationStats.attrWrites += 1
  }

  removeAttribute(name) {
    this._attrs.delete(name)
    this.mutationStats.attrWrites += 1
    this.ownerDocument.mutationStats.attrWrites += 1
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null
  }

  addEventListener(type, fn) {
    if (!this._listeners) this._listeners = new Map()
    let set = this._listeners.get(type)
    if (!set) {
      set = new Set()
      this._listeners.set(type, set)
    }
    set.add(fn)
  }

  removeEventListener(type, fn) {
    this._listeners?.get(type)?.delete(fn)
  }

  listenerCount(type) {
    return this._listeners?.get(type)?.size ?? 0
  }

  totalListenerCount() {
    if (!this._listeners) return 0
    let total = 0
    for (const set of this._listeners.values()) total += set.size
    return total
  }

  dispatchEvent(type, detail) {
    let event
    if (detail && typeof detail === "object") {
      event = { type, target: this, ...detail }
    } else if (typeof detail === "string") {
      event = { type, target: this, data: detail }
    } else if (
      type === "compositionstart" ||
      type === "compositionupdate" ||
      type === "compositionend"
    ) {
      event = { type, target: this, data: "" }
    } else {
      event = { type, target: this }
    }
    if (type === "input" && typeof this.oninput === "function") this.oninput(event)
    if (type === "change" && typeof this.onchange === "function") this.onchange(event)
    if (type === "blur" && typeof this.onblur === "function") this.onblur(event)
    const set = this._listeners?.get(type)
    if (set) {
      for (const fn of set) fn(event)
    }
  }

  focus() {
    const doc = this.ownerDocument
    if (doc.activeElement && doc.activeElement !== this) {
      const prev = doc.activeElement
      doc.activeElement = null
      if (typeof prev._resetSelection === "function") prev._resetSelection()
      prev.dispatchEvent("blur")
    }
    doc.activeElement = this
  }

  blur() {
    const doc = this.ownerDocument
    if (doc.activeElement === this) {
      doc.activeElement = null
      if (typeof this._resetSelection === "function") this._resetSelection()
      this.dispatchEvent("blur")
    }
  }

  appendChild(child) {
    return this.insertBefore(child, null)
  }

  removeChild(child) {
    const idx = this.children.indexOf(child)
    if (idx < 0) throw new Error("Node not found")
    blurIfInside(this.ownerDocument, child)
    this.children.splice(idx, 1)
    child.parentNode = null
    this.mutationStats.removes += 1
    if (child.mutationStats) child.mutationStats.removes += 1
    this.ownerDocument.mutationStats.removes += 1
    if (this.tagName === "SELECT" && child.tagName === "OPTION") {
      resetSelectSelection(this)
    }
    return child
  }

  insertBefore(child, refNode) {
    const wasAttached = child.parentNode !== null
    if (wasAttached) {
      // Moving an already-attached element in a real DOM drops focus inside it.
      blurIfInside(this.ownerDocument, child)
      const oldParent = child.parentNode
      const oldIdx = oldParent.children.indexOf(child)
      if (oldIdx >= 0) oldParent.children.splice(oldIdx, 1)
      if (oldParent.tagName === "SELECT" && oldParent !== this && child.tagName === "OPTION") {
        resetSelectSelection(oldParent)
      }
    }
    child.parentNode = this
    if (refNode == null) {
      this.children.push(child)
    } else {
      const refIdx = this.children.indexOf(refNode)
      if (refIdx < 0) throw new Error("Reference node not found")
      this.children.splice(refIdx, 0, child)
    }
    if (wasAttached) {
      this.mutationStats.moves += 1
      if (child.mutationStats) child.mutationStats.moves += 1
      this.ownerDocument.mutationStats.moves += 1
    } else {
      this.mutationStats.inserts += 1
      if (child.mutationStats) child.mutationStats.inserts += 1
      this.ownerDocument.mutationStats.inserts += 1
    }
    if (this.tagName === "SELECT" && child.tagName === "OPTION") {
      if (child._selected) {
        for (let i = 0; i < this.children.length; i += 1) {
          const sib = this.children[i]
          if (sib !== child && sib.tagName === "OPTION") sib._selected = false
        }
      } else {
        resetSelectSelection(this)
      }
    }
    return child
  }

  replaceChildren(...nodes) {
    for (const existing of [...this.children]) {
      this.removeChild(existing)
    }
    for (const next of nodes) {
      this.appendChild(next)
    }
  }

  queryByNodeId(id) {
    return this.children.find((child) => child.getAttribute("data-node-id") === id)
  }

  queryAlert() {
    return this.children.find((child) => child.getAttribute("role") === "alert")
  }
}

class SyntheticGenericElement extends SyntheticElement {
  constructor(tag, doc) {
    super(tag, doc)
    this.value = ""
  }
}

class SyntheticInputElement extends SyntheticElement {
  constructor(doc) {
    super("INPUT", doc)
    this._value = ""
    this._selStart = 0
    this._selEnd = 0
    this._selDir = "none"
  }

  get value() {
    return this._value
  }

  set value(next) {
    // Real browsers reset selection to end of string on any value assignment,
    // even when assigning the exact same string.
    this._value = next == null ? "" : String(next)
    this._selStart = this._value.length
    this._selEnd = this._value.length
    this._selDir = "none"
  }

  get selectionStart() {
    return this._selStart
  }

  set selectionStart(v) {
    const n = Math.max(0, Math.min(this._value.length, Number(v) || 0))
    this._selStart = n
    if (this._selEnd < n) this._selEnd = n
  }

  get selectionEnd() {
    return this._selEnd
  }

  set selectionEnd(v) {
    const n = Math.max(0, Math.min(this._value.length, Number(v) || 0))
    this._selEnd = n
    if (this._selStart > n) this._selStart = n
  }

  get selectionDirection() {
    return this._selDir
  }

  set selectionDirection(v) {
    this._selDir = v === "forward" || v === "backward" ? v : "none"
  }

  setSelectionRange(start, end, direction = "none") {
    const len = this._value.length
    let s = Math.max(0, Math.min(len, Number(start) || 0))
    const e = Math.max(0, Math.min(len, Number(end) || 0))
    if (s > e) s = e
    this._selStart = s
    this._selEnd = e
    this._selDir = direction === "forward" || direction === "backward" ? direction : "none"
  }

  _resetSelection() {
    this._selStart = 0
    this._selEnd = 0
    this._selDir = "none"
  }
}

class SyntheticSelectElement extends SyntheticElement {
  constructor(doc) {
    super("SELECT", doc)
  }

  get options() {
    const opts = []
    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i]
      if (child.tagName === "OPTION") opts.push(child)
    }
    return opts
  }

  get selectedIndex() {
    let optIdx = 0
    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i]
      if (child.tagName !== "OPTION") continue
      if (child._selected) return optIdx
      optIdx += 1
    }
    return -1
  }

  set selectedIndex(idx) {
    const n = Number(idx)
    let optIdx = 0
    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i]
      if (child.tagName !== "OPTION") continue
      child._selected = optIdx === n
      optIdx += 1
    }
  }

  get value() {
    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i]
      if (child.tagName === "OPTION" && child._selected) return child.value
    }
    return ""
  }

  set value(next) {
    const str = next == null ? "" : String(next)
    let matched = false
    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i]
      if (child.tagName !== "OPTION") continue
      if (!matched && child.value === str) {
        child._selected = true
        matched = true
      } else {
        child._selected = false
      }
    }
  }
}

class SyntheticOptionElement extends SyntheticElement {
  constructor(doc) {
    super("OPTION", doc)
    this.value = ""
    this._selected = false
  }

  get selected() {
    return this._selected
  }

  set selected(flag) {
    const next = Boolean(flag)
    this._selected = next
    if (next && this.parentNode && this.parentNode.tagName === "SELECT") {
      const siblings = this.parentNode.children
      for (let i = 0; i < siblings.length; i += 1) {
        const sib = siblings[i]
        if (sib !== this && sib.tagName === "OPTION") sib._selected = false
      }
    }
  }
}

export function createSyntheticDom() {
  const doc = {
    activeElement: null,
    mutationStats: {
      textWrites: 0,
      attrWrites: 0,
      moves: 0,
      inserts: 0,
      removes: 0,
    },
    createElement(tagName) {
      const tag = String(tagName).toUpperCase()
      if (tag === "INPUT") return new SyntheticInputElement(doc)
      if (tag === "SELECT") return new SyntheticSelectElement(doc)
      if (tag === "OPTION") return new SyntheticOptionElement(doc)
      return new SyntheticGenericElement(tag, doc)
    },
  }

  return { doc, root: new SyntheticGenericElement("MAIN", doc) }
}
