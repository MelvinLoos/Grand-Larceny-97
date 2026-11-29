import { describe, expect, it } from 'vitest';
import { boot, snapshot } from './harness.js';

// 600 fixed steps: walk to the parked Hellcrab -> carjack-free entry -> drive hard -> bail out -> shoot -> wanted 2
// -> blow up the nearest car and watch its chain explosion arrive via the sim timer queue.
async function goldenRun(seed) {
    const sim = await boot(seed);
    const { state, combat, heat } = sim;
    const { player, keys, cars } = state;
    const car = cars.find((c) => c.typeKey === 'hellcrab' && c.aiMode === 'parked');
    const stages = {};

    sim.tick(600, (i) => {
        // 0-179: walk toward the car (re-aimed every step), enter it when close
        if (i < 180 && !player.inCar) {
            const dx = car.x - player.x;
            const dy = car.y - player.y;
            keys.KeyD = dx > 6;
            keys.KeyA = dx < -6;
            keys.KeyS = dy > 6;
            keys.KeyW = dy < -6;
            if (Math.hypot(dx, dy) < 50) {
                keys.KeyD = keys.KeyA = keys.KeyS = keys.KeyW = false;
                combat.toggleEnterExitVehicle();
                stages.entered = i;
            }
        }
        // 200-359: full throttle, steering right so it ends up in something solid
        if (i === 200) {
            keys.KeyW = true;
            keys.KeyD = true;
        }
        if (i === 330) keys.KeyD = false;
        // 360: bail out and put the keys down
        if (i === 360) {
            keys.KeyW = false;
            keys.KeyD = false;
            if (player.inCar) combat.toggleEnterExitVehicle();
            stages.exited = i;
        }
        // 380-419: hold FIRE with the pistol
        keys.Fire = i >= 380 && i < 420;
        // 450: heat to wanted level 2
        if (i === 450) {
            heat.addCrime('scripted', { amount: 2 });
            stages.wanted = player.wanted;
        }
        // 500: destroy the nearest living car; the blast must land 4 steps later, via the timer queue
        if (i === 500) {
            const target = cars
                .filter((c) => c.hp > 0 && c !== player.inCar)
                .sort(
                    (a, b) => Math.hypot(a.x - player.x, a.y - player.y) - Math.hypot(b.x - player.x, b.y - player.y)
                )[0];
            stages.pendingBefore = sim.timers.pendingTimers();
            stages.explosionsBefore = sim.log.filter((n) => n === 'explosion').length;
            combat.destroyCar(target, true);
            stages.pendingAfter = sim.timers.pendingTimers();
        }
        if (i === 503) stages.explosionsAt503 = sim.log.filter((n) => n === 'explosion').length;
        if (i === 504) stages.explosionsAt504 = sim.log.filter((n) => n === 'explosion').length;
    });

    return { sim, stages, snap: snapshot(sim) };
}

describe('600-tick golden run', () => {
    it('is exactly reproducible from a seed', async () => {
        const a = await goldenRun(1997);
        const b = await goldenRun(1997);
        expect(b.snap).toEqual(a.snap);
        expect(b.stages).toEqual(a.stages);
        expect(b.sim.log).toEqual(a.sim.log);
    }, 20000);

    it('differs for a different seed', async () => {
        const a = await goldenRun(1997);
        const b = await goldenRun(4242);
        expect(b.snap).not.toEqual(a.snap);
    }, 20000);

    it('plays out the scripted scenario and locks the result', async () => {
        const { stages, snap } = await goldenRun(1997);
        expect(stages.entered).toBeDefined();
        expect(stages.exited).toBe(360);
        expect(stages.wanted).toBeGreaterThanOrEqual(2);
        // the chain explosion is queued, not instant: nothing at the call, exactly one blast 4 steps on
        expect(stages.pendingAfter).toBe(stages.pendingBefore + 1);
        expect(stages.explosionsAt503).toBe(stages.explosionsBefore);
        expect(stages.explosionsAt504).toBe(stages.explosionsBefore + 1);
        expect(snap.events.shoot).toBeGreaterThan(0);
        expect(snap.events.door).toBeGreaterThan(0);
        expect({ stages, snap }).toMatchSnapshot();
    });
});

describe('sim timer queue', () => {
    it('does not run while the game is not ticking, then fires on resume', async () => {
        const sim = await boot(1997);
        let fired = 0;
        sim.timers.after(0.06, () => fired++);
        expect(sim.timers.pendingTimers()).toBe(1);
        expect(fired).toBe(0); // no update() calls = a paused game: the timer stays queued
        sim.tick(3);
        expect(fired).toBe(0);
        sim.tick(1);
        expect(fired).toBe(1);
        expect(sim.timers.pendingTimers()).toBe(0);
    });

    it('populateWorld (restart) drops stale timers', async () => {
        const sim = await boot(1997);
        sim.timers.after(1, () => {});
        sim.entities.populateWorld();
        expect(sim.timers.pendingTimers()).toBe(0);
    });
});
