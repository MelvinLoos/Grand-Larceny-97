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

    it('follows the WorldClock schedule: work by day, hangout in the evening, home at night', async () => {
        const { sim, cz, walkNodes } = await open(200);
        const { worldClock } = await import('../src/sim/worldclock.js');
        expect(cz.phaseAt(8)).toBe(1);
        expect(cz.phaseAt(12)).toBe(1);
        expect(cz.phaseAt(17)).toBe(2);
        expect(cz.phaseAt(22)).toBe(2);
        expect(cz.phaseAt(23)).toBe(0);
        expect(cz.phaseAt(3)).toBe(0);

        const dist = (i, n) =>
            Math.hypot(
                cz.citizens.x[i] - (walkNodes.tx[n] + 0.5) * 144,
                cz.citizens.y[i] - (walkNodes.ty[n] + 0.5) * 144
            );
        sim.state.player.x = sim.state.camera.x = 20;
        sim.state.player.y = sim.state.camera.y = 20; // everyone far away

        const leg = async (tod, target) => {
            worldClock.override = tod;
            const d0 = [];
            for (let i = 0; i < 200; i++) d0.push(dist(i, cz.citizens[target][i]));
            // drive the A-Life table directly: one pass over every row per simulated second
            const passes = Math.ceil(cz.citizens.count / cz.SLICE_ROWS);
            for (let k = 0; k < 90 * passes; k++) cz.updateCitizens();
            let closer = 0;
            for (let i = 0; i < 200; i++) if (dist(i, cz.citizens[target][i]) < d0[i] - 150) closer++;
            return closer;
        };
        expect(await leg(8, 'work')).toBeGreaterThan(120); // 07:00-17:00: to work
        expect(await leg(18, 'hangout')).toBeGreaterThan(120); // 17:00-23:00: to the hangout
        expect(await leg(2, 'home')).toBeGreaterThan(120); // 23:00-07:00: home
        worldClock.override = null;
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

describe('living-city weather behaviour', () => {
    it('thins the streets late at night and in heavy rain, without an RNG draw', async () => {
        const { cz } = await open(10);
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        weather.override = null;
        weather.rain01 = 0;
        worldClock.override = 12;
        expect(cz.citizenDensity()).toBe(1);
        worldClock.override = 2;
        expect(cz.citizenDensity()).toBeCloseTo(0.55);
        worldClock.override = 12;
        weather.rain01 = 0.5;
        expect(cz.citizenDensity()).toBeCloseTo(0.6);
        worldClock.override = 2;
        expect(cz.citizenDensity()).toBeCloseTo(0.33);

        weather.rain01 = 0;
        cz.initCitizens(0); // resets the spawn credit
        let allowed = 0;
        for (let i = 0; i < 10000; i++) if (cz.ambientWakeAllowed()) allowed++;
        expect(allowed).toBeGreaterThan(5400);
        expect(allowed).toBeLessThan(5600);
        weather.rain01 = 0;
        worldClock.override = null;
    });

    it('moves un-panicked walkers 1.3x faster out of the rain', async () => {
        const { sim, cz } = await open(137); // exactly one slicer tick covers the whole table
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        sim.state.player.x = sim.state.camera.x = 20;
        sim.state.player.y = sim.state.camera.y = 20;
        worldClock.override = 8; // work leg: everyone is walking
        const step = (rain) => {
            weather.override = null;
            weather.rain01 = rain;
            const x0 = Array.from(cz.citizens.x.slice(0, 137));
            const y0 = Array.from(cz.citizens.y.slice(0, 137));
            cz.updateCitizens(); // each MACRO row walks exactly one second
            let sum = 0;
            for (let i = 0; i < 137; i++) sum += Math.hypot(cz.citizens.x[i] - x0[i], cz.citizens.y[i] - y0[i]);
            return sum / 137;
        };
        const dry = step(0);
        const wet = step(0.6);
        expect(dry).toBeGreaterThan(30);
        expect(wet / dry).toBeGreaterThan(1.15);
        expect(wet / dry).toBeLessThan(1.45);
        weather.rain01 = 0;
        worldClock.override = null;
    });
});
