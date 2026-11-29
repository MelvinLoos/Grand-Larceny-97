import { describe, expect, it } from 'vitest';
import { boot, snapshot } from './harness.js';
import { STEP, createStepper } from '../src/sim/loop.js';

describe('fixed-step stepper', () => {
    it('runs steps at 60 Hz regardless of frame rate', () => {
        for (const hz of [30, 60, 144, 240]) {
            const s = createStepper();
            let steps = 0;
            for (let f = 0; f < hz * 10; f++) s.frame(1 / hz, () => steps++);
            expect(Math.abs(steps - 600)).toBeLessThanOrEqual(1);
        }
    });

    it('caps catch-up at 5 steps and drops the backlog', () => {
        const s = createStepper();
        let steps = 0;
        s.frame(2, () => steps++); // a 2 s stall (tab in background)
        expect(steps).toBe(5);
        expect(s.alpha).toBeLessThan(1);
        steps = 0;
        s.frame(STEP, () => steps++); // no spiral of death: the next normal frame runs one step
        expect(steps).toBe(1);
    });

    it('reports alpha as progress into the next step', () => {
        const s = createStepper();
        s.frame(STEP * 1.5, () => {});
        expect(s.steps).toBe(1);
        expect(s.alpha).toBeCloseTo(0.5, 6);
    });
});

describe('same simulation at any refresh rate', () => {
    async function run(hz) {
        const sim = await boot(1997);
        const { keys } = sim.state;
        const s = createStepper();
        let n = 0;
        while (n < 600) {
            s.frame(1 / hz, () => {
                if (n === 0) keys.KeyD = true;
                if (n === 200) keys.KeyD = false;
                sim.tick(1);
                n++;
            });
        }
        return snapshot(sim);
    }

    it('30, 60 and 144 Hz displays end in an identical world state', async () => {
        const a = await run(60);
        expect(await run(30)).toEqual(a);
        expect(await run(144)).toEqual(a);
    }, 20000);
});

describe('render interpolation', () => {
    it('shortest-arc angle lerp never spins the long way', async () => {
        await boot(1997, { populate: false });
        const { lerpAngle, wrapPi } = await import('../src/sim/interp.js');
        const prev = Math.PI - 0.1;
        const cur = -Math.PI + 0.1; // crossed +-PI: really a +0.2 rad turn
        expect(wrapPi(cur - prev)).toBeCloseTo(0.2, 10);
        expect(wrapPi(lerpAngle(prev, cur, 0.5) - Math.PI)).toBeCloseTo(0, 10);
        expect(lerpAngle(prev, cur, 0)).toBeCloseTo(prev, 10);
    });

    it('lerps poses, skips teleports, and restores the true state exactly', async () => {
        const sim = await boot(1997);
        const { applyInterp, restoreInterp, snapshotPrev } = await import('../src/sim/interp.js');
        const { cars, peds, player, camera } = sim.state;
        const [a, b] = cars;
        snapshotPrev();
        const ax = a.x;
        const bx = b.x;
        a.x += 10; // a normal step of motion
        b.x += 1000; // a teleport (traffic recycle / respawn)
        const before = JSON.stringify([cars, peds, player, camera]);
        applyInterp(0.5);
        expect(a.x).toBeCloseTo(ax + 5, 9);
        expect(b.x).toBe(bx + 1000);
        restoreInterp();
        expect(JSON.stringify([cars, peds, player, camera])).toBe(before);
    });

    it('a car spawned mid-step (no previous pose) is drawn where it is', async () => {
        const sim = await boot(1997);
        const { applyInterp, restoreInterp } = await import('../src/sim/interp.js');
        const c = sim.entities.createCar('bumbler', 100, 100, 1, 'traffic');
        sim.state.cars.push(c);
        applyInterp(0.3);
        expect([c.x, c.y, c.angle]).toEqual([100, 100, 1]);
        restoreInterp();
        expect(c.x).toBe(100);
    });
});
