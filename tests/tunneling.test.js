import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

const T = 144;

async function open() {
    const sim = await boot(1997, { populate: false });
    const { update } = await import('../src/update.js');
    return { sim, update, ...sim.state };
}

// A clean building face on the ground plane: open road west of it for 300 px, a wall to the east.
// Returns { y, x0 (a clear start), xf (the first wall x) }
function findWall(sim) {
    const { isSolidAt, isWallAt } = sim.city;
    for (let ty = 4; ty < 70; ty++) {
        const y = (ty + 0.5) * T;
        for (let tx = 4; tx < 70; tx++) {
            const xo = (tx + 0.5) * T;
            if (isSolidAt(xo + T, y, 16) === false) continue;
            let clear = true;
            for (let x = xo - 300; x <= xo + 24 && clear; x += 24) clear = !isSolidAt(x, y, 16);
            if (!clear) continue;
            for (let x = xo; x < xo + 2 * T; x += 0.5) if (isWallAt(x, y, 1)) return { y, x0: xo - 280, xf: x };
        }
    }
    throw new Error('no wall face found');
}

const drive = (sim, type, x, y, angle) => {
    const c = sim.entities.createCar(type, x, y, angle, 'player');
    c.driver = true;
    c.hp = c.maxHp = 1e6; // the crash must not wreck it: a wreck stops being simulated
    sim.entities.addCar(c);
    sim.state.player.inCar = c;
    sim.state.player.x = x;
    sim.state.player.y = y;
    return c;
};
const clear = (sim, c) =>
    !sim.city.blockerAt(c.x, c.y, c.spec.w * 0.52, c.z, c.level) &&
    !sim.city.isSolidAt(c.x, c.y, c.spec.w * 0.4, c.level, c.z);

describe('fast bodies never get into a wall', () => {
    for (const type of ['unicorn', 'streetbike']) {
        for (const [label, dt] of [
            ['60 Hz', 1 / 60],
            ['a 1/20 s hitch step', 1 / 20]
        ]) {
            it(`${type} into a tile wall at 600 px/s (${label}): stays out, then reverses away`, async () => {
                const { sim, update } = await open();
                const w = findWall(sim);
                for (const heading of [0, Math.PI / 5]) {
                    const c = drive(sim, type, w.x0, w.y - (heading ? 40 : 0), heading);
                    for (let i = 0; i < (heading ? 24 : 90); i++) {
                        if (i % 6 === 0) {
                            c.vx = Math.cos(heading) * 600; // re-launched every few steps: every one is a fresh 600 px/s hit
                            c.vy = Math.sin(heading) * 600;
                        }
                        update(dt);
                        expect([type, label, heading, i, clear(sim, c)]).toEqual([type, label, heading, i, true]);
                    }
                    // wedged-proof: against the wall the car can still back out
                    if (!heading) {
                        sim.state.keys.KeyS = true;
                        const xHit = c.x;
                        for (let i = 0; i < 40; i++) update(1 / 60);
                        sim.state.keys.KeyS = false;
                        expect(c.x).toBeLessThan(xHit);
                    }
                    sim.state.cars.splice(sim.state.cars.indexOf(c), 1);
                }
            });
        }
    }

    it('a bike never passes a thin garage parapet at 600 px/s, even on a hitch step', async () => {
        const { sim, update } = await open();
        const { GARAGES } = await import('../src/world/garages.js');
        const g = GARAGES.find((q) => q.id === 'financial');
        for (const dt of [1 / 60, 1 / 20]) {
            const c = drive(sim, 'streetbike', g.x0 + 150, g.y0 + 300, Math.PI);
            c.level = 1;
            c.z = 40;
            for (let i = 0; i < 60; i++) {
                if (i % 5 === 0) {
                    c.vx = -600;
                    c.vy = 0;
                }
                update(dt);
                expect(c.x).toBeGreaterThan(g.x0 + 4); // never through the 12 px west parapet
                expect(c.level).toBe(1);
            }
            sim.state.cars.splice(sim.state.cars.indexOf(c), 1);
        }
    });
});

describe('depenetration', () => {
    it('a player-driven car found inside a wall is pushed out on the next tick', async () => {
        const { sim, update } = await open();
        const w = findWall(sim);
        const c = drive(sim, 'bumbler', w.xf + 5, w.y, 0);
        expect(clear(sim, c)).toBe(false);
        update(1 / 60);
        expect(clear(sim, c)).toBe(true);
        expect(c.x).toBeLessThan(w.xf); // out the open side, the shortest way
        expect(w.xf - c.x).toBeLessThan(40);
    });

    it('a walker pushed slightly into a wall edge is put back on walkable ground on the next tick', async () => {
        const { sim, update, player } = await open();
        const w = findWall(sim);
        player.inCar = null;
        player.level = 0;
        player.z = 0;
        player.x = w.xf + 6;
        player.y = w.y;
        expect(sim.city.walkBlockedAt(player.x, player.y, 11)).toBe(true);
        update(1 / 60);
        expect(sim.city.walkBlockedAt(player.x, player.y, 11)).toBe(false);
        expect(player.x).toBeLessThan(w.xf);
    });

    it('a bike spill beside a wall puts the rider on open ground, never inside it', async () => {
        const { sim, player } = await open();
        const { spillRider, SPILL } = await import('../src/sim/bikes.js');
        const w = findWall(sim);
        const bike = drive(sim, 'streetbike', w.xf - 12, w.y, 0);
        bike.vx = 400;
        expect(spillRider(bike, 420, SPILL.wall)).toBe(true);
        expect(player.inCar).toBeNull();
        expect(sim.city.walkBlockedAt(player.x, player.y, 11)).toBe(false);
    });
});
