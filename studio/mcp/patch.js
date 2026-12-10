import { ID_RE } from '../../src/sim/missions/schema.js';
import { addNext, deleteStep, removeNext, renameStep } from '../shared/ops.js';

// The edit operations of patch_mission_graph, applied in place to a mission clone. `applyOps` returns null on success
// or `{ index, op, message }` for the first op that cannot apply (the caller then writes nothing).

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const ensureSteps = (m) => {
    m.steps ??= { entry: null, nodes: {} };
    m.steps.nodes ??= {};
    return m.steps;
};

function stripNode(d, nodeId) {
    delete d.nodes[nodeId];
    for (const n of Object.values(d.nodes)) {
        if (n.next === nodeId) delete n.next;
        for (const c of n.choices ?? []) if (c.next === nodeId) delete c.next;
    }
    if (d.entry === nodeId) d.entry = Object.keys(d.nodes)[0];
}

const OPS = {
    set_fields(m, o) {
        const bad = Object.keys(o.fields).filter((k) => ['id', 'steps', 'dialogues', 'schemaVersion'].includes(k));
        if (bad.length)
            throw new Error(
                `${bad.join(', ')} cannot be set here: use upsert_step / upsert_dialogue ops (an id is fixed by the file name)`
            );
        Object.assign(m, o.fields);
    },
    upsert_step(m, o) {
        const steps = ensureSteps(m);
        if (!ID_RE.test(o.id)) throw new Error(`"${o.id}" is not a valid step id`);
        if (o.merge && !steps.nodes[o.id]) throw new Error(`merge: no step "${o.id}" to merge into`);
        steps.nodes[o.id] = o.merge ? { ...steps.nodes[o.id], ...o.step } : o.step;
        if (!steps.entry) steps.entry = o.id; // the first step of an empty graph is where the mission starts
    },
    remove_step(m, o) {
        if (!m.steps?.nodes?.[o.id]) throw new Error(`no step "${o.id}"`);
        deleteStep(m, o.id);
    },
    rename_step(m, o) {
        if (!m.steps?.nodes?.[o.from]) throw new Error(`no step "${o.from}"`);
        if (!renameStep(m, o.from, o.to)) throw new Error(`cannot rename to "${o.to}": invalid id or already taken`);
    },
    set_entry(m, o) {
        ensureSteps(m).entry = o.entry;
    },
    connect(m, o) {
        const steps = ensureSteps(m);
        if (!steps.nodes[o.to]) throw new Error(`no step "${o.to}" to connect to`);
        const holder = o.from === 'ENTRY' ? steps : steps.nodes[o.from];
        if (!holder) throw new Error(`no step "${o.from}"`);
        const key = o.from === 'ENTRY' ? 'entry' : 'next';
        const next = addNext(holder[key], o.to);
        if (o.when && Array.isArray(next)) for (const e of next) if (e.to === o.to) e.when = o.when;
        if (o.when && !Array.isArray(next))
            throw new Error(
                `"${o.from}" has no other edge yet: a condition needs a default edge to fall back to. Connect the default first, then this one with "when"`
            );
        holder[key] = next;
    },
    disconnect(m, o) {
        const holder = o.from === 'ENTRY' ? m.steps : m.steps?.nodes?.[o.from];
        if (!holder) throw new Error(`no step "${o.from}"`);
        const key = o.from === 'ENTRY' ? 'entry' : 'next';
        const cur = holder[key];
        let index = o.index;
        if (o.to !== undefined)
            index = typeof cur === 'string' ? (cur === o.to ? 0 : -1) : (cur ?? []).findIndex((e) => e.to === o.to);
        if (index === undefined || index < 0) throw new Error(`"${o.from}" has no edge to "${o.to ?? `#${o.index}`}"`);
        holder[key] = removeNext(cur, index);
    },
    upsert_dialogue(m, o) {
        (m.dialogues ??= {})[o.key] = o.dialogue;
    },
    remove_dialogue(m, o) {
        if (!m.dialogues?.[o.key]) throw new Error(`no dialogue "${o.key}"`);
        delete m.dialogues[o.key];
    },
    upsert_dialogue_node(m, o) {
        const d = m.dialogues?.[o.key];
        if (!d) throw new Error(`no dialogue "${o.key}": create it with upsert_dialogue first`);
        d.nodes ??= {};
        if (o.merge && !d.nodes[o.nodeId]) throw new Error(`merge: no node "${o.nodeId}" to merge into`);
        d.nodes[o.nodeId] = o.merge ? { ...d.nodes[o.nodeId], ...o.node } : o.node;
        d.entry ??= o.nodeId;
    },
    remove_dialogue_node(m, o) {
        const d = m.dialogues?.[o.key];
        if (!d?.nodes?.[o.nodeId]) throw new Error(`no node "${o.nodeId}" in dialogue "${o.key}"`);
        stripNode(d, o.nodeId);
    }
};

export function applyOps(mission, ops) {
    for (const [index, o] of ops.entries()) {
        try {
            if (!isObj(mission)) throw new Error('the mission file is not an object');
            OPS[o.op](mission, o);
        } catch (e) {
            return { index, op: o.op, message: e.message };
        }
    }
    return null;
}
