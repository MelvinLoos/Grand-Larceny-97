import { describe, expect, it } from 'vitest';
import { RIVER } from '../src/river.js';
import { boot } from './harness.js';

// PR 16: the barge timetable, split out of barge.test.js so the heaviest suite runs on its own worker / shard.
// Every test runs with the weather pinned dry so the run is a pure function of the seed (no spray, no traction).

async function riverSim(seed = 1997) {
    const sim = await boot(seed);
    const bg = await import('../src/sim/barge.js');
    const { weather } = await import('../src/sim/weather.js');
    weather.override = 0;
    return { sim, bg };
}

const T = 144;

describe('scheduled river barge', () => {
    it('is docked, silent and dry for the whole golden window', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.barge.state).toBe('DOCKED');
        expect(bg.barge.moored).toBe('north');
        expect(bg.barge.y).toBe((bg.QUAY_ROW_N + 1) * T);
        sim.tick(1200); // 20 s: past the 600-tick golden run
        expect(bg.barge.state === 'DOCKED' || bg.barge.state === 'SAIL').toBe(true);
        expect(sim.events.count('foghorn')).toBe(0);
        expect(bg.BRIDGES.every((b) => b.phase === bg.BRIDGE_PHASE.CLOSED)).toBe(true);
    }, 60000);

    it('does not move a single pixel during the 600-tick golden run', async () => {
        const { sim, bg } = await riverSim();
        const y0 = bg.barge.y;
        sim.tick(600);
        expect(bg.barge.y).toBe(y0);
        expect(bg.barge.dy).toBe(0);
        expect(bg.bridgeOpenCount()).toBe(0);
    }, 30000);

    it('departs on the timetable and docks on the south quay inside its slot', async () => {
        const { sim, bg } = await riverSim();
        sim.tick(60 * 21);
        expect(bg.barge.state).toBe('DOCKED');
        sim.tick(60 * 2); // past FIRST_DEPART = 22 s
        expect(bg.barge.state).toBe('SAIL');
        expect(bg.barge.moored).toBe(null);
        expect(bg.barge.y).toBeGreaterThan((bg.QUAY_ROW_N + 1) * T);
        let arrived = -1;
        for (let s = 0; s < 120 && arrived < 0; s++) {
            sim.tick(60);
            if (bg.barge.state === 'DOCKED') arrived = 23 + s;
        }
        expect(arrived).toBeGreaterThan(0);
        const dwell = bg.FIRST_DEPART + bg.LEG_SLOT - arrived; // moored loading window before the next departure
        expect(dwell).toBeGreaterThan(10);
        expect(dwell).toBeLessThan(20);
        expect(bg.barge.moored).toBe('south');
        expect(bg.barge.y).toBe((bg.QUAY_ROW_S + 1) * T);
        expect(Math.abs(bg.barge.x - RIVER.center)).toBeLessThan(0.001);
    }, 200000);

    it('never opens more than one bridge at a time', async () => {
        const { sim, bg } = await riverSim();
        let worst = 0;
        sim.tick(60 * 70, () => {
            worst = Math.max(worst, bg.bridgeOpenCount());
        });
        expect(worst).toBe(1); // some bridge did lift, but never two
    }, 200000);
});
