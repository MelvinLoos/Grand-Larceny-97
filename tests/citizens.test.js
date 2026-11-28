import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open(n = 1500) {
    const sim = await boot(1997);
    const cz = await import('../src/sim/citizens.js');
    const { walkNodes } = await import('../src/world/roadgraph.js');
    const { colorStr } = await import('../src/world/colors.js');
    sim.state.peds.length = 0;
    cz.initCitizens(n);
    cz.life.enabled = true;
    return { sim, cz, walkNodes, colorStr, ...sim.state };
}
const clean = (sim) => sim.state.peds.length;

describe('citizen table', () => {
    it('is filled from the run seed alone, on walkable nodes, without touching the sim RNG', async () => {
        const { sim, cz, walkNodes } = await open();
        const rng = sim.rng.getState();
        cz.initCitizens(1500);
        expect(sim.rng.getState()).toBe(rng);
        expect(cz.citizens.count).toBe(1500);
        for (let i = 0; i < cz.citizens.count; i += 97) {
            expect(cz.citizens.home[i]).toBeLessThan(walkNodes.count);
            expect(cz.citizens.flags[i] & cz.CF.ALIVE).toBeTruthy();
        }
        const a = Array.from(cz.citizens.seed.slice(0, 50));
        const b = await open();
        expect(Array.from(b.cz.citizens.seed.slice(0, 50))).toEqual(a);
    });

    it('MACRO citizens follow the schedule: home first, then toward work', async () => {
        const { sim, cz, walkNodes } = await open(200);
        const dist = (i, n) =>
            Math.hypot(
                cz.citizens.x[i] - (walkNodes.tx[n] + 0.5) * 144,
                cz.citizens.y[i] - (walkNodes.ty[n] + 0.5) * 144
            );
        sim.state.player.x = sim.state.camera.x = 20;
        sim.state.player.y = sim.state.camera.y = 20; // everyone far away
        sim.tick(60 * 19);
        let home = 0;
        const d0 = [];
        for (let i = 0; i < 200; i++) {
            if (dist(i, cz.citizens.home[i]) < 150) home++;
            d0.push(dist(i, cz.citizens.work[i]));
        }
        expect(home).toBeGreaterThan(180); // the home leg: they stay put
        sim.tick(60 * 20); // the work leg
        let closer = 0;
        for (let i = 0; i < 200; i++) if (dist(i, cz.citizens.work[i]) < d0[i] - 100) closer++;
        expect(closer).toBeGreaterThan(100);
    }, 20000);

    it('is deterministic: the same run moves every row the same way', async () => {
        const run = async () => {
            const { sim, cz } = await open(300);
            sim.state.player.x = sim.state.camera.x = 20;
            sim.state.player.y = sim.state.camera.y = 20;
            sim.tick(600);
            return [Array.from(cz.citizens.x.slice(0, 300)), Array.from(cz.citizens.y.slice(0, 300))];
        };
        expect(await run()).toEqual(await run());
    }, 20000);
});

describe('hydration', () => {
    it('with the living city on, ambient peds are citizens and keep their looks; the table remembers where they went', async () => {
        const { sim, cz, colorStr, peds, player } = await open(3000);
        cz.life.enabled = true;
        sim.tick(60 * 12); // the table settles into tiers, peds are woken near the player
        expect(peds.length).toBeGreaterThan(0);
        const hydrated = [];
        for (let i = 0; i < cz.citizens.count; i++) if (cz.citizens.flags[i] & cz.CF.HYDRATED) hydrated.push(i);
        expect(hydrated.length).toBeGreaterThan(0);
        // every hydrated row's ped wears the row's colours
        const row = hydrated[0];
        const p = peds.find(
            (q) =>
                q.color === colorStr[cz.citizens.shirt[row]] &&
                q.hair === colorStr[cz.citizens.hair[row]] &&
                q.skin === colorStr[cz.citizens.skin[row]]
        );
        expect(p).toBeTruthy();
        // that ped is removed far away: the row dehydrates alive at the same spot
        const { freePed } = await import('../src/ecs/peds.js');
        const idx = peds.indexOf(p);
        const px = p.x;
        freePed(peds.splice(idx, 1)[0]);
        sim.tick(70);
        expect(cz.citizens.flags[row] & cz.CF.HYDRATED).toBe(0);
        expect(cz.citizens.flags[row] & cz.CF.ALIVE).toBeTruthy();
        expect(Math.abs(cz.citizens.x[row] - px)).toBeLessThan(80);
        void player;
    }, 30000);

    it('a killed citizen is gone from the table, then replaced by a new one after a minute', async () => {
        const { sim, cz, peds } = await open(3000);
        cz.life.enabled = true;
        sim.tick(60 * 12);
        let row = -1;
        for (let i = 0; i < cz.citizens.count; i++) if (cz.citizens.flags[i] & cz.CF.HYDRATED) row = i;
        expect(row).toBeGreaterThanOrEqual(0);
        const seed = cz.citizens.seed[row];
        for (const p of peds) if (p.hp > 0) p.hp = 0; // massacre; the ped pass frees them
        sim.tick(130);
        expect(cz.citizens.seed[row]).toBe(seed);
        expect(cz.citizens.flags[row] & cz.CF.ALIVE).toBe(0);
        sim.tick(60 * 70);
        expect(cz.citizens.flags[row] & cz.CF.ALIVE).toBeTruthy();
        expect(cz.citizens.seed[row]).not.toBe(seed);
    }, 30000);

    it('with the living city off, the old spawner runs and no citizen is woken', async () => {
        const { sim, cz } = await open(3000);
        cz.life.enabled = false;
        sim.tick(600);
        for (let i = 0; i < cz.citizens.count; i++) expect(cz.citizens.flags[i] & cz.CF.HYDRATED).toBe(0);
        expect(clean(sim)).toBeGreaterThan(0);
    });
});

describe('slicer budget', () => {
    it('scans the whole table once a second at under 0.5 ms a tick', async () => {
        const { sim, cz } = await open(8192);
        sim.state.player.x = sim.state.camera.x = 4000;
        sim.state.player.y = sim.state.camera.y = 4000;
        for (let i = 0; i < 120; i++) cz.updateCitizens(); // warm up
        const t0 = performance.now();
        for (let i = 0; i < 600; i++) cz.updateCitizens();
        const per = (performance.now() - t0) / 600;
        expect(cz.SLICE_ROWS * 60).toBeGreaterThanOrEqual(8192);
        expect(per).toBeLessThan(0.5);
    });
});
