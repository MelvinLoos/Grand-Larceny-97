import { describe, expect, it } from 'vitest';
import { simClock } from '../src/sim/clock.js';
import { DAY_SEC, START_TOD, ambientAt, worldClock } from '../src/sim/worldclock.js';
import { KIND, LightTable } from '../src/render/lighttable.js';

describe('world clock', () => {
    it('starts at START_TOD and advances with the sim clock', () => {
        worldClock.override = null;
        simClock.reset();
        expect(worldClock.tod()).toBeCloseTo(START_TOD);
        simClock.now = DAY_SEC / 24; // one in-game hour
        expect(worldClock.tod()).toBeCloseTo(START_TOD + 1);
        simClock.now = DAY_SEC;
        expect(worldClock.tod()).toBeCloseTo(START_TOD); // wraps after a full day
        simClock.reset();
    });
    it('is bright at noon, dark at midnight, warm at dusk', () => {
        expect(ambientAt(12)).toEqual({ r: 1, g: 1, b: 1 });
        const night = ambientAt(0);
        expect(night.r).toBeLessThan(0.3);
        expect(night.b).toBeGreaterThan(night.r);
        const dusk = ambientAt(19);
        expect(dusk.r).toBeGreaterThan(dusk.b);
    });
    it('wraps hours and keeps day01 in 0..1; dark only outside full day', () => {
        expect(ambientAt(36)).toEqual(ambientAt(12));
        expect(ambientAt(-12)).toEqual(ambientAt(12));
        worldClock.override = 12;
        worldClock.update();
        expect(worldClock.day01).toBe(1);
        expect(worldClock.dark).toBe(false);
        worldClock.override = 1;
        worldClock.update();
        expect(worldClock.day01).toBe(0);
        expect(worldClock.dark).toBe(true);
        worldClock.override = null;
    });
});

describe('light table', () => {
    it('stores lights, clears, and drops past its cap', () => {
        const t = new LightTable(2);
        expect(t.add(KIND.RADIAL, 1, 2, 0, 50, 0xffffff, 1)).toBe(true);
        expect(t.add(KIND.CONE, 3, 4, 1, 80, 0xff0000, 0.5)).toBe(true);
        expect(t.add(KIND.RADIAL, 5, 6, 0, 10, 0, 1)).toBe(false);
        expect(t.count).toBe(2);
        expect(t.x[1]).toBe(3);
        expect(t.kind[1]).toBe(KIND.CONE);
        t.clear();
        expect(t.count).toBe(0);
    });
});
