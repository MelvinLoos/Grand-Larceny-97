import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAP_SIZE, T_ALLEY, TILE } from '../src/config.js';
import { boot } from './harness.js';

// The shipped campaign's consequences (src/data/world.json, favors.json): inert in a new game, and with everything forced on the
// city still validates, the road graph is untouched and traffic keeps moving past the checkpoints. Nothing here names a flag or
// a mission: it derives them from the files, so the next acts are covered the day they are authored. (world-demo.test.js is
// the same check on the frozen placeholder campaign.)

const read = (f) => JSON.parse(readFileSync(new URL(`../src/data/${f}`, import.meta.url), 'utf8'));

// every flag key and mission id a condition anywhere in world.json / favors.json mentions
function mentions(node, out = { flags: new Set(), missions: new Set() }) {
    if (Array.isArray(node)) node.forEach((n) => mentions(n, out));
    else if (node && typeof node === 'object') {
        if (node.type === 'flag') out.flags.add(node.key);
        if (node.type === 'mission_completed') out.missions.add(node.id);
        Object.values(node).forEach((v) => mentions(v, out));
    }
    return out;
}

async function setup() {
    const sim = await boot(1997);
    const story = await import('../src/sim/missions/story.js');
    const cw = await import('../src/sim/consequences/world.js');
    const grid = await import('../src/world/grid.js');
    return { sim, story, cw, grid };
}

// Forces every flag a world rule reads. Flags a `not` / `equals` clause turns off stay as they are by setting the value 1.
function forceAll(t) {
    const m = mentions([read('world.json'), read('favors.json')]);
    for (const k of m.flags) t.story.setFlag(k, 1);
    t.story.setFlag('act1.fall_guy', 1); // an `equals: 3` clause stays off, so the Nick-covered rules stay on
    for (const id of m.missions) t.sim.state.story.completed.push(id);
    t.story.bumpRev();
    t.cw.updateWorldRules();
}

describe('shipped consequences', () => {
    it('are inert in a new game', async () => {
        const t = await setup();
        const tiles = Uint8Array.from(t.grid.tileType);
        t.cw.updateWorldRules();
        const cur = t.cw.currentWorld();
        expect(cur.patches).toEqual([]);
        expect(cur.checkpoints).toEqual([]);
        expect(cur.activeServiceRules).toEqual([]);
        expect(cur.favors.unlocked).toEqual([]);
        expect(Uint8Array.from(t.grid.tileType)).toEqual(tiles);
    });

    it('with every flag forced: every patch applies, the city validates, the road graph is untouched', async () => {
        const t = await setup();
        const rg = await import('../src/world/roadgraph.js');
        const roadCount = rg.roadEdges.count;
        const before = Uint8Array.from(t.grid.tileType);
        forceAll(t);
        const world = read('world.json');
        const cur = t.cw.currentWorld();
        expect(cur.patches.map((p) => p.id).sort()).toEqual(Object.keys(world.patches).sort());
        expect(cur.checkpoints.length).toBe(Object.keys(world.checkpoints).length);
        const after = t.grid.tileType;
        const changed = [...after.keys()].filter((i) => after[i] !== before[i]);
        expect(changed.length).toBeGreaterThanOrEqual(3);
        for (const p of Object.values(world.patches).filter((p) => p.mode === 'rubble_alley'))
            for (let y = p.rect.y0; y <= p.rect.y1; y++)
                for (let x = p.rect.x0; x <= p.rect.x1; x++) expect(t.sim.state.mapGrid[y][x]).toBe(T_ALLEY);
        expect(rg.roadEdges.count).toBe(roadCount);
        expect(t.sim.city.validateCity()).toEqual({ ok: true, errors: [] });
        for (const i of changed) expect([3, 4, 5, 0]).not.toContain(before[i]); // no road or water tile changed
    });

    // beside each checkpoint's bridge the cops post up while traffic keeps crossing
    for (const [label, tx, ty] of [
        ['bridge:70 west', 46.5, 70.5],
        ['bridge:22 east', 50.5, 22.5]
    ]) {
        it(`1,800-tick soak at ${label} with everything active keeps traffic moving`, async () => {
            const t = await setup();
            const { sim } = t;
            const { player, camera, cars, mapGrid } = sim.state;
            forceAll(t);
            player.x = camera.x = tx * TILE;
            player.y = camera.y = ty * TILE;
            for (let i = 0; i < 25; i++) {
                const s = sim.city.pickRoadSpawnAnywhere();
                if (!s) continue;
                const c = sim.entities.createCar(sim.entities.pickCarType(0), s.x, s.y, s.angle, 'traffic');
                c.vx = Math.cos(s.angle) * c.cruiseSpeed;
                c.vy = Math.sin(s.angle) * c.cruiseSpeed;
                sim.entities.addCar(c);
            }
            const onX = new Set();
            let crossings = 0;
            let maxStuck = 0;
            let sawCops = false;
            sim.tick(1800, () => {
                sawCops ||= sim.state.peds.some((p) => p.checkpoint);
                for (const c of cars) {
                    if (c.aiMode !== 'traffic' || c.hp <= 0) continue;
                    maxStuck = Math.max(maxStuck, c.stuckT || 0);
                    const cx = Math.floor(c.x / TILE);
                    const cy = Math.floor(c.y / TILE);
                    const x =
                        cx >= 0 && cy >= 0 && cx < MAP_SIZE && cy < MAP_SIZE && mapGrid[cy][cx] === sim.config.T_ROAD_X;
                    if (x && !onX.has(c.id)) {
                        onX.add(c.id);
                        crossings++;
                    } else if (!x) onX.delete(c.id);
                }
            });
            expect(sawCops).toBe(true);
            expect(crossings).toBeGreaterThan(50);
            expect(maxStuck).toBeLessThan(10);
            expect(cars.filter((c) => c.aiMode === 'traffic' && (c.stuckT || 0) > 10)).toHaveLength(0);
        }, 120000);
    }
});
