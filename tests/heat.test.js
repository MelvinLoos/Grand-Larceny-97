import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

describe('mission heat curve', () => {
    it('eases early missions in and caps at 1.25x', async () => {
        const { heat, state } = await boot(1997, { populate: false });
        const { mission } = state;
        expect(heat.missionCurve()).toEqual({ mult: 1, cap: 4 }); // no active mission
        mission.active = true;
        const curve = (n) => {
            mission.completedCount = n;
            return heat.missionCurve();
        };
        expect(curve(0)).toEqual({ mult: 0.5, cap: 2 });
        expect(curve(1)).toEqual({ mult: 0.75, cap: 3 });
        expect(curve(2)).toEqual({ mult: 1, cap: 4 });
        expect(curve(4).mult).toBeCloseTo(1.16, 10);
        expect(curve(40)).toEqual({ mult: 1.25, cap: 4 });
    });
});

describe('unseen cooldown curve', () => {
    // Sub-1-star heat (no pursuit units are dispatched) cools 0.12 / s once unseen for more than 2 s
    const run = (sim, seconds) => {
        for (let i = 0; i < Math.round(seconds * 60); i++) sim.heat.updateHeat(1 / 60);
    };

    it('holds for 2s unseen, then drains at 0.12 per second', async () => {
        const sim = await boot(1997, { populate: false });
        sim.state.player.wanted = 0.5;
        run(sim, 1.9);
        expect(sim.state.player.wanted).toBe(0.5);
        run(sim, 2);
        const drained = 0.5 - sim.state.player.wanted;
        expect(drained).toBeGreaterThan(0.12 * 1.8);
        expect(drained).toBeLessThan(0.12 * 2.0 + 1e-9);
    });

    it('does not cool during probation', async () => {
        const sim = await boot(1997, { populate: false });
        sim.state.player.wanted = 0.5;
        sim.state.player.probation = 5;
        run(sim, 6);
        expect(sim.state.player.wanted).toBe(0.5);
    });
});
