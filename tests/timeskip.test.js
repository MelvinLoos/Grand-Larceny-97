import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// Gameplay time skips (PR 14): a hospital night, a cell and a spray booth all move the day clock without touching
// simClock.now (so the weather schedule and every seeded RNG stream stay exactly where they were).
describe('clock skips', () => {
    it('WASTED! costs 4 hours, BUSTED! 6, and the pager says so', async () => {
        for (const [reason, hours] of [
            ['WASTED!', 4],
            ['BUSTED!', 6]
        ]) {
            const sim = await boot(1997);
            const { worldClock } = await import('../src/sim/worldclock.js');
            const { simClock } = await import('../src/sim/clock.js');
            sim.state.player.cash = 5000;
            const now = simClock.now;
            sim.combat.triggerWastedOrBusted(reason);
            sim.tick(200);
            expect(simClock.now).toBeGreaterThan(now); // the sim clock only moved by the ticks
            expect(worldClock.offsetHours).toBeCloseTo(hours, 9);
            const expected = (((16.5 + hours + simClock.now / 20) % 24) + 24) % 24;
            expect(worldClock.tod()).toBeCloseTo(expected, 4);
            expect(sim.log).toContain('pager');
        }
    });

    it('a spray respray takes an hour out of the day', async () => {
        const sim = await boot(1997);
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { DIR_VECS } = await import('../src/world/lanes.js');
        const { bays, player } = sim.state;
        const bay = bays.find((b) => b.type === 'spray');
        expect(bay).toBeTruthy();
        const car = sim.entities.createCar('blitz', bay.x, bay.y, DIR_VECS[(bay.dir + 2) % 4].ang, 'player');
        sim.entities.addCar(car);
        car.driver = true;
        player.inCar = car;
        player.cash = 5000;
        sim.tick(60 * 6);
        expect(bay.state).not.toBe('service');
        expect(worldClock.offsetHours).toBeCloseTo(1, 9);
        expect(player.cash).toBe(4000); // and it still charges for the paint from the wallet
    });

    it('a fresh world reset wipes the offset back to 16:30', async () => {
        const sim = await boot(1997);
        const { worldClock } = await import('../src/sim/worldclock.js');
        worldClock.advanceHours(7);
        expect(worldClock.tod()).toBeCloseTo(23.5);
        sim.entities.populateWorld();
        expect(worldClock.offsetHours).toBe(0);
        expect(worldClock.tod()).toBeCloseTo(16.5);
    });
});
