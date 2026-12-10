import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    ENTRY_ID,
    NODE_H,
    NODE_W,
    layoutDialogueMissing,
    layoutMacroMissing,
    layoutMissionMissing,
    layoutStepsMissing,
    stepLayoutInput
} from '../studio/shared/layout.js';
import { dialogueGraph, macroGraph, stepGraph } from '../studio/src/graph.js';

const load = (id) => JSON.parse(readFileSync(new URL(`../src/data/missions/${id}.json`, import.meta.url), 'utf8'));
const strip = (m) => {
    const c = structuredClone(m);
    delete c.ui;
    delete c.steps.ui;
    for (const s of Object.values(c.steps.nodes)) delete s.ui;
    for (const d of Object.values(c.dialogues ?? {})) for (const n of Object.values(d.nodes)) delete n.ui;
    return c;
};
const boxes = (ps) => Object.values(ps);
const overlapping = (ps) =>
    boxes(ps).some((a, i) =>
        boxes(ps).some((b, j) => i < j && Math.abs(a.x - b.x) < NODE_W && Math.abs(a.y - b.y) < NODE_H)
    );

describe('studio layout (shared by the canvas and the MCP server)', () => {
    it('lays out exactly what the browser would for a graph with no positions', () => {
        const m = strip(load('act1.pinkslip'));
        const browser = Object.fromEntries(stepGraph(m, []).nodes.map((n) => [n.id, n.position]));
        const placed = structuredClone(m);
        layoutStepsMissing(placed);
        const server = {
            [ENTRY_ID]: placed.steps.ui,
            ...Object.fromEntries(Object.entries(placed.steps.nodes).map(([id, s]) => [id, s.ui]))
        };
        expect(server).toEqual(browser);
        for (const key of Object.keys(m.dialogues)) {
            const d = structuredClone(m);
            layoutDialogueMissing(d, key);
            const dom = Object.fromEntries(
                dialogueGraph(m, key, { npcs: { npcs: {} } }, []).nodes.map((n) => [n.id, n.position])
            );
            expect(Object.fromEntries(Object.entries(d.dialogues[key].nodes).map(([id, n]) => [id, n.ui]))).toEqual(
                dom
            );
        }
    });

    it('never moves a positioned node and never stacks a new one on top of another', () => {
        const m = strip(load('act1.pinkslip'));
        layoutStepsMissing(m);
        const before = structuredClone(m.steps.nodes);
        m.steps.nodes.steal.ui = { x: 700, y: 700 }; // a hand-placed node
        m.steps.nodes.extra = { type: 'go_to', at: { type: 'tile', tx: 1, ty: 1 }, next: null };
        m.steps.nodes.extra2 = { type: 'go_to', at: { type: 'tile', tx: 2, ty: 2 }, next: null };
        m.steps.nodes.deliver.next = ['extra', 'extra2'].map((to) => ({ to }));
        const placed = layoutStepsMissing(m);
        expect(placed.sort()).toEqual(['extra', 'extra2']);
        expect(m.steps.nodes.steal.ui).toEqual({ x: 700, y: 700 });
        for (const [id, s] of Object.entries(before)) if (id !== 'steal') expect(m.steps.nodes[id].ui).toEqual(s.ui);
        const all = {
            [ENTRY_ID]: m.steps.ui,
            ...Object.fromEntries(Object.entries(m.steps.nodes).map(([id, s]) => [id, s.ui]))
        };
        expect(overlapping(all)).toBe(false);
        expect(layoutStepsMissing(m)).toEqual([]); // idempotent
    });

    it('mode all rewrites every position; the whole mission and the macro view work too', () => {
        const m = load('act1.pinkslip');
        const n = Object.keys(m.steps.nodes).length + 1;
        expect(layoutStepsMissing(m, { all: true })).toHaveLength(n);
        expect(layoutMissionMissing(strip(m)).length).toBeGreaterThan(n);
        const missions = ['act1.pinkslip', 'act1.hookline', 'act1.skyrun'].map((id) => strip(load(id)));
        const macro = layoutMacroMissing(missions);
        const browser = Object.fromEntries(
            macroGraph(
                { missions: Object.fromEntries(missions.map((x) => [x.id, x])), npcs: { npcs: {} } },
                [],
                'none'
            ).nodes.map((x) => [x.id, x.position])
        );
        expect(macro).toEqual(browser);
        expect(stepLayoutInput(m).ids[0]).toBe(ENTRY_ID);
    });
});
