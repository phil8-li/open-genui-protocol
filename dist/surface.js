import { actionId, corrects, intentOf, isSecretId, isSettled, Ledger, placeOf, placeOfRecord, randomBits, readOutcome, resolveArguments, sameArguments } from "./actions.js";
import { coreCatalog } from "./catalog.js";
import { accepts, holds, inputArgument, isOffered, ownedValue, problemOf, readCatalog, resolve, show } from "./components.js";
import { isNodeId, isTransition } from "./events.js";
import { isBinding, LiveTree } from "./live-tree.js";
import { cut, detach, equal, fail, Fault, isRecord, isTag, isWhole, jsonDepth, lookup, MAX_EVENT_BYTES, MAX_MESSAGE, readEvent, seal, textBytes, unsupportedOp } from "./protocol.js";
export { commonProps, coreCatalog } from "./catalog.js";
export { readProtocolEvent } from "./protocol.js";
export const DEFAULT_LIMITS = Object.freeze({
    maxSurfaces: 64, maxNodes: 10_000, maxDepth: 64, maxOps: 256, maxEventBytes: MAX_EVENT_BYTES, maxTextLength: 262_144, maxDataBytes: 1024 * 1024,
    maxHeldEvents: 64, maxHeldBytes: MAX_EVENT_BYTES, maxInputs: 1000, maxActions: 256,
});
const MAX_RETIRED = 16;
const MAX_CLOSED = 64;
const MAX_TIMER = 2 ** 31 - 1;
const NONE = Object.freeze([]);
const revisionOf = (event) => event.type === "surface.updated" ? event.data.baseRevision : event.data.revision;
const inputKey = (owns, nodeId) => `${owns} ${nodeId}`;
const systemClock = {
    now: () => Date.now(),
    schedule(run, ms) {
        const timer = setTimeout(run, ms);
        timer.unref?.();
        return () => clearTimeout(timer);
    },
};
function readLimits(partial) {
    const limits = { ...DEFAULT_LIMITS };
    for (const name of Object.keys(DEFAULT_LIMITS)) {
        const value = partial?.[name] ?? DEFAULT_LIMITS[name];
        if (!Number.isSafeInteger(value) || value < 0)
            throw new RangeError(`limits.${name} must be a whole number of 0 or more`);
        limits[name] = value;
    }
    return Object.freeze(limits);
}
export function createSurfaceSession(options = {}) {
    const { onAction, onSnapshotNeeded, onTrace, clock = systemClock, gapTimeoutMs = 1000, actionTimeoutMs = 60_000, resend = "never", scope: defaultScope } = options;
    const catalog = options.catalog ?? coreCatalog, components = readCatalog(catalog), limits = readLimits(options.limits);
    for (const [name, ms] of [["gapTimeoutMs", gapTimeoutMs], ["actionTimeoutMs", actionTimeoutMs]]) {
        if (typeof ms !== "number" || !(ms >= 0))
            throw new RangeError(`${name} must be a number of 0 or more`);
    }
    const allowed = options.allowActions && new Set(options.allowActions);
    const wireLimits = { maxBytes: limits.maxEventBytes, maxDepth: jsonDepth(limits.maxDepth), maxOps: limits.maxOps };
    const rules = {
        container: (type) => components.get(type)?.definition.children ?? !components.get(type),
        acts: (type) => components.get(type)?.definition.emits !== undefined,
        accepts(type, prop, value) {
            const rule = (components.get(type)?.rules ?? components.common).get(prop);
            return !rule || accepts(rule, value, true);
        },
    };
    const slots = new Map(), ledger = new Ledger(limits.maxActions);
    const closed = new Map();
    const scopes = new Map(), scopeOf = (id) => scopes.get(id) ?? defaultScope;
    const checkScope = (scope) => { if (scope !== undefined && !isTag(scope))
        throw new RangeError("A scope needs 1 to 128 letters, digits or . _ : @ / + -"); };
    checkScope(defaultScope);
    const { inputRetention = "scope" } = options, strict = inputRetention !== "scope";
    let listeners = NONE;
    let disposed = false, open = 0, heldBytes = 0, ids, salt;
    const jobs = [];
    let running = false;
    function later(job) {
        jobs.push(job);
        together(() => { });
    }
    function together(work) {
        if (running)
            return work();
        running = true;
        try {
            work();
            for (let next = jobs.shift(); next; next = jobs.shift())
                next();
        }
        finally {
            running = false;
        }
    }
    function deliver(change) {
        if (!change || !listeners.length)
            return;
        later(() => {
            const all = listeners;
            for (const listener of all) {
                if (listeners !== all && !listeners.includes(listener))
                    continue;
                try {
                    listener(change);
                }
                catch { }
            }
        });
    }
    function trace(entry) {
        if (!onTrace)
            return;
        const stamped = Object.freeze({ at: clock.now(), ...entry });
        later(() => { try {
            onTrace(stamped);
        }
        catch { } });
    }
    function changed(s, cause, updated, info, commit, meta) {
        if (info)
            s.info = undefined;
        const change = { surfaceId: s.id, revision: s.revision, cause, placed: commit?.placed ?? NONE, removed: commit?.removed ?? NONE,
            updated: updated.length ? Object.freeze(updated) : NONE, info };
        return Object.freeze(meta ? { ...change, meta } : change);
    }
    const schedule = (run, ms) => ms > MAX_TIMER ? () => { } : clock.schedule(run, ms);
    const shown = (s, entry) => show(entry.type, entry.props, !!entry.kids, s.tree.data, components);
    const offers = (s, { degraded }) => !degraded && !s.missing.length;
    function userValue(s, nodeId, component) {
        const owns = component?.definition.owns, owned = owns === undefined ? undefined : s.inputs.get(inputKey(owns, nodeId));
        return owned && holds(component, owned.value) ? owned : undefined;
    }
    function hasRow(s, table, id, read = shown) {
        const row = s.tree.get(id), look = row?.parent === table ? read(s, row) : undefined;
        return look?.type === "row" && !look.degraded;
    }
    function inputOf(s, entry, look) {
        const { component, props } = look, { owns } = component.definition;
        if (owns === undefined)
            return undefined;
        const owned = userValue(s, entry.id, component), server = ownedValue(component, props), value = owned ? owned.value : server;
        const problem = problemOf(props, value) ?? (isOffered(look, value, (id) => hasRow(s, entry, id)) ? undefined : "not_an_option");
        return Object.freeze({ value, source: owned ? "user" : server === null ? "none" : "server",
            ...(owned?.conflict ? { conflict: owned.conflict } : {}), ...(problem ? { problem } : {}), ...(owned?.secret || props.kind === "password" ? { secret: true } : {}) });
    }
    function intent(entry, { component, props }) {
        const { emits } = component.definition;
        if (!emits)
            return undefined;
        if (Object.hasOwn(props, "action"))
            return intentOf(entry.id, props.action, emits);
        return emits === "press" && !Object.hasOwn(entry.props, "action") ? intentOf(entry.id, undefined, emits) : undefined;
    }
    function prepare(s, entry, wanted) {
        const problems = [], sent = new Map();
        let secret = false, blank = false;
        const { args, missing } = resolveArguments(wanted.args, s.tree.data, (nodeId) => {
            const target = s.tree.get(nodeId), look = target && shown(s, target);
            const input = look && offers(s, look) && (!strict || onScreen(s, target)) ? inputOf(s, target, look) : undefined;
            if (look && input) {
                const { owns } = look.component.definition, key = inputKey(owns, nodeId);
                sent.set(key, input.value);
                if (look.props.kind === "password" || s.inputs.get(key)?.secret) {
                    secret = true;
                    blank ||= !input.value;
                }
                if (input.problem)
                    problems.push(Object.freeze({ nodeId, code: input.problem }));
                return inputArgument(input.value, look.props.kind === "number", look.component.rules.get(owns)?.type === "boolean");
            }
            if (!strict && !target)
                for (const [key, owned] of s.inputs)
                    if (owned.nodeId === nodeId) {
                        sent.set(key, owned.value);
                        secret ||= owned.secret;
                        blank ||= owned.secret && !owned.value;
                        return inputArgument(owned.value, owned.number, typeof owned.value === "boolean");
                    }
            return undefined;
        });
        const salted = secret && !wanted.repeat && wanted.key === undefined, extra = wanted.repeat ? randomBits() : salted ? salt ??= randomBits() : undefined;
        return { id: actionId(s.id, s.epoch, entry.id, wanted, args, extra, salted, s.scope), args, missing, problems, sent, secret, blank };
    }
    function sentBefore(s, entry, wanted, place, prepared) {
        const same = ({ record }) => record.name === wanted.name;
        if (!ledger.has(place))
            return undefined;
        if (wanted.repeat)
            return ledger.last(place, same);
        return ledger.get((prepared ?? prepare(s, entry, wanted)).id) ?? ledger.last(place, (item) => item.opaque && isSecretId(item.record.id) && same(item));
    }
    function blocked(s, { props }, { name }) {
        if (props.disabled === true || !onAction || (allowed && !allowed.has(name)) || s.status === "failed")
            return "off";
        return s.status === "completed" || props.liveAction === true ? undefined : "waiting";
    }
    function actionOf(s, entry, look) {
        const wanted = intent(entry, look);
        if (!wanted)
            return undefined;
        const place = placeOf(s.id, s.epoch, entry.id), record = sentBefore(s, entry, wanted, place)?.record, last = ledger.answers.get(place)?.record, status = record?.status;
        const failed = status === "failed" || status === "rejected";
        const state = status && !failed && !wanted.repeat ? (status === "succeeded" ? "done" : status) : blocked(s, look, wanted) ?? (failed ? "failed" : "ready");
        return Object.freeze({ name: wanted.name, state, ...(record?.message ? { message: record.message } : {}),
            ...(last ? { last: Object.freeze({ id: last.id, ...readOutcome(last) }) } : {}) });
    }
    function build(s, entry) {
        const look = shown(s, entry), offered = offers(s, look), input = offered ? inputOf(s, entry, look) : undefined, action = offered ? actionOf(s, entry, look) : undefined;
        if (look.type === "table" && input?.value)
            s.pickers.add(entry);
        return Object.freeze({ id: entry.id, type: look.type, props: look.props,
            ...(look.degraded ? { degraded: look.degraded } : {}), ...(input ? { input } : {}), ...(action ? { action } : {}) });
    }
    const viewOf = (s, entry) => entry.view ??= build(s, entry);
    function review(s, entries, updated, unseen) {
        for (const entry of entries) {
            if (entry.view) {
                const next = build(s, entry);
                if (equal(entry.view, next))
                    continue;
                entry.view = next;
            }
            else if (!unseen)
                continue;
            updated.push(entry.id);
        }
    }
    function watch(s) {
        const entries = [...s.tree.acting];
        for (const entry of entries)
            viewOf(s, entry);
        return entries;
    }
    function release(s, owned) { s.inputs.delete(inputKey(owned.owns, owned.nodeId)); }
    function syncInput(s, entry) {
        const component = components.get(entry.type), owned = userValue(s, entry.id, component);
        if (!component || !owned)
            return;
        const { props } = resolve(entry.props, s.tree.data, component.rules), server = ownedValue(component, props);
        if (!owned.secret && props.kind === "password") {
            owned.secret = true;
            const key = inputKey(owned.owns, owned.nodeId);
            for (const item of ledger.all()) {
                if (item.record.surfaceId === s.id && (item.restored || item.sent?.has(key)))
                    item.secret = true;
            }
        }
        owned.number = props.kind === "number";
        if (server === owned.server)
            return;
        if (owned.accepted)
            return release(s, owned);
        if (owned.server !== undefined)
            owned.conflict = server === owned.value ? undefined : Object.freeze({ value: server, revision: s.revision });
        owned.server = server;
    }
    function onScreen(s, node) {
        for (let entry = node; entry !== s.tree.root; entry = entry.parent) {
            const { props, type } = shown(s, entry);
            if (props.hidden === true || (entry !== node && !rules.container(type)))
                return false;
        }
        return true;
    }
    function outlived(s, owned) {
        if (!strict)
            return false;
        const found = ownedOf(s, owned.nodeId);
        return found?.owned !== owned || !onScreen(s, found.entry);
    }
    function writes(s, { nodeId, owns }, op) {
        if (op.op === "data") {
            const source = s.tree.get(nodeId)?.props[owns];
            return isBinding(source) && (source.$bind === op.path || source.$bind.startsWith(`${op.path}/`));
        }
        return op.op === "set" && op.nodeId === nodeId ? (!!op.props && Object.hasOwn(op.props, owns)) || !!op.unset?.includes(owns)
            : op.op === "append" && op.nodeId === nodeId && (op.prop ?? "text") === owns;
    }
    function absorb(s, commit, patch) {
        const updated = [];
        if (ledger.answers.size)
            for (const nodeId of commit.removed)
                ledger.show(placeOf(s.id, s.epoch, nodeId));
        if (s.inputs.size) {
            for (const entry of commit.updated)
                syncInput(s, entry);
            for (const entry of commit.fresh)
                syncInput(s, entry);
            for (const owned of s.inputs.values()) {
                if (!outlived(s, owned) && (!owned.accepted || !patch.some((op) => writes(s, owned, op))))
                    continue;
                release(s, owned);
                const entry = s.tree.get(owned.nodeId);
                if (entry)
                    review(s, [entry], updated, true);
            }
        }
        review(s, updated.length ? commit.updated.filter((entry) => !updated.includes(entry.id)) : commit.updated, updated, true);
        const pick = (table) => {
            const input = table.view?.input;
            if (s.tree.get(table.id) !== table || !input?.value)
                s.pickers.delete(table);
            else if (hasRow(s, table, String(input.value), viewOf) === (input.problem === "not_an_option"))
                review(s, [table], updated, false);
        };
        if (s.pickers.size) {
            if (commit.placed.length || commit.removed.length)
                s.pickers.forEach(pick);
            else
                for (const { id, parent } of commit.updated)
                    if (parent && s.pickers.has(parent) && parent.view?.input?.value === id)
                        pick(parent);
        }
        if (strict)
            review(s, s.tree.acting, updated, false);
        else if (s.tree.senders.size)
            for (const id of [...updated, ...commit.removed, ...commit.fresh.map((entry) => entry.id)])
                review(s, s.tree.senders.get(id) ?? NONE, updated, false);
        return updated;
    }
    function setInput(s, nodeId, value) {
        const entry = s.closed ? undefined : s.tree.get(nodeId), look = entry && shown(s, entry);
        if (!entry || !look || !offers(s, look) || look.component.definition.owns === undefined || !holds(look.component, value))
            return false;
        if ((typeof value === "string" && value.length > limits.maxTextLength) || (strict && !onScreen(s, entry)))
            return false;
        const { owns } = look.component.definition, key = inputKey(owns, nodeId), owned = userValue(s, nodeId, look.component);
        if (owned) {
            if (owned.value === value)
                return true;
            owned.value = value;
            owned.accepted = false;
            if (value === owned.server)
                owned.conflict = undefined;
        }
        else {
            if (!s.inputs.has(key) && s.inputs.size >= limits.maxInputs) {
                const old = [...s.inputs.values()].find((other) => other.accepted && !s.tree.get(other.nodeId));
                if (!old)
                    return false;
                release(s, old);
            }
            s.inputs.set(key, { nodeId, owns, value, server: ownedValue(look.component, look.props), conflict: undefined, accepted: false, secret: look.props.kind === "password", number: look.props.kind === "number" });
        }
        inputChanged(s, entry, "set");
        return true;
    }
    const inputChanged = (s, entry, outcome) => together(() => {
        const updated = [];
        review(s, [entry], updated, true);
        review(s, s.tree.senders.get(entry.id) ?? NONE, updated, false);
        trace({ kind: "input", outcome, surfaceId: s.id, revision: s.revision, ids: [entry.id] });
        deliver(changed(s, "input", updated, false));
    });
    function ownedOf(s, nodeId) {
        const entry = s.closed ? undefined : s.tree.get(nodeId), look = entry && shown(s, entry);
        const owned = look && offers(s, look) ? userValue(s, nodeId, look.component) : undefined;
        return entry && owned && { entry, owned };
    }
    function clearInput(s, nodeId, outcome) {
        const found = ownedOf(s, nodeId);
        if (!found)
            return false;
        release(s, found.owned);
        inputChanged(s, found.entry, outcome);
        return true;
    }
    const refuse = (s, nodeId, code, message, problems) => {
        trace({ kind: "action", outcome: "refused", surfaceId: s?.id ?? null, code, ids: s?.tree.get(nodeId) || ledger.get(nodeId) ? [nodeId] : NONE });
        return Object.freeze({ ok: false, code, message, ...(problems?.length ? { problems: Object.freeze(problems) } : {}) });
    };
    function act(s, nodeId) {
        if (disposed || s.closed)
            return refuse(undefined, nodeId, "disposed", "The surface is closed. Open it again with a new surface.started.");
        const entry = s.tree.get(nodeId);
        if (!entry)
            return refuse(s, nodeId, "unknown_node", `The surface has no node "${nodeId}". Read the ids again with getChildIds.`);
        const look = shown(s, entry), wanted = offers(s, look) ? intent(entry, look) : undefined;
        if (!wanted)
            return refuse(s, nodeId, "no_action", `Node "${nodeId}" offers no action. Only a node whose view has "action" can act.`);
        const prepared = prepare(s, entry, wanted), last = sentBefore(s, entry, wanted, placeOf(s.id, s.epoch, nodeId), prepared);
        const old = !wanted.repeat || (last?.record.status === "failed" && last.record.args && sameArguments(last.record.args, prepared.args)) ? last : undefined;
        if (old?.record.args && !(strict && prepared.missing !== undefined) && !sameArguments(old.record.args, prepared.args)) {
            return refuse(s, nodeId, "key_conflict", `The key of "${wanted.name}" was already used with other arguments. Send a new key for a new action.`);
        }
        if (old?.record.status === "pending")
            return refuse(s, nodeId, "pending", `"${wanted.name}" is running. Wait for its result.`);
        if (old?.record.status === "succeeded")
            return refuse(s, nodeId, "already_done", `"${wanted.name}" is done. Change an argument, or let the producer send repeat: true.`);
        if (look.props.disabled === true)
            return refuse(s, nodeId, "disabled", `Node "${nodeId}" is disabled. Wait for the producer to enable it.`);
        if (s.status === "failed")
            return refuse(s, nodeId, "disabled", "The surface failed. Wait for a new surface.started.");
        if (!onAction || (allowed && !allowed.has(wanted.name)))
            return refuse(s, nodeId, "not_allowed", `"${wanted.name}" may not run here. Pass onAction, and add the name to allowActions.`);
        if (blocked(s, look, wanted))
            return refuse(s, nodeId, "waiting", "The surface still changes. Wait for surface.completed, or let the producer send liveAction: true.");
        if (old?.record.status === "unknown" && resend === "never") {
            return refuse(s, nodeId, "outcome_unknown", `The result of "${wanted.name}" is unknown. Check with the service, then call settleAction or retryAction.`);
        }
        if (prepared.problems.length)
            return refuse(s, nodeId, "invalid_input", "Some values are missing or not valid. Correct the fields in problems.", prepared.problems);
        if (prepared.missing !== undefined)
            return refuse(s, nodeId, "invalid_input", `The argument "${prepared.missing}" has no value. Wait until its data or its field is there.`);
        if (old?.opaque && wanted.key !== undefined) {
            return refuse(s, nodeId, "key_conflict", `The arguments of "${wanted.name}" were not stored, so nobody can tell whether they are the same. Send a new key for a new action.`);
        }
        if (old?.opaque && prepared.blank)
            return refuse(s, nodeId, "invalid_input", "The password was not stored. Type it again.");
        if (old)
            return run(old, prepared);
        const room = ledger.makeRoom();
        if (!room)
            return refuse(s, nodeId, "max_actions", `${limits.maxActions} actions have no result yet. Settle one with settleAction.`);
        const record = Object.freeze({ id: prepared.id, surfaceId: s.id, ...(s.scope === undefined ? {} : { scope: s.scope }), epoch: s.epoch, nodeId, name: wanted.name, args: prepared.args,
            revision: s.revision, attempt: 0, status: "pending", createdAt: clock.now() });
        const item = { record, secret: prepared.secret, opaque: false };
        ledger.add(item);
        together(() => {
            if (room !== true)
                actionChanged(room);
            run(item, prepared);
        });
        return Object.freeze({ ok: true, action: item.record });
    }
    function run(item, { args, sent, secret }) {
        const { message: _message, ...record } = item.record, attempt = record.attempt + 1;
        item.record = Object.freeze({ ...record, args, attempt, status: "pending" });
        item.sent = sent;
        item.secret = secret || (item.secret && !item.opaque);
        item.opaque = false;
        ledger.show(placeOfRecord(item.record));
        const earlier = item.controller, controller = item.controller = new AbortController(), { id } = record;
        item.cancelTimer = schedule(() => {
            if (item.record.status !== "pending" || item.record.attempt !== attempt)
                return;
            item.record = Object.freeze({ ...item.record, status: "unknown" });
            actionChanged(item);
        }, actionTimeoutMs);
        earlier?.abort();
        actionChanged(item);
        later(() => {
            if (ledger.get(id) !== item || item.record.status !== "pending" || item.record.attempt !== attempt)
                return;
            const request = Object.freeze({ id, surfaceId: record.surfaceId, ...(record.scope === undefined ? {} : { scope: record.scope }), epoch: record.epoch, nodeId: record.nodeId, name: record.name, args, revision: record.revision, attempt });
            const finished = (value) => {
                if (ledger.get(id) === item && (item.record.attempt === attempt || readOutcome(value)?.status === "succeeded"))
                    settle(item, value);
            };
            const failed = (error) => finished({ status: "failed", message: error instanceof Error && error.message });
            try {
                const answer = onAction(request, { signal: controller.signal });
                if (isRecord(answer) && "then" in answer)
                    Promise.resolve(answer).then(finished, failed);
                else
                    finished(answer);
            }
            catch (error) {
                failed(error);
            }
        });
        return Object.freeze({ ok: true, action: item.record });
    }
    function settle(item, value) {
        const { message: _message, ...record } = item.record, outcome = readOutcome(value);
        if (!outcome || !corrects(outcome, record))
            return false;
        item.cancelTimer?.();
        item.record = Object.freeze({ ...record, ...outcome });
        ledger.show(placeOfRecord(item.record), item);
        const s = slots.get(record.surfaceId)?.surface;
        if (outcome.status === "succeeded" && s)
            for (const [key, value] of item.sent ?? sentValues(s, item.record)) {
                const owned = s.inputs.get(key);
                if (owned?.value === value)
                    owned.accepted = true;
            }
        actionChanged(item);
        return true;
    }
    function* sentValues(s, { nodeId, name, args }) {
        const entry = s.tree.get(nodeId), wanted = entry && intent(entry, shown(s, entry));
        if (!wanted || wanted.name !== name || !args)
            return;
        for (const [arg, source] of Object.entries(wanted.args))
            for (const [key, owned] of s.inputs) {
                if (isRecord(source) && owned.nodeId === source.$input && inputArgument(owned.value, owned.number, typeof owned.value === "boolean") === args[arg])
                    yield [key, owned.value];
            }
    }
    const actionChanged = ({ record }) => together(() => {
        trace({ kind: "action", outcome: record.status, surfaceId: record.surfaceId, ids: [record.id, record.nodeId] });
        const s = slots.get(record.surfaceId)?.surface;
        if (!s)
            return;
        const entry = s.tree.get(record.nodeId), updated = [];
        if (entry)
            review(s, [entry], updated, true);
        deliver(changed(s, "action", updated, false));
    });
    function retryAction(id) {
        const item = ledger.get(id), record = item?.record, s = record && slots.get(record.surfaceId)?.surface;
        if (disposed)
            return refuse(s, id, "disposed", "The session is disposed. Create a new one.");
        if (!item || !record)
            return refuse(s, id, "no_action", "There is no action with this id. Read the ids with actions().");
        if (record.status === "pending")
            return refuse(s, id, "pending", `"${record.name}" is running. Wait for its result.`);
        if (record.status === "succeeded")
            return refuse(s, id, "already_done", `"${record.name}" is done.`);
        if (!onAction || (allowed && !allowed.has(record.name)))
            return refuse(s, id, "not_allowed", `"${record.name}" may not run here. Pass onAction, and add the name to allowActions.`);
        if (record.args)
            return run(item, { args: record.args, secret: item.secret, sent: item.sent ?? new Map(s ? sentValues(s, record) : []) });
        const entry = s?.tree.get(record.nodeId), wanted = entry && intent(entry, shown(s, entry));
        const prepared = wanted && record.epoch === s.epoch && wanted.name === record.name ? prepare(s, entry, wanted) : undefined;
        if (!prepared || prepared.problems.length || prepared.missing !== undefined || wanted.key !== undefined ||
            (isSecretId(id) ? !prepared.secret || prepared.blank || wanted.repeat : prepared.id !== id)) {
            return refuse(s, id, "invalid_input", "The arguments of this action were not stored. Fill in the form again, then retry.", prepared?.problems);
        }
        return run(item, prepared);
    }
    const at = (code, message) => ({ outcome: "rejected", code, message });
    const stale = (code, message) => ({ outcome: "stale", code, message });
    const again = (s) => `Send a new surface.started for "${s.id}" at revision ${s.revision} or later.`;
    const askForSnapshot = (slot, reason, epoch, revision) => together(() => {
        slot.cancelTimer?.();
        slot.cancelTimer = undefined;
        const request = Object.freeze({ surfaceId: slot.id, epoch, revision, reason });
        slot.asked = { request, at: clock.now() };
        setWaiting(slot, "snapshot");
        trace({ kind: "snapshot_request", outcome: "asked", surfaceId: slot.id, revision, code: reason });
        if (onSnapshotNeeded)
            later(() => {
                if (slots.get(slot.id) !== slot || slot.waiting !== "snapshot" || slot.asked?.request !== request)
                    return;
                try {
                    onSnapshotNeeded(request);
                }
                catch { }
            });
    });
    function askAgain(slot) {
        const { waiting, asked } = slot;
        if (waiting === "snapshot" && asked && clock.now() - asked.at >= Math.max(1000, 10 * gapTimeoutMs)) {
            askForSnapshot(slot, asked.request.reason, asked.request.epoch, asked.request.revision);
        }
    }
    function setWaiting(slot, waiting) {
        if (slot.waiting === waiting)
            return;
        slot.waiting = waiting;
        if (slot.surface)
            deliver(changed(slot.surface, "status", NONE, true));
    }
    function broke(slot, reason) {
        const s = slot.surface, place = `${s.epoch} ${s.revision}`;
        if (slot.broken && slot.place === place)
            return;
        const asked = slot.waiting === "snapshot" && slot.place === place;
        slot.broken = true;
        slot.place = place;
        if (!asked)
            askForSnapshot(slot, reason, s.epoch, s.revision);
    }
    function watchGap(slot) {
        const s = slot.surface;
        if (slot.broken)
            return;
        let next;
        for (const held of slot.held.values())
            if (!next || (s && held.epoch === s.epoch))
                next = held;
        if (!next) {
            slot.cancelTimer?.();
            slot.cancelTimer = undefined;
            slot.place = undefined;
            setWaiting(slot, "no");
            if (!s)
                slots.delete(slot.id);
            return;
        }
        const { epoch } = next, mine = s?.epoch === epoch, revision = s && mine ? s.revision : 0, place = `${epoch} ${mine ? revision : "start"}`;
        if (slot.place === place)
            return;
        slot.place = place;
        slot.cancelTimer?.();
        slot.cancelTimer = schedule(() => { if (slot.place === place && slot.held.size)
            askForSnapshot(slot, "revision_gap", epoch, revision); }, gapTimeoutMs);
        setWaiting(slot, "gap");
    }
    function dropHeld(slot, test) {
        for (const [key, held] of slot.held)
            if (test(held)) {
                slot.held.delete(key);
                heldBytes -= held.read.byteLength;
            }
    }
    function hold(slot, read, event) {
        const { surfaceId } = event.data, epoch = event.data.epoch ?? null, base = revisionOf(event);
        if (!slot) {
            if (slots.size - open >= limits.maxSurfaces)
                return at("max_held", `Events for ${limits.maxSurfaces} unknown surfaces wait already. Send the surface.started of "${surfaceId}" first.`);
            slots.set(surfaceId, slot = createSlot(surfaceId));
        }
        const key = `${epoch ?? ""} ${base} ${event.type}`, message = slot.surface
            ? `An earlier event is missing. The surface is at revision ${slot.surface.revision}.` : `The surface.started of "${surfaceId}" is missing.`;
        if (slot.held.has(key))
            return { outcome: "held", code: "revision_gap", message };
        if (slot.held.size >= limits.maxHeldEvents || heldBytes + read.byteLength > limits.maxHeldBytes) {
            if (slot.waiting !== "snapshot") {
                const s = slot.surface, mine = s?.epoch === epoch;
                slot.place = `${epoch} ${mine ? s.revision : "start"}`;
                askForSnapshot(slot, "max_held", epoch, mine ? s.revision : 0);
            }
            return at("max_held", `Too many events wait for "${surfaceId}". Send a new surface.started.`);
        }
        slot.held.set(key, { read, epoch, base });
        heldBytes += read.byteLength;
        return { outcome: "held", code: "revision_gap", message };
    }
    function dropOld(slot, { epoch, revision, retired }, over) {
        dropHeld(slot, (held) => held.epoch === epoch ? held.base < revision : held.epoch === null || held.epoch === over || retired.includes(held.epoch));
    }
    function nextHeld(slot) {
        const s = slot.surface;
        if (!s || !slot.held.size)
            return undefined;
        for (const type of ["surface.completed", "surface.failed", "surface.updated"]) {
            const held = slot.held.get(`${s.epoch ?? ""} ${s.revision} ${type}`);
            if (held) {
                dropHeld(slot, (other) => other === held);
                return held;
            }
        }
        return undefined;
    }
    function drain(surfaceId) {
        for (;;) {
            const slot = slots.get(surfaceId), held = slot && nextHeld(slot);
            if (held)
                report(held.read, advance(held.read, held.read.event));
            else {
                if (slot?.surface && slot.held.size)
                    dropOld(slot, slot.surface, slot.surface.epoch);
                if (slot)
                    watchGap(slot);
                return;
            }
        }
    }
    function advance(read, event) {
        const { data } = event, epoch = data.epoch ?? null, base = revisionOf(event), slot = slots.get(data.surfaceId), s = slot?.surface;
        if (!slot || !s) {
            const past = closed.get(data.surfaceId);
            if (past && (epoch === null || past.includes(epoch)))
                return stale(epoch === null ? "inactive_surface" : "retired_epoch", "The surface was closed. Send a new surface.started to open it again.");
            return hold(slot, read, event);
        }
        if (epoch !== s.epoch) {
            if (epoch === null)
                return stale("missing_epoch", `The event has no epoch, but the surface runs with epoch "${s.epoch}". Send the epoch with each event.`);
            if (s.retired.includes(epoch))
                return stale("retired_epoch", `The run "${epoch}" ended. Send events of the current run.`);
            return hold(slot, read, event);
        }
        if (base < s.revision)
            return stale("stale_revision", `The surface is already at revision ${s.revision}.`);
        if (base > s.revision)
            return hold(slot, read, event);
        if (s.status === "failed") {
            return event.type === "surface.failed" ? stale("stale_revision", "The surface has already failed.") : at("inactive_surface", `The surface failed. ${again(s)}`);
        }
        if (event.type !== "surface.updated") {
            const status = event.type === "surface.completed" ? "completed" : "failed", updated = [];
            if (s.status === status)
                return stale("stale_revision", "The surface is already completed.");
            const watched = watch(s);
            s.status = status;
            s.error = event.type === "surface.failed" ? event.data.error : undefined;
            review(s, watched, updated, false);
            return { outcome: "applied", change: changed(s, "status", updated, true, undefined, event.meta) };
        }
        const watched = s.status === "completed" ? watch(s) : undefined;
        let commit;
        try {
            if (read.must)
                fail("unsupported_op", unsupportedOp(read.must));
            commit = s.tree.apply(event.data.patch, read.longest);
        }
        catch (error) {
            if (!(error instanceof Fault))
                throw error;
            return at(error.code, `${error.message}. ${again(s)}`);
        }
        s.revision = event.data.nextRevision;
        s.status = "streaming";
        slot.broken = false;
        if (!slot.held.size)
            slot.waiting = "no";
        const updated = absorb(s, commit, event.data.patch);
        if (watched)
            review(s, watched.filter((entry) => s.tree.get(entry.id) === entry), updated, false);
        return { outcome: "applied", change: changed(s, "event", updated, true, commit, event.meta), invalid: onTrace && invalidNodes(s, commit) };
    }
    function start(read, event) {
        const { surfaceId: id, revision, root } = event.data, epoch = event.data.epoch ?? null;
        let slot = slots.get(id);
        const s = slot?.surface;
        if (!s) {
            if (epoch !== null && closed.get(id)?.includes(epoch))
                return stale("retired_epoch", `The surface was closed in the run "${epoch}". Start a new run with a new epoch.`);
            if (epoch === null && closed.has(id) && scopeOf(id) !== undefined)
                return stale("missing_epoch", "The surface was closed, and it has a scope. Send a new epoch with the start.");
            if (open >= limits.maxSurfaces)
                return at("max_surfaces", `${limits.maxSurfaces} surfaces are open. Close one first.`);
        }
        else if (epoch === null && s.epoch !== null)
            return stale("missing_epoch", `The start has no epoch, but the surface runs with epoch "${s.epoch}". Send the epoch with each event.`);
        else if (epoch !== null && s.retired.includes(epoch))
            return stale("retired_epoch", `The run "${epoch}" ended. Send events of the current run.`);
        else if (epoch === s.epoch && revision <= s.revision) {
            const wanted = slot.waiting === "snapshot" || s.status === "failed";
            if (!wanted || (epoch !== null && revision !== s.revision))
                return stale("stale_revision", `The surface is already at revision ${s.revision}.`);
        }
        slot ??= createSlot(id);
        const next = s ?? createSurface(slot), watched = s && watch(s), wasMissing = next.missing.length > 0;
        let commit;
        try {
            commit = next.tree.reset(root.children, root.data, read.longest);
        }
        catch (error) {
            if (!(error instanceof Fault))
                throw error;
            return at(error.code, `${error.message}. ${s ? again(s) : "Send a corrected surface.started."}`);
        }
        if (s && s.epoch !== epoch && s.epoch !== null)
            s.retired = [...s.retired, s.epoch].slice(-MAX_RETIRED);
        if (!s)
            next.retired = [...closed.get(id) ?? []];
        const over = slot.waiting === "snapshot" ? slot.asked.request.epoch : epoch;
        next.epoch = epoch;
        next.revision = revision;
        next.status = "streaming";
        next.error = undefined;
        readRoot(next, root);
        dropOld(slot, next, over);
        slot.broken = false;
        slot.place = undefined;
        slot.cancelTimer?.();
        slot.cancelTimer = undefined;
        if (!slot.held.size)
            slot.waiting = "no";
        const updated = absorb(next, commit, NONE);
        if (watched)
            review(next, watched.filter((entry) => next.tree.get(entry.id) === entry), updated, false);
        if (s && wasMissing !== next.missing.length > 0)
            review(next, next.tree.entries(), updated, false);
        if (!s)
            install(slot, next);
        return { outcome: "applied", change: changed(next, s ? "snapshot" : "opened", updated, true, commit, event.meta), invalid: onTrace && invalidNodes(next, commit) };
    }
    function readRoot(s, { requires, fallback }) {
        s.requires = requires;
        s.fallback = fallback;
        s.missing = Object.freeze(requires?.filter((name) => !components.meets(name)) ?? []);
    }
    function install(slot, s) {
        slot.surface = s;
        slots.set(s.id, slot);
        closed.delete(s.id);
        open++;
        ids = undefined;
    }
    function invalidNodes(s, commit) {
        const found = new Set(commit.invalid);
        for (const entry of [...commit.updated, ...commit.fresh])
            if (shown(s, entry).invalid.length)
                found.add(entry.id);
        return [...found];
    }
    const report = (read, step) => together(() => {
        const { event, skipped } = read, { surfaceId } = event.data, slot = slots.get(surfaceId);
        if (slot && (step.outcome === "held" || step.outcome === "rejected"))
            askAgain(slot);
        if (onTrace) {
            const base = { kind: "event", surfaceId, ...(slot?.surface ? { revision: slot.surface.revision } : {}), eventType: event.type };
            trace({ ...base, outcome: step.outcome, ...(step.code ? { code: step.code } : {}), ...(skipped.length ? { skipped } : {}), ...(event.meta ? { meta: event.meta } : {}) });
            if (step.invalid?.length)
                trace({ ...base, outcome: step.outcome, code: "invalid_property", ids: step.invalid.slice(0, 100) });
        }
        deliver(step.change);
        if (step.outcome === "rejected" && slot?.surface && step.code !== "inactive_surface" && step.code !== "max_held")
            broke(slot, step.code);
    });
    function receive(raw) {
        if (disposed)
            return { outcome: "rejected", surfaceId: null, revision: null, code: "disposed", message: "The session is disposed. Create a new one." };
        const read = readEvent(raw, wireLimits);
        if (!read.ok)
            return unreadable(read);
        const { event, skipped } = read, { surfaceId } = event.data;
        let step;
        if (event.type === "surface.action") {
            const item = ledger.get(event.data.actionId);
            step = item?.record.surfaceId !== surfaceId ? { outcome: "ignored", code: "unknown_action", message: "No action with this id waits here. Send the id of the request." }
                : settle(item, event.data) ? { outcome: "applied" } : stale("stale_revision", "The action already has a result.");
        }
        else
            step = event.type === "surface.started" ? start(read, event) : advance(read, event);
        report(read, step);
        drain(surfaceId);
        return Object.freeze({ outcome: step.outcome, surfaceId, revision: slots.get(surfaceId)?.surface?.revision ?? null,
            ...(step.code ? { code: step.code, message: step.message } : {}), ...(skipped.length ? { skipped: Object.freeze(skipped) } : {}) });
    }
    function unreadable({ code, message, surfaceId, epoch, base }) {
        const slot = surfaceId === null ? undefined : slots.get(surfaceId), s = slot?.surface;
        const outcome = code === "unsupported_event" ? "ignored" : "rejected";
        together(() => {
            trace({ kind: "event", outcome, surfaceId, ...(s ? { revision: s.revision } : {}), code });
            if (s && base === s.revision && epoch === s.epoch && s.status !== "failed")
                broke(slot, code);
            if (slot)
                askAgain(slot);
        });
        return Object.freeze({ outcome, surfaceId, revision: slots.get(surfaceId)?.surface?.revision ?? null, code, message });
    }
    function setScope(id, scope) {
        checkScope(scope);
        if (!isNodeId(id))
            throw new RangeError("setScope needs the id of a surface");
        if (disposed || (scope ?? defaultScope) === scopeOf(id))
            return false;
        if (scope === undefined)
            scopes.delete(id);
        else
            scopes.set(id, scope);
        close(id);
        return true;
    }
    const createSlot = (id) => ({ id, surface: undefined, held: new Map(), waiting: "no", broken: false, place: undefined, asked: undefined, cancelTimer: undefined });
    function createSurface(slot) {
        const { id } = slot, tree = new LiveTree(id, limits, rules), scope = scopeOf(id);
        const s = {
            id, scope, tree, slot, inputs: new Map(), pickers: new Set(), epoch: null, revision: 0, status: "streaming", error: undefined, requires: undefined, missing: NONE, fallback: undefined,
            retired: [], info: undefined, wire: undefined, closed: false,
            view: Object.freeze({
                id,
                get size() { return tree.size; },
                info: () => s.info ??= Object.freeze({ id, ...(scope === undefined ? {} : { scope }), epoch: s.epoch, revision: s.revision, status: s.status, ...(s.error ? { error: s.error } : {}),
                    waiting: slot.waiting, missing: s.missing, ...(s.fallback === undefined ? {} : { fallback: s.fallback }) }),
                getNode(nodeId) {
                    const entry = tree.get(nodeId);
                    return entry && viewOf(s, entry);
                },
                getChildIds(nodeId) {
                    const entry = nodeId === id ? tree.root : tree.get(nodeId);
                    return entry ? tree.childIds(entry) : NONE;
                },
                getParentId: (nodeId) => tree.get(nodeId)?.parent.id,
                getNextId(nodeId) {
                    const entry = tree.get(nodeId);
                    return entry && entry.parent.kids[tree.position(entry) + 1]?.id;
                },
                getData: (pointer = "") => lookup(tree.data, pointer),
                snapshot: () => snapshot(s),
                inputs() {
                    const found = [], visit = (entry) => {
                        const input = viewOf(s, entry).input;
                        if (input)
                            found.push(Object.freeze({ nodeId: entry.id, ...input }));
                        entry.kids?.forEach(visit);
                    };
                    tree.root.kids.forEach(visit);
                    return Object.freeze(found);
                },
                setInput: (nodeId, value) => setInput(s, nodeId, value),
                clearInput: (nodeId) => clearInput(s, nodeId, "cleared"),
                resolveConflict(nodeId, keep) {
                    const found = ownedOf(s, nodeId);
                    if (!found?.owned.conflict)
                        return false;
                    if (keep === "theirs")
                        return clearInput(s, nodeId, "theirs");
                    found.owned.conflict = undefined;
                    inputChanged(s, found.entry, "mine");
                    return true;
                },
                act: (nodeId) => act(s, nodeId),
            }),
        };
        return s;
    }
    function snapshot(s) {
        const children = s.tree.snapshot().children, { data } = s.tree, { wire } = s;
        if (wire && wire.children === children && wire.data === data && wire.requires === s.requires && wire.fallback === s.fallback)
            return wire;
        return s.wire = Object.freeze({ children, ...(data === undefined ? {} : { data }), ...(s.requires ? { requires: s.requires } : {}), ...(s.fallback === undefined ? {} : { fallback: s.fallback }) });
    }
    function close(id) {
        const slot = slots.get(id), s = slot?.surface;
        if (slot) {
            slots.delete(id);
            slot.cancelTimer?.();
            dropHeld(slot, () => true);
        }
        const ending = [...ledger.all()].filter((item) => item.record.surfaceId === id);
        for (const item of ending)
            ledger.delete(item, false);
        const abort = () => { for (const item of ending)
            item.controller?.abort(); };
        if (!s) {
            abort();
            return false;
        }
        open--;
        ids = undefined;
        s.closed = true;
        closed.set(id, (s.epoch === null ? s.retired : [...s.retired, s.epoch]).slice(-MAX_RETIRED));
        if (closed.size > MAX_CLOSED)
            closed.delete(closed.keys().next().value);
        together(() => {
            deliver(Object.freeze({ ...changed(s, "closed", NONE, true), removed: Object.freeze(Array.from(s.tree.entries(), (entry) => entry.id)) }));
            abort();
        });
        return true;
    }
    function checkpoint({ inputs = true } = {}) {
        const surfaces = [];
        for (const { surface: s } of slots.values())
            if (s) {
                const values = inputs ? [...s.inputs.values()].filter(({ secret }) => !secret) : [];
                surfaces.push({ id: s.id, ...(s.scope === undefined ? {} : { scope: s.scope }), epoch: s.epoch, revision: s.revision, status: s.status, ...(s.error ? { error: s.error } : {}), root: snapshot(s), retired: [...s.retired],
                    inputs: values.map(({ nodeId, owns, value, accepted, conflict, server, number }) => {
                        const here = components.get(s.tree.get(nodeId)?.type ?? "")?.definition.owns === owns;
                        return { nodeId, owns, value, ...(accepted ? { accepted } : {}), ...(conflict ? { conflict } : {}),
                            ...(here || server === undefined ? {} : { server }), ...(here || !number ? {} : { number }) };
                    }) });
            }
        return { format: "open-genui-checkpoint", version: 1, surfaces,
            actions: Array.from(ledger.all(), (item) => ({ ...item.record, args: item.secret || !inputs ? null : item.record.args, last: ledger.answers.get(placeOfRecord(item.record)) === item })) };
    }
    function restore(raw) {
        const refused = (code, message) => {
            trace({ kind: "restore", outcome: "rejected", surfaceId: null, code });
            return Object.freeze({ ok: false, code, message });
        };
        if (disposed)
            return refused("invalid_checkpoint", "The session is disposed. Create a new one.");
        const made = [], actions = [];
        try {
            const { value } = detach(raw, Math.min(limits.maxEventBytes * (limits.maxSurfaces + 1), 2 ** 29), 2 * wireLimits.maxDepth + 32);
            if (!isRecord(value) || value.format !== "open-genui-checkpoint" || !Number.isSafeInteger(value.version))
                return refused("invalid_checkpoint", "This is not a checkpoint. Pass the result of checkpoint().");
            if (value.version !== 1)
                return refused("unsupported_checkpoint", `This version reads checkpoint version 1, not ${value.version}. Keep the stored checkpoint and use a newer version of the package.`);
            if (!Array.isArray(value.surfaces) || !Array.isArray(value.actions))
                return refused("invalid_checkpoint", "The checkpoint has no surfaces or no actions.");
            seal(value, 2 * wireLimits.maxDepth + 32);
            const surfaces = value.surfaces;
            for (const saved of surfaces)
                made.push(readSurface(saved));
            for (const saved of value.actions)
                actions.push(readAction(saved));
            if (new Set(made.map(({ id }) => id)).size < made.length)
                return refused("invalid_checkpoint", "The checkpoint has one surface twice.");
            if (made.some((s, i) => s.scope !== surfaces[i].scope) || actions.some(({ record }) => record.scope !== scopeOf(record.surfaceId))) {
                return refused("scope_mismatch", "The checkpoint is from another scope. Check its owner before restoring it.");
            }
            for (const { id } of made)
                if (slots.get(id)?.surface)
                    return refused("surface_exists", `Surface "${id}" is open. Close it before the restore.`);
            if (open + made.length > limits.maxSurfaces)
                return refused("invalid_checkpoint", `The checkpoint opens more than ${limits.maxSurfaces} surfaces.`);
        }
        catch (error) {
            return refused("invalid_checkpoint", `The checkpoint cannot be used: ${error instanceof Fault ? error.message : "It cannot be read as plain JSON."}`);
        }
        const unsettled = [...ledger.all(), ...actions].filter(({ record }) => !isSettled(record)).length;
        if (unsettled > limits.maxActions)
            return refused("invalid_checkpoint", `The checkpoint has more than ${limits.maxActions} actions without a result.`);
        together(() => {
            const touched = [];
            for (const { last, ...item } of actions)
                if (!ledger.get(item.record.id)) {
                    const room = ledger.makeRoom();
                    if (typeof room === "object")
                        touched.push(room);
                    if (!room)
                        continue;
                    ledger.add(item);
                    if (last)
                        ledger.show(placeOfRecord(item.record), isSettled(item.record) ? item : undefined);
                    if (slots.get(item.record.surfaceId)?.surface)
                        touched.push(item);
                }
            trace({ kind: "restore", outcome: "restored", surfaceId: null, ids: made.slice(0, 100).map(({ id }) => id) });
            for (const s of made)
                install(s.slot, s);
            for (const s of made)
                deliver(Object.freeze({ ...changed(s, "opened", NONE, true), placed: Object.freeze([...s.view.getChildIds(s.id)].reverse()) }));
            for (const item of touched)
                actionChanged(item);
        });
        for (const { id } of made)
            drain(id);
        return Object.freeze({ ok: true, surfaceIds: Object.freeze(made.map(({ id }) => id)) });
    }
    function readSurface(saved) {
        const bad = (what) => fail("invalid_event", `The checkpoint has a surface with a bad ${what}.`);
        if (!isRecord(saved) || !isNodeId(saved.id))
            return bad("id");
        const { id, epoch, revision, status, error, root, retired, inputs } = saved;
        if (epoch !== null && !isNodeId(epoch))
            bad("epoch");
        if (saved.scope !== undefined && !isTag(saved.scope))
            bad("scope");
        const read = readEvent({ v: 2, type: "surface.started", data: { surfaceId: id, revision, root } }, { ...wireLimits, maxBytes: Number.MAX_SAFE_INTEGER, maxDepth: 2 * wireLimits.maxDepth });
        if (!read.ok)
            return fail(read.code, read.message);
        if (status !== "streaming" && status !== "completed" && status !== "failed")
            bad("status");
        if (error !== undefined && (!isRecord(error) || !isTag(error.code) || !isMessage(error.message)))
            bad("error");
        if (!Array.isArray(retired) || !retired.every(isNodeId))
            return bad("list of retired epochs");
        if (!Array.isArray(inputs) || inputs.length > limits.maxInputs)
            return bad("list of inputs");
        const { data } = read.event;
        const s = createSurface(slots.get(id) ?? createSlot(id));
        s.tree.reset(data.root.children, data.root.data, read.longest);
        readRoot(s, data.root);
        const past = new Set(retired);
        for (const run of closed.get(id) ?? []) {
            past.delete(run);
            past.add(run);
        }
        if (typeof epoch === "string")
            past.delete(epoch);
        Object.assign(s, { epoch, revision: data.revision, status, retired: [...past].slice(-MAX_RETIRED) });
        if (isRecord(error))
            s.error = Object.freeze({ code: error.code, message: error.message });
        const isValue = (value, max = limits.maxTextLength) => typeof value === "boolean" || (typeof value === "string" && value.length <= max);
        const isServer = (value) => value === null || isValue(value, Math.max(limits.maxTextLength, limits.maxDataBytes));
        for (const item of inputs) {
            const conflict = isRecord(item) ? item.conflict : undefined;
            if (!isRecord(item) || !isNodeId(item.nodeId) || typeof item.owns !== "string" || !isValue(item.value) ||
                (item.server !== undefined && !isServer(item.server)) || (conflict !== undefined && (!isRecord(conflict) || !isServer(conflict.value) || !isWhole(conflict.revision))))
                return bad("user value");
            const { nodeId, owns, value } = item, entry = s.tree.get(nodeId), component = entry && components.get(entry.type), here = component?.definition.owns === owns;
            const { props } = here ? resolve(entry.props, s.tree.data, component.rules) : { props: undefined };
            s.inputs.set(inputKey(owns, nodeId), { nodeId, owns, value, conflict: conflict, accepted: item.accepted === true, secret: props?.kind === "password",
                server: props ? ownedValue(component, props) : item.server, number: props ? props.kind === "number" : item.number === true });
        }
        if (strict)
            for (const owned of s.inputs.values())
                if (outlived(s, owned))
                    release(s, owned);
        return s;
    }
    const isMessage = (value) => typeof value === "string" && value.length <= MAX_MESSAGE;
    function readAction(saved) {
        const good = isRecord(saved) && isNodeId(saved.id) && isNodeId(saved.surfaceId) && (saved.scope === undefined || isTag(saved.scope)) && (saved.epoch === null || isNodeId(saved.epoch)) && isNodeId(saved.nodeId) &&
            typeof saved.name === "string" && (saved.args === null || isRecord(saved.args)) && isWhole(saved.revision) && isWhole(saved.attempt) && saved.attempt > 0 &&
            typeof saved.createdAt === "number" && (saved.message === undefined || isMessage(saved.message)) && (saved.last === undefined || typeof saved.last === "boolean") &&
            (saved.status === "pending" || saved.status === "unknown" || !!readOutcome(saved));
        if (!good)
            return fail("invalid_event", "The checkpoint has a bad action.");
        const { id, surfaceId, epoch, nodeId, name, args, revision, attempt, status, message, createdAt, scope } = saved;
        return { record: Object.freeze({ id, surfaceId, ...(scope === undefined ? {} : { scope }), epoch, nodeId, name, args, revision, attempt, status: status === "pending" ? "unknown" : status, ...(message ? { message } : {}), createdAt }),
            secret: args === null, opaque: args === null, restored: true,
            last: saved.last !== false && !ledger.has(placeOf(surfaceId, epoch, nodeId)) };
    }
    return {
        receive,
        surface: (id) => slots.get(id)?.surface?.view,
        surfaceIds: () => ids ??= Object.freeze([...slots.values()].filter(({ surface }) => surface).map(({ id }) => id)),
        subscribe(listener) {
            const entry = (change) => listener(change);
            if (!disposed)
                listeners = [...listeners, entry];
            return () => { listeners = listeners.filter((other) => other !== entry); };
        },
        actions: (surfaceId) => Object.freeze(Array.from(ledger.all(), ({ record }) => record).filter((record) => surfaceId === undefined || record.surfaceId === surfaceId)),
        settleAction(id, outcome) {
            const item = ledger.get(id);
            return !!item && settle(item, outcome);
        },
        retryAction,
        checkpoint,
        restore,
        setScope,
        hello: () => Object.freeze({ protocol: Object.freeze({ min: 1, max: 2 }), catalog: `${catalog.id}@${catalog.version}`, components: Object.freeze([...components.names]), limits }),
        close,
        dispose() {
            disposed = true;
            listeners = NONE;
            jobs.length = 0;
            for (const { surface, cancelTimer } of slots.values()) {
                cancelTimer?.();
                if (surface)
                    surface.closed = true;
            }
            for (const item of [...ledger.all()])
                ledger.delete(item);
            slots.clear();
            closed.clear();
            scopes.clear();
            ids = undefined;
            open = heldBytes = 0;
        },
    };
}
const FLAT_ITEMS = 128;
const FLAT_TEXT = 4096;
const FLAT_BYTES = 512 * 1024 - 1024;
export function toFlatState(view) {
    const info = view.info(), items = [], omitted = [];
    const short = (value) => typeof value === "string" && value.length <= FLAT_TEXT;
    let bytes = 0;
    const add = (id, item) => {
        const size = item && items.length < FLAT_ITEMS ? textBytes(JSON.stringify(item), false) + 1 : Infinity;
        if (bytes + size > FLAT_BYTES)
            omitted.push(id);
        else {
            bytes += size;
            items.push(item);
        }
    };
    const text = (type, { id, props }, value) => short(value) ? { id, type, text: value, ...transition(props) } : undefined;
    const visit = (id) => {
        const node = view.getNode(id), { type, props } = node;
        if (props.hidden === true)
            return;
        const words = props.text ?? props.label ?? props.title ?? props.summary;
        if (type === "group") {
            if (props.title !== undefined)
                add(id, text("heading", node, props.title));
        }
        else if (type === "heading")
            add(id, text("heading", node, props.text ?? ""));
        else if (type === "button")
            add(id, text(node.action && props.disabled !== true ? "button" : "text", node, props.text ?? ""));
        else if (type === "field")
            add(id, node.input ? flatField(node, short) : text("text", node, fieldText(props)));
        else if (words === undefined && isRecord(props.cells))
            add(id, text("text", node, Object.values(props.cells).filter((cell) => typeof cell !== "object").join(", ")));
        else
            add(id, text("text", node, typeof words === "string" ? words : type === "text" ? "" : `[${type}]`));
        if (!node.degraded || type === "group")
            view.getChildIds(id).forEach(visit);
    };
    if (info.missing.length) {
        items.push({ id: view.id === "fallback" ? "fallback-text" : "fallback", type: "text", text: short(info.fallback) ? info.fallback : "This surface needs a newer app." });
        omitted.push(...view.getChildIds(view.id));
    }
    else
        view.getChildIds(view.id).forEach(visit);
    const code = info.error?.code.replace(/[^\w:-]/g, "_") ?? "";
    return { state: { id: view.id, revision: info.revision, status: info.status, items,
            ...(info.error ? { error: { code: isNodeId(code) ? code : "error", message: cut(info.error.message, 200).trim() || "The surface failed." } } : {}) }, omitted };
}
const transition = (props) => isTransition(props.transition) ? { transition: props.transition } : {};
function fieldText({ label = "", value, kind, options }) {
    const option = kind !== "password" && Array.isArray(options) ? options.find((choice) => isRecord(choice) && choice.value === value) : undefined;
    const words = isRecord(option) ? option.label : kind === "password" || typeof value === "object" ? "" : value ?? "";
    return words === "" ? String(label) : `${label}: ${words}`;
}
function flatField({ id, props }, short) {
    const { label = "", placeholder, options } = props, value = props.kind === "password" ? undefined : typeof props.value === "number" ? String(props.value) : props.value ?? undefined;
    if (!short(label) || (value !== undefined && !short(value)) || (placeholder !== undefined && !short(placeholder)))
        return undefined;
    const choices = Array.isArray(options) ? options.filter(isRecord) : undefined;
    if (choices && (choices.length > FLAT_ITEMS || new Set(choices.map((choice) => choice.value)).size < choices.length || !choices.every((choice) => short(choice.value) && short(choice.label))))
        return undefined;
    return { id, type: "field", label, ...transition(props), ...(value === undefined ? {} : { value }), ...(placeholder === undefined ? {} : { placeholder }),
        ...(choices ? { options: choices.map((choice) => ({ value: choice.value, label: choice.label, ...(choice.disabled === true ? { disabled: true } : {}) })) } : {}) };
}
