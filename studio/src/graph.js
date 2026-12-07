// Draft campaign -> React Flow nodes/edges, plus the auto layout. Pure: no React, no DOM.
import dagre from '@dagrejs/dagre';
import { nextTargets, unlockSummary } from '@game/sim/missions/conditions.js';

export const ENTRY_ID = '__entry';
const NODE_W = 220;
const NODE_H = 84;

/** Positions for nodes that have no stored `ui`. Edges are [source, target] pairs. */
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

/** Number of errors / warnings whose JSON pointer is `path` or below it. */
export function issueCounts(issues, path) {
    let errors = 0;
    let warnings = 0;
    for (const i of issues) {
        if (i.path === path || i.path.startsWith(`${path}/`)) i.severity === 'error' ? errors++ : warnings++;
    }
    return { errors, warnings };
}

const ptr = (...parts) => '/' + parts.map((p) => String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
export { ptr };

// ---- macro view -----------------------------------------------------------------------------------------------------
export function macroGraph(draft, issues, group) {
    const missions = Object.values(draft.missions);
    const flagSetters = {}; // flag key -> mission ids whose rewards set it
    for (const m of missions) {
        for (const e of m.rewards?.effects ?? []) if (e.type === 'set_flag') (flagSetters[e.key] ??= []).push(m.id);
    }
    const edges = [];
    for (const m of missions) {
        const u = unlockSummary(m.unlockConditions);
        for (const id of u.requires) {
            if (draft.missions[id])
                edges.push({ id: `req|${id}|${m.id}`, source: id, target: m.id, data: { kind: 'req' } });
        }
        for (const id of u.anyOf) {
            if (draft.missions[id]) {
                edges.push({
                    id: `any|${id}|${m.id}`,
                    source: id,
                    target: m.id,
                    label: 'any of',
                    style: { strokeDasharray: '6 4' },
                    data: { kind: 'any' }
                });
            }
        }
        if (m.startTrigger?.type === 'auto_chain' && draft.missions[m.startTrigger.after]) {
            edges.push({
                id: `chain|${m.startTrigger.after}|${m.id}`,
                source: m.startTrigger.after,
                target: m.id,
                label: 'auto-chain',
                style: { strokeWidth: 3 },
                data: { kind: 'chain' }
            });
        }
        for (const k of u.notFlags) {
            for (const src of flagSetters[k] ?? []) {
                if (src === m.id) continue;
                edges.push({
                    id: `excl|${src}|${m.id}|${k}`,
                    source: src,
                    target: m.id,
                    label: `excludes (${k})`,
                    style: { stroke: '#d23a2a', strokeDasharray: '2 4' },
                    data: { kind: 'excl' }
                });
            }
        }
    }
    const ids = missions.map((m) => m.id);
    const laneOf = (m) =>
        group === 'act'
            ? `Act ${m.act ?? 1}`
            : group === 'faction'
              ? (draft.npcs.npcs[m.giverId]?.faction ?? 'no faction')
              : null;
    const auto = autoLayout(
        ids,
        edges.map((e) => [e.source, e.target])
    );
    const nodes = [];
    const lanes = [];
    if (group !== 'none') {
        for (const m of missions) if (!lanes.includes(laneOf(m))) lanes.push(laneOf(m));
        lanes.sort();
    }
    for (const m of missions) {
        let position = m.ui ?? auto[m.id];
        if (group !== 'none') position = { x: auto[m.id].x, y: lanes.indexOf(laneOf(m)) * 190 + 40 };
        nodes.push({
            id: m.id,
            type: 'mission',
            position,
            draggable: group === 'none',
            data: { mission: m, ...issueCounts(issues, ptr('missions', m.id)), npc: draft.npcs.npcs[m.giverId] }
        });
    }
    const laneNodes = lanes.map((name, i) => ({
        id: `lane:${name}`,
        type: 'lane',
        position: { x: -60, y: i * 190 },
        data: { label: name },
        draggable: false,
        selectable: false,
        zIndex: -1
    }));
    return { nodes: [...laneNodes, ...nodes], edges };
}

// ---- step DAG ---------------------------------------------------------------------------------------------------------
const edgeLabel = (e) => (e.when ? 'when …' : 'default');

export function stepGraph(mission, issues) {
    const steps = mission.steps.nodes;
    const edges = [];
    const addEdges = (source, handle, next, kind) => {
        if (next == null) return;
        const list = typeof next === 'string' ? [{ to: next }] : next;
        list.forEach((e, i) => {
            if (!steps[e.to]) return;
            edges.push({
                id: `${kind}|${source}|${i}|${e.to}`,
                source,
                sourceHandle: handle,
                target: e.to,
                label: typeof next === 'string' ? undefined : edgeLabel(e),
                data: { kind, source, index: i }
            });
        });
    };
    addEdges(ENTRY_ID, 'next', mission.steps.entry, 'entry');
    for (const [id, s] of Object.entries(steps)) {
        addEdges(id, 'next', s.next, 'next');
        if (s.onFail) {
            edges.push({
                id: `fail|${id}|0|${s.onFail}`,
                source: id,
                sourceHandle: 'fail',
                target: s.onFail,
                label: 'on fail',
                style: { stroke: '#d23a2a', strokeDasharray: '5 4' },
                data: { kind: 'fail', source: id, index: 0 }
            });
        }
    }
    const ids = [ENTRY_ID, ...Object.keys(steps)];
    const auto = autoLayout(
        ids,
        edges.map((e) => [e.source, e.target])
    );
    const base = ptr('missions', mission.id, 'steps');
    const nodes = [
        {
            id: ENTRY_ID,
            type: 'entry',
            position: mission.steps.ui ?? auto[ENTRY_ID],
            deletable: false,
            data: { conditional: Array.isArray(mission.steps.entry), ...issueCounts(issues, `${base}/entry`) }
        },
        ...Object.entries(steps).map(([id, s]) => ({
            id,
            type: 'step',
            position: s.ui ?? auto[id],
            data: { id, step: s, ends: nextTargets(s.next).length === 0, ...issueCounts(issues, `${base}/nodes/${id}`) }
        }))
    ];
    return { nodes, edges };
}

// ---- dialogue graph ---------------------------------------------------------------------------------------------------
export function dialogueGraph(mission, key, draft, issues) {
    const d = mission.dialogues?.[key];
    if (!d) return { nodes: [], edges: [] };
    const edges = [];
    for (const [id, n] of Object.entries(d.nodes)) {
        for (const c of n.choices ?? []) {
            const to = c.next ?? n.next;
            if (to && d.nodes[to])
                edges.push({
                    id: `c|${id}|${c.id}`,
                    source: id,
                    sourceHandle: `c:${c.id}`,
                    target: to,
                    label: c.label,
                    data: { kind: 'choice', source: id, choice: c.id }
                });
        }
        if (n.next && d.nodes[n.next])
            edges.push({
                id: `n|${id}`,
                source: id,
                sourceHandle: 'next',
                target: n.next,
                data: { kind: 'next', source: id }
            });
    }
    const ids = Object.keys(d.nodes);
    const auto = autoLayout(
        ids,
        edges.map((e) => [e.source, e.target])
    );
    const base = ptr('missions', mission.id, 'dialogues', key, 'nodes');
    const entry = d.entry ?? ids[0];
    const nodes = ids.map((id) => ({
        id,
        type: 'dnode',
        position: d.nodes[id].ui ?? auto[id],
        data: {
            id,
            node: d.nodes[id],
            isEntry: id === entry,
            npc: draft.npcs.npcs[d.nodes[id].speaker],
            ...issueCounts(issues, `${base}/${id}`)
        }
    }));
    return { nodes, edges };
}
