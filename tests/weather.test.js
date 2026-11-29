import { describe, expect, it } from 'vitest';
import { simClock } from '../src/sim/clock.js';
import { RAIN_PERIOD, rainAt, weather } from '../src/sim/weather.js';

describe('weather', () => {
    it('is dry for the first 90 s and always within 0..1', () => {
        expect(rainAt(0)).toBe(0);
        for (let t = 0; t < RAIN_PERIOD * 200; t += 7) {
            const r = rainAt(t);
            expect(r).toBeGreaterThanOrEqual(0);
            expect(r).toBeLessThanOrEqual(1);
        }
    });
    it('is deterministic and rains some of the time, not always', () => {
        expect(rainAt(5000)).toBe(rainAt(5000));
        let wet = 0;
        const N = 4000;
        for (let i = 0; i < N; i++) if (rainAt(i * 13) > 0.05) wet++;
        expect(wet / N).toBeGreaterThan(0.08);
        expect(wet / N).toBeLessThan(0.6);
    });
    it('road soaks up in rain and dries afterwards', () => {
        weather.reset();
        weather.override = 1;
        for (let i = 0; i < 600; i++) weather.update(0.1);
        expect(weather.rain01).toBeGreaterThan(0.95);
        expect(weather.wet01).toBeGreaterThan(0.95);
        weather.override = 0;
        for (let i = 0; i < 100; i++) weather.update(0.1); // 10 s
        expect(weather.rain01).toBeLessThan(0.05);
        expect(weather.wet01).toBeGreaterThan(0.5); // still damp
        for (let i = 0; i < 1500; i++) weather.update(0.1); // 150 s more
        expect(weather.wet01).toBe(0);
        weather.override = null;
        weather.reset();
        simClock.reset();
    });
});
