import { describe, expect, it } from 'vitest';
import { MAP_SIZE, T_ALLEY, TILE } from '../src/config.js';
import { mockFixtureCampaign, readFixture } from './helpers/campaign-fixture.js';
import { boot } from './harness.js';

mockFixtureCampaign();

// The FROZEN demo consequences (tests/fixtures/campaign/world.json, favors.json; the real story's twin is world-campaign.test.js): inert in a new game, and with every demo flag forced the
// city still validates, the graphs are untouched and traffic keeps moving past the checkpoint and the patches.

const read = readFixture;

async function setup() {
    const sim = await boot(1997);
    const story = await import('../src/sim/missions/story.js');
    const cw = await import('../src/sim/consequences/world.js');
    const sites = await import('../src/sim/consequences/sites.js');
    const grid = await import('../src/world/grid.js');
    return { sim, story, cw, sites, grid };
}

describe('frozen demo consequences', () => {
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

    it('with every flag forced: patches and gate apply, the city validates, the road graph is untouched', async () => {
        const t = await setup();
        const rg = await import('../src/world/roadgraph.js');
        const roadCount = rg.roadEdges.count;
        const before = Uint8Array.from(t.grid.tileType);
        t.story.setFlag('faction.volta', 1);
        t.story.setFlag('faction.dentist', 1);
        t.sim.state.story.completed.push('act1.hookline');
        t.story.bumpRev();
        t.cw.updateWorldRules();
        const after = t.grid.tileType;
        const changed = [...after.keys()].filter((i) => after[i] !== before[i]);
        expect(changed.length).toBeGreaterThanOrEqual(3);
        for (let x = 71; x <= 73; x++) expect(t.sim.state.mapGrid[52][x]).toBe(T_ALLEY);
        expect(t.sim.state.mapGrid[75][52]).toBe(T_ALLEY); // the breached precinct wing
        expect(rg.roadEdges.count).toBe(roadCount);
        expect(t.sim.city.validateCity()).toEqual({ ok: true, errors: [] });
        // no road or water tile changed
        for (const i of changed) expect([3, 4, 5, 0]).not.toContain(before[i]);
        expect(read('world.json').patches['hookline-scar'].rect.x0).toBe(71);
    });

    it('1,800-tick soak with the checkpoint, patches and gate active keeps traffic moving', async () => {
        const t = await setup();
        const { sim } = t;
        const { player, camera, cars, mapGrid } = sim.state;
        t.story.setFlag('faction.volta', 1);
        t.story.setFlag('faction.dentist', 1);
        sim.state.story.completed.push('act1.hookline');
        t.story.bumpRev();
        player.x = camera.x = 50.5 * TILE; // beside the east end of the Harbor bridge: the checkpoint posts its cops
        player.y = camera.y = 70.5 * TILE;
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
                const tx = Math.floor(c.x / TILE);
                const ty = Math.floor(c.y / TILE);
                const x =
                    tx >= 0 && ty >= 0 && tx < MAP_SIZE && ty < MAP_SIZE && mapGrid[ty][tx] === sim.config.T_ROAD_X;
                if (x && !onX.has(c.id)) {
                    onX.add(c.id);
                    crossings++;
                } else if (!x) onX.delete(c.id);
            }
        });
        expect(sawCops).toBe(true); // the checkpoint was manned (traffic may later run its cops down)
        expect(crossings).toBeGreaterThan(150);
        expect(maxStuck).toBeLessThan(10);
        expect(cars.filter((c) => c.aiMode === 'traffic' && (c.stuckT || 0) > 10)).toHaveLength(0);
    }, 120000);
});
