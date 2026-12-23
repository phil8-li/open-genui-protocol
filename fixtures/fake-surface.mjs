import { coreCatalog } from "../dist/catalog.js"

const EMPTY = Object.freeze([])

function deepEq(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEq(a[i], b[i])) return false
    return true
  }
  const ka = Object.keys(a), kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka) if (!Object.hasOwn(b, k) || !deepEq(a[k], b[k])) return false
  return true
}

function splitPtr(ptr) {
  if (!ptr || ptr === "/") return ptr === "/" ? [""] : []
  if (!ptr.startsWith("/")) return null
  return ptr.slice(1).split("/").map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"))
}

function getPtr(data, ptr) {
  if (!ptr) return data
  const segs = splitPtr(ptr)
  if (!segs) return undefined
  let cur = data
  for (const s of segs) {
    if (cur == null || typeof cur !== "object") return undefined
    cur = Array.isArray(cur) ? cur[Number(s)] : Object.hasOwn(cur, s) ? cur[s] : undefined
  }
  return cur
}

function setPtr(data, ptr, value) {
  const segs = splitPtr(ptr)
  if (!segs || segs.length === 0) return value === undefined ? undefined : structuredClone(value)
  const root = data && typeof data === "object" ? structuredClone(data) : {}
  let cur = root
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i]
    if (cur[s] == null || typeof cur[s] !== "object") cur[s] = {}
    cur = cur[s]
  }
  const last = segs[segs.length - 1]
  if (Array.isArray(cur)) {
    if (value === undefined) cur.splice(Number(last), 1)
    else if (last === "-") cur.push(structuredClone(value))
    else cur[Number(last)] = structuredClone(value)
  } else {
    if (value === undefined) delete cur[last]
    else cur[last] = structuredClone(value)
  }
  return root
}

function rawPropsOf(wire) {
  const props = {}
  for (const k of Object.keys(wire)) {
    if (k === "id" || k === "type" || k === "children") continue
    props[k] = wire[k]
  }
  return props
}

function resolveBinding(val, data) {
  if (val && typeof val === "object" && !Array.isArray(val) && typeof val.$bind === "string" && Object.keys(val).length === 1) {
    return getPtr(data, val.$bind)
  }
  return val
}

function resolveProps(raw, data) {
  const out = {}
  for (const k of Object.keys(raw)) {
    const v = raw[k]
    if ((k === "cells" || k === "args") && v && typeof v === "object" && !Array.isArray(v)) {
      const sub = {}
      for (const sk of Object.keys(v)) sub[sk] = resolveBinding(v[sk], data)
      out[k] = Object.freeze(sub)
    } else {
      out[k] = resolveBinding(v, data)
    }
  }
  return Object.freeze(out)
}

function checkRequires(requires, catalog) {
  if (!Array.isArray(requires) || requires.length === 0) return EMPTY
  const missing = []
  for (const req of requires) {
    if (typeof req !== "string") continue
    const [name, verStr] = req.split("@")
    const def = Object.hasOwn(catalog.components, name) ? catalog.components[name] : undefined
    const wantVer = verStr ? Number(verStr) : 1
    if (!def || (def.version ?? 1) < wantVer) missing.push(req)
  }
  return Object.freeze(missing)
}

export function createFakeSurfaceSession(options = {}) {
  const catalog = options.catalog ?? coreCatalog
  const surfaces = new Map()
  const listeners = new Set()
  const actionMap = new Map()
  const actionList = []
  let disposed = false
  let actionSeq = 0

  function emit(change) {
    for (const fn of [...listeners]) fn(change)
  }

  function makeInfo(s) {
    const info = Object.freeze({
      id: s.id,
      epoch: s.epoch,
      revision: s.revision,
      status: s.status,
      ...(s.error ? { error: Object.freeze({ ...s.error }) } : {}),
      waiting: "no",
      missing: s.missing,
      ...(s.fallback !== undefined ? { fallback: s.fallback } : {}),
    })
    s.infoSnap = info
    return info
  }

  function buildViewNode(s, entry) {
    const props = resolveProps(entry.rawProps, s.data)
    const def = Object.hasOwn(catalog.components, entry.type) ? catalog.components[entry.type] : undefined
    let input
    if (def?.owns) {
      const owns = def.owns
      const serverVal = props[owns] === undefined ? null : props[owns]
      const rec = s.inputs.get(entry.id)
      if (rec && rec.source === "user") {
        input = Object.freeze({
          value: rec.value,
          source: "user",
          ...(rec.conflict ? { conflict: Object.freeze({ ...rec.conflict }) } : {}),
          ...(rec.problem ? { problem: rec.problem } : {}),
        })
      } else if (serverVal !== null) {
        input = Object.freeze({ value: serverVal, source: "server" })
      } else {
        input = Object.freeze({ value: null, source: "none" })
      }
    }
    let action
    if (props.action && typeof props.action === "object" && typeof props.action.name === "string") {
      const name = props.action.name
      const actState = s.nodeActions.get(entry.id)
      let state
      let message
      if (actState) {
        state = actState.state
        message = actState.message
      } else if (
        !options.onAction ||
        (options.allowActions && !options.allowActions.includes(name)) ||
        props.disabled === true ||
        s.status === "failed"
      ) {
        state = "off"
      } else if (s.status === "streaming" && props.liveAction !== true) {
        state = "waiting"
      } else {
        state = "ready"
      }
      action = Object.freeze(message !== undefined ? { name, state, message } : { name, state })
    }

    const next = Object.freeze({
      id: entry.id,
      type: entry.type,
      props,
      ...(input ? { input } : {}),
      ...(action ? { action } : {}),
    })
    if (entry.viewNode && deepEq(entry.viewNode, next)) return false
    entry.viewNode = next
    return true
  }

  function childListOf(s, parentId) {
    return parentId === s.id ? s.rootChildren : s.nodes.get(parentId)?.children
  }

  function refreshChildSnap(s, parentId) {
    if (parentId === s.id) s.rootChildSnap = Object.freeze([...s.rootChildren])
    else {
      const p = s.nodes.get(parentId)
      if (p) p.childSnap = Object.freeze([...p.children])
    }
  }

  function removeSubtree(s, id, removed) {
    const entry = s.nodes.get(id)
    if (!entry) return
    for (const cid of [...entry.children]) removeSubtree(s, cid, removed)
    s.nodes.delete(id)
    removed.push(id)
  }

  function insertSubtree(s, wire, parentId, index) {
    const list = childListOf(s, parentId)
    if (!list) throw new Error(`Unknown parent "${parentId}"`)
    const entry = {
      id: wire.id,
      type: wire.type,
      rawProps: rawPropsOf(wire),
      parentId,
      children: [],
      childSnap: EMPTY,
      viewNode: null,
    }
    const def = Object.hasOwn(catalog.components, wire.type) ? catalog.components[wire.type] : undefined
    if (def?.owns) {
      const rec = s.inputs.get(wire.id)
      const srv = entry.rawProps[def.owns]
      if (rec && rec.source === "user" && srv !== undefined && !deepEq(srv, rec.lastServer)) {
        rec.conflict = { value: srv, revision: s.revision }
        rec.lastServer = srv
      } else if (!rec && srv !== undefined) {
        s.inputs.set(wire.id, { owns: def.owns, value: srv, source: "server", lastServer: srv })
      }
    }
    buildViewNode(s, entry)
    s.nodes.set(entry.id, entry)
    const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, index))
    list.splice(at, 0, entry.id)
    if (Array.isArray(wire.children)) {
      for (const ch of wire.children) insertSubtree(s, ch, entry.id, undefined)
      refreshChildSnap(s, entry.id)
    }
    return entry
  }

  function orderPlaced(s, placedSet) {
    const depth = (id) => {
      let d = 0
      let cur = s.nodes.get(id)
      while (cur && cur.parentId !== s.id) {
        d += 1
        cur = s.nodes.get(cur.parentId)
      }
      return d
    }
    const indexInParent = (id) => {
      const cur = s.nodes.get(id)
      if (!cur) return -1
      const list = childListOf(s, cur.parentId)
      return list ? list.indexOf(id) : -1
    }
    return [...placedSet]
      .filter((id) => s.nodes.has(id))
      .sort((a, b) => {
        const da = depth(a), db = depth(b)
        if (da !== db) return da - db
        return indexInParent(b) - indexInParent(a)
      })
  }

  function applyOpsInternal(s, ops, cause = "event") {
    const removed = []
    const placedSet = new Set()
    const updatedSet = new Set()
    const touchedParents = new Set()
    let dataChanged = false

    for (const op of ops) {
      if (op.op === "insert") {
        insertSubtree(s, op.node, op.parentId, op.index)
        placedSet.add(op.node.id)
        touchedParents.add(op.parentId)
      } else if (op.op === "remove") {
        const entry = s.nodes.get(op.nodeId)
        if (!entry) continue
        const plist = childListOf(s, entry.parentId)
        const idx = plist?.indexOf(op.nodeId) ?? -1
        if (idx >= 0) plist.splice(idx, 1)
        touchedParents.add(entry.parentId)
        removeSubtree(s, op.nodeId, removed)
        placedSet.delete(op.nodeId)
        updatedSet.delete(op.nodeId)
      } else if (op.op === "move") {
        const entry = s.nodes.get(op.nodeId)
        if (!entry) continue
        const oldList = childListOf(s, entry.parentId)
        const oldIdx = oldList?.indexOf(op.nodeId) ?? -1
        if (oldIdx >= 0) oldList.splice(oldIdx, 1)
        touchedParents.add(entry.parentId)
        const newList = childListOf(s, op.parentId)
        if (!newList) continue
        const at = op.index === undefined ? newList.length : Math.max(0, Math.min(newList.length, op.index))
        newList.splice(at, 0, op.nodeId)
        entry.parentId = op.parentId
        touchedParents.add(op.parentId)
        placedSet.add(op.nodeId)
      } else if (op.op === "replace") {
        const old = s.nodes.get(op.nodeId)
        if (!old) continue
        const parentId = old.parentId
        const list = childListOf(s, parentId)
        const idx = list.indexOf(op.nodeId)
        if (old.type === op.node.type && !op.node.children && old.children.length === 0) {
          const nextRaw = rawPropsOf(op.node)
          const def = Object.hasOwn(catalog.components, old.type) ? catalog.components[old.type] : undefined
          if (def?.owns) {
            const rec = s.inputs.get(old.id)
            const srv = nextRaw[def.owns]
            if (rec && rec.source === "user" && !deepEq(srv, rec.lastServer) && srv !== undefined) {
              rec.conflict = { value: srv, revision: s.revision }
              rec.lastServer = srv
            } else if (rec && rec.source !== "user") {
              rec.lastServer = srv
            }
          }
          old.rawProps = nextRaw
          if (buildViewNode(s, old)) updatedSet.add(old.id)
        } else {
          // Preserve children if replacement omits children? No: replace replaces subtree, unless same type+id!
          for (const cid of [...old.children]) removeSubtree(s, cid, removed)
          old.children = []
          old.type = op.node.type
          old.rawProps = rawPropsOf(op.node)
          const def = Object.hasOwn(catalog.components, old.type) ? catalog.components[old.type] : undefined
          if (def?.owns) {
            const rec = s.inputs.get(old.id)
            const srv = old.rawProps[def.owns]
            if (rec && rec.source === "user" && !deepEq(srv, rec.lastServer) && srv !== undefined) {
              rec.conflict = { value: srv, revision: s.revision }
              rec.lastServer = srv
            }
          }
          buildViewNode(s, old)
          if (Array.isArray(op.node.children)) {
            for (const ch of op.node.children) {
              insertSubtree(s, ch, old.id, undefined)
              placedSet.add(ch.id)
            }
          }
          refreshChildSnap(s, old.id)
          if (idx >= 0) updatedSet.add(old.id)
        }
      } else if (op.op === "set") {
        const entry = s.nodes.get(op.nodeId)
        if (!entry) continue
        const nextRaw = { ...entry.rawProps }
        if (op.props) {
          for (const k of Object.keys(op.props)) nextRaw[k] = op.props[k]
        }
        if (op.unset) {
          for (const k of op.unset) delete nextRaw[k]
        }
        const def = Object.hasOwn(catalog.components, entry.type) ? catalog.components[entry.type] : undefined
        if (def?.owns && op.props && Object.hasOwn(op.props, def.owns)) {
          const rec = s.inputs.get(entry.id)
          const srv = nextRaw[def.owns]
          if (rec && rec.source === "user" && !deepEq(srv, rec.lastServer)) {
            rec.conflict = { value: srv ?? null, revision: s.revision }
            rec.lastServer = srv
          }
        }
        entry.rawProps = nextRaw
        if (buildViewNode(s, entry)) updatedSet.add(entry.id)
      } else if (op.op === "append") {
        const entry = s.nodes.get(op.nodeId)
        if (!entry) continue
        const prop = op.prop ?? "text"
        const prev = typeof entry.rawProps[prop] === "string" ? entry.rawProps[prop] : ""
        entry.rawProps = { ...entry.rawProps, [prop]: prev + op.text }
        if (buildViewNode(s, entry)) updatedSet.add(entry.id)
      } else if (op.op === "data") {
        s.data = setPtr(s.data, op.path, op.value)
        dataChanged = true
      }
    }

    if (dataChanged) {
      for (const entry of s.nodes.values()) {
        if (buildViewNode(s, entry)) updatedSet.add(entry.id)
      }
    }

    for (const pid of touchedParents) refreshChildSnap(s, pid)
    for (const id of placedSet) updatedSet.delete(id)
    const placed = orderPlaced(s, placedSet)
    emit({
      surfaceId: s.id,
      revision: s.revision,
      cause,
      placed,
      removed,
      updated: [...updatedSet],
      info: true,
    })
  }

  function makeView(s) {
    const view = {
      get id() { return s.id },
      get size() { return s.nodes.size },
      info: () => s.infoSnap,
      getNode: (id) => s.nodes.get(id)?.viewNode,
      getChildIds: (id) => (id === s.id ? s.rootChildSnap : s.nodes.get(id)?.childSnap ?? EMPTY),
      getParentId: (id) => s.nodes.get(id)?.parentId,
      getNextId(id) {
        const e = s.nodes.get(id)
        if (!e) return undefined
        const list = childListOf(s, e.parentId)
        if (!list) return undefined
        const idx = list.indexOf(id)
        return idx >= 0 && idx + 1 < list.length ? list[idx + 1] : undefined
      },
      getData: (ptr) => getPtr(s.data, ptr),
      snapshot() {
        const toWire = (id) => {
          const e = s.nodes.get(id)
          const out = { id: e.id, type: e.type, ...structuredClone(e.rawProps) }
          if (e.children.length > 0) out.children = e.children.map(toWire)
          return out
        }
        return {
          id: s.id,
          children: s.rootChildren.map(toWire),
          ...(s.data !== undefined ? { data: structuredClone(s.data) } : {}),
        }
      },
      inputs() {
        const out = []
        const walk = (ids) => {
          for (const id of ids) {
            const e = s.nodes.get(id)
            if (e?.viewNode?.input) out.push(Object.freeze({ nodeId: id, ...e.viewNode.input }))
            if (e?.children.length) walk(e.children)
          }
        }
        walk(s.rootChildren)
        return Object.freeze(out)
      },
      setInput(nodeId, value) {
        const e = s.nodes.get(nodeId)
        if (!e) return false
        const def = Object.hasOwn(catalog.components, e.type) ? catalog.components[e.type] : undefined
        if (!def?.owns) return false
        const maxInputs = options.limits?.maxInputs ?? 1000
        const prev = s.inputs.get(nodeId)
        const userCount = [...s.inputs.values()].filter((r) => r.source === "user").length
        if ((!prev || prev.source !== "user") && userCount >= maxInputs) return false
        const lastServer = prev ? prev.lastServer : e.rawProps[def.owns]
        s.inputs.set(nodeId, { owns: def.owns, value, source: "user", lastServer, conflict: prev?.conflict })
        if (buildViewNode(s, e)) {
          emit({ surfaceId: s.id, revision: s.revision, cause: "input", placed: EMPTY, removed: EMPTY, updated: [nodeId], info: false })
        }
        return true
      },
      clearInput(nodeId) {
        const e = s.nodes.get(nodeId)
        if (!e) return false
        s.inputs.delete(nodeId)
        if (buildViewNode(s, e)) {
          emit({ surfaceId: s.id, revision: s.revision, cause: "input", placed: EMPTY, removed: EMPTY, updated: [nodeId], info: false })
        }
        return true
      },
      resolveConflict(nodeId, keep) {
        const e = s.nodes.get(nodeId)
        const rec = s.inputs.get(nodeId)
        if (!e || !rec?.conflict) return false
        if (keep === "mine") {
          delete rec.conflict
        } else {
          rec.value = rec.conflict.value
          rec.source = "server"
          delete rec.conflict
        }
        if (buildViewNode(s, e)) {
          emit({ surfaceId: s.id, revision: s.revision, cause: "input", placed: EMPTY, removed: EMPTY, updated: [nodeId], info: false })
        }
        return true
      },
      act(nodeId) {
        if (disposed) return { ok: false, code: "disposed", message: "Session is disposed." }
        const e = s.nodes.get(nodeId)
        if (!e) return { ok: false, code: "unknown_node", message: `Unknown node "${nodeId}".` }
        const av = e.viewNode?.action
        if (!av) return { ok: false, code: "no_action", message: `Node "${nodeId}" has no action.` }
        if (av.state === "waiting") return { ok: false, code: "waiting", message: "Surface is still streaming." }
        if (av.state === "pending") return { ok: false, code: "pending", message: "Action is already pending." }
        if (av.state === "done") return { ok: false, code: "already_done", message: "Action already succeeded." }
        if (av.state === "off") return { ok: false, code: "disabled", message: "Action is disabled." }

        const actSpec = e.viewNode.props.action
        const args = {}
        if (actSpec.args && typeof actSpec.args === "object") {
          for (const [k, v] of Object.entries(actSpec.args)) {
            if (v && typeof v === "object" && typeof v.$input === "string") {
              args[k] = s.nodes.get(v.$input)?.viewNode?.input?.value ?? null
            } else {
              args[k] = v
            }
          }
        }
        const id = `a_${s.id}_${nodeId}_${av.name}_${s.revision}_${++actionSeq}`
        const rec = {
          id,
          surfaceId: s.id,
          epoch: s.epoch,
          nodeId,
          name: av.name,
          args,
          revision: s.revision,
          attempt: 1,
          status: "pending",
          createdAt: Date.now(),
        }
        actionMap.set(id, rec)
        actionList.push(rec)
        s.nodeActions.set(nodeId, { actionId: id, state: "pending" })
        buildViewNode(s, e)
        emit({ surfaceId: s.id, revision: s.revision, cause: "action", placed: EMPTY, removed: EMPTY, updated: [nodeId], info: false })

        const controller = new AbortController()
        try {
          const res = options.onAction?.(
            { id, surfaceId: s.id, epoch: s.epoch, nodeId, name: av.name, args, revision: s.revision, attempt: 1 },
            { signal: controller.signal },
          )
          if (res && typeof res.then === "function") {
            res.then(
              (out) => { if (out) settleAction(id, out) },
              (err) => settleAction(id, { status: "failed", message: String(err?.message ?? err) }),
            )
          } else if (res) {
            settleAction(id, res)
          }
        } catch (err) {
          settleAction(id, { status: "failed", message: String(err?.message ?? err) })
        }
        return { ok: true, action: { ...rec } }
      },
      apply(ops) {
        s.revision += 1
        makeInfo(s)
        applyOpsInternal(s, ops, "event")
      },
    }
    return view
  }

  function settleAction(actionId, outcome) {
    const rec = actionMap.get(actionId)
    if (!rec) return false
    rec.status = outcome.status
    if (outcome.message !== undefined) rec.message = outcome.message
    const s = surfaces.get(rec.surfaceId)
    if (s) {
      const state = outcome.status === "succeeded" ? "done" : "failed"
      s.nodeActions.set(rec.nodeId, { actionId, state, message: outcome.message })
      const e = s.nodes.get(rec.nodeId)
      if (e && buildViewNode(s, e)) {
        emit({ surfaceId: s.id, revision: s.revision, cause: "action", placed: EMPTY, removed: EMPTY, updated: [rec.nodeId], info: false })
      }
    }
    return true
  }

  function refreshActionNodes(s) {
    const updated = []
    for (const e of s.nodes.values()) {
      if (e.rawProps.action && buildViewNode(s, e)) updated.push(e.id)
    }
    return updated
  }

  function reconcileSnapshot(s, data) {
    const oldNodes = new Map(s.nodes)
    const oldParents = new Map()
    const oldOrder = new Map()
    oldOrder.set(s.id, [...s.rootChildren])
    for (const [id, e] of oldNodes) {
      oldParents.set(id, e.parentId)
      oldOrder.set(id, [...e.children])
    }

    s.epoch = data.epoch ?? s.epoch
    s.revision = data.revision
    s.status = "streaming"
    s.error = undefined
    s.data = data.root.data !== undefined ? structuredClone(data.root.data) : undefined
    s.missing = checkRequires(data.root.requires, catalog)
    s.fallback = data.root.fallback
    s.nodes = new Map()
    s.rootChildren = []
    makeInfo(s)

    for (const ch of data.root.children ?? []) insertSubtree(s, ch, s.id, undefined)
    refreshChildSnap(s, s.id)

    const removed = []
    for (const id of oldNodes.keys()) if (!s.nodes.has(id)) removed.push(id)

    const placedSet = new Set()
    const updated = []
    for (const [id, e] of s.nodes) {
      const prev = oldNodes.get(id)
      if (!prev) {
        placedSet.add(id)
      } else {
        if (deepEq(prev.viewNode, e.viewNode)) e.viewNode = prev.viewNode
        else updated.push(id)
        const prevKids = oldOrder.get(id)
        if (prevKids && deepEq(prevKids, e.children)) e.childSnap = prev.childSnap
        const prevSibs = oldOrder.get(e.parentId)
        const curSibs = childListOf(s, e.parentId)
        if (oldParents.get(id) !== e.parentId || !prevSibs || prevSibs.indexOf(id) !== curSibs.indexOf(id)) {
          placedSet.add(id)
        }
      }
    }
    const prevRoot = oldOrder.get(s.id)
    if (prevRoot && deepEq(prevRoot, s.rootChildren)) s.rootChildSnap = Object.freeze(prevRoot)

    emit({
      surfaceId: s.id,
      revision: s.revision,
      cause: "snapshot",
      placed: orderPlaced(s, placedSet),
      removed,
      updated: updated.filter((id) => !placedSet.has(id)),
      info: true,
    })
  }

  return {
    receive(raw) {
      if (disposed) return { outcome: "rejected", surfaceId: null, revision: null, code: "disposed", message: "Disposed." }
      let ev = raw
      if (typeof raw === "string") {
        try { ev = JSON.parse(raw) } catch { return { outcome: "rejected", surfaceId: null, revision: null, code: "invalid_json", message: "Invalid JSON." } }
      }
      if (!ev || typeof ev !== "object" || !ev.data || typeof ev.data.surfaceId !== "string") {
        return { outcome: "rejected", surfaceId: null, revision: null, code: "invalid_event", message: "Invalid event." }
      }
      const sid = ev.data.surfaceId
      if (ev.type === "surface.started") {
        const existing = surfaces.get(sid)
        if (existing) {
          reconcileSnapshot(existing, ev.data)
          return { outcome: "applied", surfaceId: sid, revision: existing.revision }
        }
        const s = {
          id: sid,
          epoch: ev.data.epoch ?? null,
          revision: ev.data.revision ?? 0,
          status: "streaming",
          error: undefined,
          data: ev.data.root.data !== undefined ? structuredClone(ev.data.root.data) : undefined,
          missing: checkRequires(ev.data.root.requires, catalog),
          fallback: ev.data.root.fallback,
          nodes: new Map(),
          rootChildren: [],
          rootChildSnap: EMPTY,
          inputs: new Map(),
          nodeActions: new Map(),
          infoSnap: null,
          view: null,
        }
        makeInfo(s)
        for (const ch of ev.data.root.children ?? []) insertSubtree(s, ch, sid, undefined)
        refreshChildSnap(s, sid)
        s.view = makeView(s)
        surfaces.set(sid, s)
        emit({ surfaceId: sid, revision: s.revision, cause: "opened", placed: [...s.rootChildren], removed: EMPTY, updated: EMPTY, info: true })
        return { outcome: "applied", surfaceId: sid, revision: s.revision }
      }
      const s = surfaces.get(sid)
      if (!s) return { outcome: "rejected", surfaceId: sid, revision: null, code: "inactive_surface", message: "Surface not started." }

      if (ev.type === "surface.updated") {
        s.revision = ev.data.nextRevision ?? s.revision + 1
        makeInfo(s)
        applyOpsInternal(s, ev.data.patch ?? [], "event")
        return { outcome: "applied", surfaceId: sid, revision: s.revision }
      }
      if (ev.type === "surface.completed") {
        s.status = "completed"
        s.revision = ev.data.revision ?? s.revision
        makeInfo(s)
        const updated = refreshActionNodes(s)
        emit({ surfaceId: sid, revision: s.revision, cause: "status", placed: EMPTY, removed: EMPTY, updated, info: true })
        return { outcome: "applied", surfaceId: sid, revision: s.revision }
      }
      if (ev.type === "surface.failed") {
        s.status = "failed"
        s.error = ev.data.error
        s.revision = ev.data.revision ?? s.revision
        makeInfo(s)
        const updated = refreshActionNodes(s)
        emit({ surfaceId: sid, revision: s.revision, cause: "status", placed: EMPTY, removed: EMPTY, updated, info: true })
        return { outcome: "applied", surfaceId: sid, revision: s.revision }
      }
      if (ev.type === "surface.action") {
        settleAction(ev.data.actionId, { status: ev.data.status, message: ev.data.message })
        return { outcome: "applied", surfaceId: sid, revision: s.revision }
      }
      return { outcome: "ignored", surfaceId: sid, revision: s.revision, code: "unsupported_event" }
    },
    surface: (id) => surfaces.get(id)?.view,
    surfaceIds: () => [...surfaces.keys()],
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    actions: (sid) => (sid ? actionList.filter((a) => a.surfaceId === sid) : [...actionList]),
    settleAction,
    retryAction(actionId) {
      const rec = actionMap.get(actionId)
      if (!rec) return { ok: false, code: "unknown_node", message: "Unknown action." }
      const s = surfaces.get(rec.surfaceId)
      if (!s) return { ok: false, code: "unknown_node", message: "Unknown surface." }
      s.nodeActions.delete(rec.nodeId)
      const e = s.nodes.get(rec.nodeId)
      if (e) buildViewNode(s, e)
      return s.view.act(rec.nodeId)
    },
    checkpoint: () => ({ format: "open-genui-checkpoint", version: 1, surfaces: [], actions: [...actionList] }),
    restore: () => ({ ok: true, surfaceIds: [] }),
    hello: () => ({ protocol: { min: 1, max: 2 }, catalog: catalog.id, components: Object.keys(catalog.components).map((c) => `${c}@1`), limits: {} }),
    close(sid) {
      const s = surfaces.get(sid)
      if (!s) return false
      surfaces.delete(sid)
      emit({ surfaceId: sid, revision: s.revision, cause: "closed", placed: EMPTY, removed: [...s.nodes.keys()], updated: EMPTY, info: true })
      return true
    },
    dispose() {
      disposed = true
      for (const sid of [...surfaces.keys()]) surfaces.delete(sid)
      listeners.clear()
    },
  }
}

export const createSurfaceSession = createFakeSurfaceSession
