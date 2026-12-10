import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAP_SIZE, T_ALLEY, T_BLDG, TILE } from '../src/config.js';
import { boot } from './harness.js';

// Phase 6B: persistent building scars. Patches rewrite interior block tiles only; the road and walk graphs, validateCity and
// every tile outside the rects must stay byte-identical, and switching a patch off restores the baseline exactly.

const ALLEY = { x0: 3, y0: 20, x1: 5, y1: 20 }; // block-centre row between the avenues at x=2 and x=6
const CRATER = { x0: 3, y0: 20, x1: 5, y1: 22 - 1 };
const FLAG = { type: 'flag', key: 'x' };

const hashOf = (...arrs) => {
    const h = createHash('sha1');
    for (const a of arrs) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
    return h.digest('hex');
};
const recorder = () => {
    const h = createHash('sha1');
    let calls = 0;
    const g = new Proxy(
        {},
        {
            get:
                (_, k) =>
                (...a) => {
                    calls++;
                    h.update(`${String(k)}(${a.join(',')})`);
                },
            set: (_, k, v) => {
                h.update(`${String(k)}=${v}`);
                return true;
            }
        }
    );
    return { canvas: { width: 0, height: 0, getContext: () => g }, digest: () => `${calls}:${h.copy().digest('hex')}` };
};

async function setup(patches) {
    const sim = await boot(1997, { populate: false });
    const data = await import('../src/sim/consequences/data.js');
    const story = await import('../src/sim/missions/story.js');
    const cw = await import('../src/sim/consequences/world.js');
    const grid = await import('../src/world/grid.js');
    const rg = await import('../src/world/roadgraph.js');
    const bake = await import('../src/citybake.js');
    data.setWorldDefs({ schemaVersion: 1, boroughRules: {}, serviceRules: {}, gates: {}, checkpoints: {}, patches });
    const graphs = () =>
        hashOf(
            rg.roadNodes.tx ?? new Uint8Array(0),
            rg.roadEdges.to ?? new Uint8Array(0),
            rg.walkNodes.tx,
            rg.walkNodes.ty,
            rg.walkEdges.to,
            rg.walkEdges.flags
        );
    const tiles = () => Uint8Array.from(grid.tileType);
    return {
        sim,
        story,
        cw,
        grid,
        graphs,
        tiles,
        bake,
        on: () => story.setFlag('x', 1),
        off: () => story.setFlag('x', 0)
    };
}
const inRect = (r, i) => {
    const x = i % MAP_SIZE;
    const y = Math.floor(i / MAP_SIZE);
    return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
};

describe('world patches', () => {
    it('leaves a new game untouched', async () => {
        const t = await setup({ p: { label: 'p', when: FLAG, rect: ALLEY, mode: 'rubble_alley' } });
        const before = t.tiles();
        t.cw.updateWorldRules();
        expect(t.tiles()).toEqual(before);
        expect(t.grid.tileDirty.version).toBe(0);
        expect(t.grid.worldOverlay.size).toBe(0);
    });

    it('a rubble_alley opens an unpaved drive-through and changes nothing else', async () => {
        const t = await setup({ p: { label: 'p', when: FLAG, rect: ALLEY, mode: 'rubble_alley' } });
        const before = t.tiles();
        const graphsBefore = t.graphs();
        t.on();
        t.cw.updateWorldRules();
        const after = t.tiles();
        const changed = [...after.keys()].filter((i) => after[i] !== before[i]);
        expect(changed.length).toBeGreaterThan(0);
        expect(changed.every((i) => inRect(ALLEY, i))).toBe(true);
        for (let x = 3; x <= 5; x++) expect(t.sim.state.mapGrid[20][x]).toBe(T_ALLEY);
        expect(t.graphs()).toBe(graphsBefore); // the road and walk graphs are never rebuilt
        expect(t.sim.city.validateCity()).toEqual({ ok: true, errors: [] });
        expect(t.grid.worldOverlay.get(20 * MAP_SIZE + 4)).toBe('rubble');
        // a car can now cross the block along the cut
        expect(t.sim.city.isSolidAt(4.5 * TILE, 20.5 * TILE, 12)).toBe(false);
    });

    it('switching it off restores the baseline byte for byte and a new run keeps it off', async () => {
        const t = await setup({ p: { label: 'p', when: FLAG, rect: CRATER, mode: 'crater' } });
        const before = t.tiles();
        const meta = t.sim.state.bldgMeta[21][4];
        t.on();
        t.cw.updateWorldRules();
        expect(t.tiles()).not.toEqual(before);
        t.off();
        t.cw.updateWorldRules();
        expect(t.tiles()).toEqual(before);
        expect(t.sim.state.bldgMeta[21][4]).toBe(meta); // the very same baseline object comes back
        expect(t.grid.worldOverlay.size).toBe(0);
        t.on();
        t.cw.updateWorldRules();
        t.story.resetStory(); // a new run
        t.cw.updateWorldRules();
        expect(t.tiles()).toEqual(before);
    });

    it('construction clones the meta instead of mutating the baseline', async () => {
        const t = await setup({
            p: { label: 'p', when: FLAG, rect: { x0: 4, y0: 20, x1: 4, y1: 20 }, mode: 'construction' }
        });
        const meta = t.sim.state.bldgMeta[20][4];
        t.on();
        t.cw.updateWorldRules();
        const now = t.sim.state.bldgMeta[20][4];
        expect(now).not.toBe(meta);
        expect(now.hoarding).toBe(true);
        expect(meta.hoarding).toBeUndefined();
        expect(t.sim.state.mapGrid[20][4]).toBe(T_BLDG);
    });

    it('a `restored` patch wins over an earlier scar', async () => {
        const t = await setup({
            a: { label: 'a', when: FLAG, rect: CRATER, mode: 'crater' },
            b: { label: 'b', when: FLAG, rect: { x0: 4, y0: 21, x1: 4, y1: 21 }, mode: 'restored' }
        });
        t.on();
        t.cw.updateWorldRules();
        expect(t.sim.state.mapGrid[21][4]).toBe(T_BLDG);
        expect(t.sim.state.mapGrid[20][4]).not.toBe(T_BLDG);
    });

    it('toggling bumps tileDirty once and re-bakes the map to a different picture, then back', async () => {
        const t = await setup({ p: { label: 'p', when: FLAG, rect: ALLEY, mode: 'rubble_alley' } });
        const bakeDigest = () => {
            const r = recorder();
            t.bake.bakeCityCanvas(r.canvas);
            return r.digest();
        };
        const base = bakeDigest();
        t.on();
        t.cw.updateWorldRules();
        const v = t.grid.tileDirty.version;
        expect(v).toBe(1);
        t.cw.updateWorldRules();
        expect(t.grid.tileDirty.version).toBe(v); // idempotent: nothing to do
        expect(bakeDigest()).not.toBe(base);
        t.off();
        t.cw.updateWorldRules();
        expect(t.grid.tileDirty.version).toBe(v + 1);
        expect(bakeDigest()).toBe(base);
    });

    it('waits to re-solidify a tile someone stands on, then retries every tick', async () => {
        const t = await setup({ p: { label: 'p', when: FLAG, rect: CRATER, mode: 'crater' } });
        t.on();
        t.cw.updateWorldRules();
        const { player } = t.sim.state;
        player.x = 4.5 * TILE;
        player.y = 21.5 * TILE;
        t.off();
        t.cw.updateWorldRules();
        expect(t.sim.state.mapGrid[21][4]).not.toBe(T_BLDG); // still open under the player
        player.x = 40 * TILE;
        t.cw.updateWorldRules(); // same rev, same hour: the pending retry runs
        expect(t.sim.state.mapGrid[21][4]).toBe(T_BLDG);
    });

    it('a rebuilt city has no scars', async () => {
        const t = await setup({ p: { label: 'p', when: FLAG, rect: ALLEY, mode: 'rubble_alley' } });
        t.on();
        t.cw.updateWorldRules();
        t.sim.city.buildCity();
        expect(t.sim.state.mapGrid[20][4]).toBe(T_BLDG);
        expect(t.grid.worldOverlay.size).toBe(0);
    });
});
