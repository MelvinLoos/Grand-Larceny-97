// Pure edit operations on the draft campaign. Every function mutates the object it is given (the store hands it a
// clone), so each is one undo step and none of them needs React.
import { nextTargets } from '../../src/sim/missions/conditions.js';

export const DEFAULT_EDGE_WHEN = (flagKey) => ({ type: 'flag', key: flagKey ?? '' });

/** Add an edge to a `next` / `entry` value: first edge stays a plain id; later ones become a conditional list. */
export function addNext(cur, to, flagKey) {
    if (cur == null) return to;
    if (typeof cur === 'string') {
        if (cur === to) return cur;
        // The new edge goes first with a placeholder condition; the old target stays as the unconditional default.
        return [{ to, when: DEFAULT_EDGE_WHEN(flagKey) }, { to: cur }];
    }
    if (cur.some((e) => e.to === to)) return cur;
    const last = cur[cur.length - 1];
    if (last && last.when === undefined) return [...cur.slice(0, -1), { to, when: DEFAULT_EDGE_WHEN(flagKey) }, last];
    return [...cur, { to }];
}

/** Remove the edge at `index` (or the plain id). Collapses a one-edge unconditional list back to a plain id. */
export function removeNext(cur, index) {
    if (cur == null || typeof cur === 'string') return null;
    const out = cur.filter((_, i) => i !== index);
    if (!out.length) return null;
    if (out.length === 1 && out[0].when === undefined) return out[0].to;
    // keep the "last edge is the default" rule: strip the condition from the new last edge
    const last = out[out.length - 1];
    if (last.when !== undefined) out[out.length - 1] = { to: last.to };
    return out;
}

const remap = (next, from, to) => {
    if (typeof next === 'string') return next === from ? to : next;
    if (Array.isArray(next)) return next.map((e) => (e.to === from ? { ...e, to } : e));
    return next;
};

/** Rename a step id everywhere it is referenced. Returns false when `to` is taken or invalid. */
export function renameStep(mission, from, to) {
    const nodes = mission.steps.nodes;
    if (from === to) return true;
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(to) || nodes[to]) return false;
    const next = {};
    for (const [id, s] of Object.entries(nodes)) {
        const copy = { ...s, next: remap(s.next, from, to) };
        if (copy.onFail === from) copy.onFail = to;
        next[id === from ? to : id] = copy;
    }
    mission.steps.nodes = next;
    mission.steps.entry = remap(mission.steps.entry, from, to);
    return true;
}

export function deleteStep(mission, id) {
    delete mission.steps.nodes[id];
    const strip = (next) => {
        if (typeof next === 'string') return next === id ? null : next;
        if (Array.isArray(next)) {
            let out = next;
            for (let i = out.length - 1; i >= 0; i--) if (out[i].to === id) out = removeNext(out, i);
            return out;
        }
        return next;
    };
    mission.steps.entry = strip(mission.steps.entry);
    for (const s of Object.values(mission.steps.nodes)) {
        s.next = strip(s.next);
        if (s.onFail === id) s.onFail = null;
    }
}

/** A unique id like `step2` that does not collide with `taken`. */
export function freshId(base, taken) {
    let n = 1;
    while (taken[`${base}${n}`]) n++;
    return `${base}${n}`;
}

/** Rewrites an unlock condition so `source` must be completed (an edge in the macro view). */
export function addRequirement(mission, source) {
    let c = mission.unlockConditions;
    if (!c || c.type !== 'all') c = { type: 'all', of: c ? [c] : [] };
    if (!c.of.some((x) => x.type === 'mission_completed' && x.id === source))
        c.of.push({ type: 'mission_completed', id: source });
    mission.unlockConditions = c;
}

/** Removes `source` from the unlock conditions (top level `all` or an `any` group). Returns true when something went. */
export function removeRequirement(mission, source) {
    let removed = false;
    const strip = (c) => {
        if (!c) return c;
        if (c.type === 'all' || c.type === 'any') {
            const of = c.of.map(strip).filter(Boolean);
            if (of.length !== c.of.length || of.some((x, i) => x !== c.of[i])) removed = true;
            return { ...c, of };
        }
        if (c.type === 'mission_completed' && c.id === source) {
            removed = true;
            return null;
        }
        return c;
    };
    mission.unlockConditions = strip(mission.unlockConditions) ?? { type: 'all', of: [] };
    return removed;
}

/** Every step id a mission's graph can reach, for selects. */
export const stepIds = (mission) => Object.keys(mission.steps?.nodes ?? {});
/** Every entity handle a mission names: step `spawn` maps and `spawn_entity` effects anywhere (onStart, cutscene beats, dialogues, rewards). */
export const spawnHandles = (mission) => {
    const out = new Set();
    for (const s of Object.values(mission.steps?.nodes ?? {})) for (const h of Object.keys(s.spawn ?? {})) out.add(h);
    const scan = (v) => {
        if (Array.isArray(v)) v.forEach(scan);
        else if (v && typeof v === 'object') {
            if (v.type === 'spawn_entity' && typeof v.handle === 'string') out.add(v.handle);
            Object.values(v).forEach(scan);
        }
    };
    scan(mission.steps?.nodes);
    scan(mission.dialogues);
    scan(mission.rewards);
    return [...out];
};
export { nextTargets };
