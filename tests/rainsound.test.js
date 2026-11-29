import { describe, expect, it } from 'vitest';
import { CUTOFF_CAR, CUTOFF_OPEN, RAIN_HISS, rainMix } from '../src/audio/weather.js';

describe('rain sound mix', () => {
    it('is silent when dry and builds with the rain, clamped', () => {
        expect(rainMix(0, false).hiss).toBe(0);
        const light = rainMix(0.3, false).hiss;
        const heavy = rainMix(1, false).hiss;
        expect(heavy).toBeCloseTo(RAIN_HISS);
        expect(light).toBeGreaterThan(0);
        expect(light).toBeLessThan(heavy / 2); // not linear: light rain is quiet
        expect(rainMix(5, false).hiss).toBeCloseTo(RAIN_HISS);
        expect(rainMix(-1, false).hiss).toBe(0);
    });
    it('the car roof muffles the hiss and adds a little drumming', () => {
        const open = { ...rainMix(1, false) };
        const car = { ...rainMix(1, true) };
        expect(open.cutoff).toBe(CUTOFF_OPEN);
        expect(car.cutoff).toBe(CUTOFF_CAR);
        expect(car.hiss).toBeLessThan(open.hiss);
        expect(car.rumble).toBeGreaterThan(open.rumble);
    });
});
