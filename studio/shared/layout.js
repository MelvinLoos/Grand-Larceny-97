// Dagre layout shared by the Studio canvas and the MCP server, so a graph an agent authored is arranged exactly as
// the browser would arrange it. Pure: no React, no DOM, no game state.
import dagre from '@dagrejs/dagre';
import { nextTargets, unlockSummary } from '../../src/sim/missions/conditions.js';

export const ENTRY_ID = '__entry';
export const NODE_W = 220;
export const NODE_H = 84;
const GAP_Y = 24;

/** Positions for every id. Edges are [source, target] pairs. */
export function autoLayout(ids, edges, dir = 'LR') {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: dir, nodesep: 40, ranksep: 90 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const id of ids) g.setNode(id, { width: NODE_W, height: NODE_H });
    for (const [a, b] of edges) if (g.hasNode(a) && g.hasNode(b)) g.setEdge(a, b);
    dagre.layout(g);
    const out = {};
    for (const id of ids) {
        const n = g.node(id);
        out[id] = { x: Math.round(n.x - NODE_W / 2), y: Math.round(n.y - NODE_H / 2) };
    }
    return out;
}

// ---- layout inputs: the ids and the edges of each graph kind ---------------------------------------------------------
const targets = (next) => nextTargets(next);

export function stepLayoutInput(mission) {
    const nodes = mission.steps?.nodes ?? {};
    const ids = [ENTRY_ID, ...Object.keys(nodes)];
    const pairs = [];
    for (const t of targets(mission.steps?.entry)) if (nodes[t]) pairs.push([ENTRY_ID, t]);
    for (const [id, s] of Object.entries(nodes)) {
        for (const t of targets(s.next)) if (nodes[t]) pairs.push([id, t]);
        if (s.onFail && nodes[s.onFail]) pairs.push([id, s.onFail]);
    }
    return { ids, pairs };
}

export function dialogueLayoutInput(d) {
    const nodes = d?.nodes ?? {};
    const pairs = [];
    for (const [id, n] of Object.entries(nodes)) {
        for (const c of n.choices ?? []) {
            const to = c.next ?? n.next;
            if (to && nodes[to]) pairs.push([id, to]);
        }
        if (n.next && nodes[n.next]) pairs.push([id, n.next]);
    }
    return { ids: Object.keys(nodes), pairs };
}

/** The macro view's edges: requirements, any-of, auto-chain and flag exclusions (see macroGraph). */
export function macroLayoutInput(missions) {
    const byId = Object.fromEntries(missions.map((m) => [m.id, m]));
    const setters = {};
    for (const m of missions) {
        for (const e of m.rewards?.effects ?? []) if (e.type === 'set_flag') (setters[e.key] ??= []).push(m.id);
    }
    const pairs = [];
    for (const m of missions) {
        const u = unlockSummary(m.unlockConditions);
        for (const id of [...u.requires, ...u.anyOf]) if (byId[id]) pairs.push([id, m.id]);
        if (m.startTrigger?.type === 'auto_chain' && byId[m.startTrigger.after])
            pairs.push([m.startTrigger.after, m.id]);
        for (const k of u.notFlags) for (const src of setters[k] ?? []) if (src !== m.id) pairs.push([src, m.id]);
    }
    return { ids: missions.map((m) => m.id), pairs };
}

// ---- placing only the nodes that have no position ------------------------------------------------------------------
const overlaps = (a, b) => Math.abs(a.x - b.x) < NODE_W && Math.abs(a.y - b.y) < NODE_H + GAP_Y / 2;

/**
 * Positions for the ids in `have === undefined`. A saved position never moves: a new node keeps its Dagre offset from
 * the nearest already-placed predecessor (else from any placed node), then slides down until it overlaps nothing.
 * @param {{ ids: string[], pairs: [string, string][], have: Record<string, {x:number,y:number}|undefined> }} input
 * @returns {Record<string, {x:number,y:number}>} only the newly placed nodes
 */
export function placeMissing({ ids, pairs, have }) {
    const missing = ids.filter((id) => !have[id]);
    if (!missing.length) return {};
    const auto = autoLayout(ids, pairs);
    const placed = ids.filter((id) => have[id]);
    if (!placed.length) return Object.fromEntries(missing.map((id) => [id, auto[id]]));
    const pos = { ...have };
    const parents = {};
    for (const [a, b] of pairs) (parents[b] ??= []).push(a);
    const out = {};
    // left to right, so a predecessor is placed before the nodes that hang off it
    for (const id of [...missing].sort((p, q) => auto[p].x - auto[q].x || auto[p].y - auto[q].y)) {
        const anchor = (parents[id] ?? []).find((p) => pos[p]) ?? placed[0];
        let at = { x: pos[anchor].x + (auto[id].x - auto[anchor].x), y: pos[anchor].y + (auto[id].y - auto[anchor].y) };
        for (let i = 0; i < 60 && Object.values(pos).some((p) => p && overlaps(at, p)); i++) {
            at = { x: at.x, y: at.y + NODE_H + GAP_Y };
        }
        pos[id] = at;
        out[id] = at;
    }
    return out;
}

/** Fills in `ui` on every step (and `steps.ui` for ENTRY) that has none. Mutates `mission`; returns the placed ids (`ENTRY` for the entry node). */
export function layoutStepsMissing(mission, { all = false } = {}) {
    const { ids, pairs } = stepLayoutInput(mission);
    const nodes = mission.steps.nodes ?? {};
    const have = all
        ? {}
        : { [ENTRY_ID]: mission.steps.ui, ...Object.fromEntries(Object.entries(nodes).map(([id, s]) => [id, s.ui])) };
    const placed = all ? autoLayout(ids, pairs) : placeMissing({ ids, pairs, have });
    for (const [id, p] of Object.entries(placed)) {
        if (id === ENTRY_ID) mission.steps.ui = p;
        else nodes[id].ui = p;
    }
    return Object.keys(placed).map((id) => (id === ENTRY_ID ? 'ENTRY' : id));
}

export function layoutDialogueMissing(mission, key, { all = false } = {}) {
    const d = mission.dialogues?.[key];
    if (!d) return [];
    const { ids, pairs } = dialogueLayoutInput(d);
    const have = all ? {} : Object.fromEntries(ids.map((id) => [id, d.nodes[id].ui]));
    const placed = all ? autoLayout(ids, pairs) : placeMissing({ ids, pairs, have });
    for (const [id, p] of Object.entries(placed)) d.nodes[id].ui = p;
    return Object.keys(placed);
}

/** Every graph a mission owns: its step DAG and each dialogue. Returns the placed ids as `step`/`dialogue:key/node`. */
export function layoutMissionMissing(mission, opts) {
    const out = layoutStepsMissing(mission, opts);
    for (const key of Object.keys(mission.dialogues ?? {})) {
        out.push(...layoutDialogueMissing(mission, key, opts).map((id) => `dialogue:${key}/${id}`));
    }
    return out;
}

/** The macro view. `missions` is an array; returns `{ [missionId]: {x,y} }` for the ones to write into `mission.ui`. */
export function layoutMacroMissing(missions, { all = false } = {}) {
    const { ids, pairs } = macroLayoutInput(missions);
    const have = all ? {} : Object.fromEntries(missions.map((m) => [m.id, m.ui]));
    return all ? autoLayout(ids, pairs) : placeMissing({ ids, pairs, have });
}
