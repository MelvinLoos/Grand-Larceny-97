import { describe, expect, it } from 'vitest';
import { simClock } from '../src/sim/clock.js';
import { weather } from '../src/sim/weather.js';
import { DAY_SEC, START_TOD, ambientAt, litFraction, worldClock } from '../src/sim/worldclock.js';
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

describe('night glow', () => {
    it('lamps and windows glow only when dark, fading in through dusk', () => {
        const at = (h) => {
            worldClock.override = h;
            worldClock.update();
            return worldClock.glow01;
        };
        expect(at(12)).toBe(0);
        expect(at(19)).toBeGreaterThan(0);
        expect(at(19)).toBeLessThan(1);
        expect(at(23)).toBe(1);
        worldClock.override = null;
    });
    it('more windows are lit in the evening than before dawn', () => {
        expect(litFraction(20)).toBeGreaterThan(litFraction(3));
        expect(litFraction(25)).toBe(litFraction(1));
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

describe('arcade clock pacing', () => {
    const at = (t) => {
        worldClock.override = null;
        worldClock.reset();
        simClock.now = t;
        worldClock.update();
        return worldClock;
    };

    it('runs an 8-minute day from 16:30 and stays full daylight for the first 10 s', () => {
        expect(DAY_SEC).toBe(480);
        expect(START_TOD).toBe(16.5);
        const start = at(0);
        expect(start.tod()).toBeCloseTo(16.5);
        expect(start.day01).toBe(1);
        expect(start.dark).toBe(false);

        expect(at(10).tod()).toBeCloseTo(17); // exactly the last full-day key
        expect(at(10).day01).toBe(1);
        expect(at(10).dark).toBe(false);

        const dusk = at(30); // 18:00: golden hour on its way down
        expect(dusk.tod()).toBeCloseTo(18);
        expect(dusk.day01).toBeLessThan(0.98);
        expect(dusk.glow01).toBeGreaterThan(0);

        const night = at(90); // 21:00: neon
        expect(night.tod()).toBeCloseTo(21);
        expect(night.day01).toBe(0);
        expect(night.glow01).toBe(1);
        worldClock.override = null;
        simClock.now = 0;
    });

    it('advanceHours skips the day clock without touching simClock.now', () => {
        worldClock.override = null;
        worldClock.reset();
        simClock.now = 0;
        worldClock.update();
        const now = simClock.now;
        worldClock.advanceHours(4);
        expect(simClock.now).toBe(now);
        expect(worldClock.tod()).toBeCloseTo(START_TOD + 4);
        worldClock.advanceHours(20); // wraps back around
        expect(worldClock.tod()).toBeCloseTo(START_TOD);
        worldClock.reset();
        expect(worldClock.offsetHours).toBe(0);
        expect(worldClock.daySec).toBe(DAY_SEC);
        expect(worldClock.tod()).toBeCloseTo(START_TOD);
    });

    it('lightning briefly washes the ambient toward blue-white, then lets it fall back', () => {
        worldClock.override = 1; // deep night
        weather.rain01 = 0;
        weather.overcast01 = 0;
        weather.lightning01 = 0;
        worldClock.update();
        const dark = worldClock.ambient.r;
        weather.lightning01 = 1;
        worldClock.update();
        expect(worldClock.ambient.r).toBeGreaterThan(dark + 0.3);
        expect(worldClock.ambient.b).toBeGreaterThan(worldClock.ambient.r);
        weather.lightning01 = 0;
        worldClock.override = null;
    });
});
