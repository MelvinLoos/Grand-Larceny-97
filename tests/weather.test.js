import { beforeEach, describe, expect, it } from 'vitest';
import { simClock } from '../src/sim/clock.js';
import { getState, seed } from '../src/sim/rng.js';
import {
    FIRST_CLEAR_SEC,
    LIGHTNING_DECAY_SEC,
    THUNDER_COVER_SEC,
    WX,
    kindAt,
    overcastAt,
    rainAt,
    weather
} from '../src/sim/weather.js';

const reset = (s = 1997) => {
    seed(s);
    simClock.reset();
    weather.override = null;
    weather.reset();
};

// Runs `seconds` of sim time the way update.js does (clock first, then weather)
const run = (seconds, dt = 1 / 60) => {
    for (let i = 0, n = Math.round(seconds / dt); i < n; i++) {
        simClock.advance(dt);
        weather.update(dt);
    }
};

describe('coastal weather fronts', () => {
    beforeEach(() => reset());

    it('is dry for the first 25 s and always within 0..1', () => {
        for (let t = 0; t < FIRST_CLEAR_SEC; t += 0.25) expect(rainAt(t)).toBe(0);
        expect(kindAt(0)).toBe(WX.CLEAR);
        for (let t = 0; t < 24000; t += 7) {
            const r = rainAt(t);
            expect(r).toBeGreaterThanOrEqual(0);
            expect(r).toBeLessThanOrEqual(1);
        }
    });

    it('is deterministic from the seed and rains some of the time, not always', () => {
        const a = Array.from({ length: 500 }, (_, i) => rainAt(i * 13));
        reset(1997);
        const b = Array.from({ length: 500 }, (_, i) => rainAt(i * 13));
        expect(b).toEqual(a);
        reset(4242);
        expect(Array.from({ length: 50 }, (_, i) => rainAt(i * 13))).not.toEqual(a.slice(0, 50));

        reset(1997);
        let wet = 0;
        const N = 4000;
        for (let i = 0; i < N; i++) if (rainAt(i * 13) > 0.05) wet++;
        expect(wet / N).toBeGreaterThan(0.15);
        expect(wet / N).toBeLessThan(0.6);
    });

    it('telegraphs the first front with an overcast lead, then rains and storms inside 3 minutes', () => {
        reset();
        let onset = -1;
        for (let t = FIRST_CLEAR_SEC; t < 120 && onset < 0; t += 0.25) if (overcastAt(t) > 0) onset = t;
        expect(onset).toBeGreaterThanOrEqual(FIRST_CLEAR_SEC);
        expect(onset).toBeLessThan(FIRST_CLEAR_SEC + 1);

        let rain = -1;
        for (let t = onset; t < 150 && rain < 0; t += 0.25) if (rainAt(t) > 0) rain = t;
        expect(rain).toBeGreaterThanOrEqual(onset + 20); // the 20–25 s cloud lead
        expect(rain).toBeLessThan(onset + 26);
        expect(overcastAt(rain - 1)).toBeGreaterThan(0.9);

        let storm = -1;
        for (let t = rain; t < 300 && storm < 0; t += 0.25) if (kindAt(t) === WX.STORM) storm = t;
        expect(storm).toBeGreaterThan(rain);
        expect(storm).toBeLessThan(260); // a storm inside the first three minutes of a run
    });

    it('never draws from the gameplay RNG while ticking', () => {
        reset();
        const s = getState();
        run(600);
        expect(getState()).toBe(s);
    });
});

describe('storm cover and advisories', () => {
    beforeEach(() => reset());

    it('?rain= still pins the sky, and the road soaks up and dries as before', () => {
        weather.override = 1;
        run(60);
        expect(weather.rain01).toBeGreaterThan(0.95);
        expect(weather.wet01).toBeGreaterThan(0.95);
        expect(weather.kind).toBe(WX.STORM);
        weather.override = 0;
        run(10);
        expect(weather.rain01).toBeLessThan(0.05);
        expect(weather.wet01).toBeGreaterThan(0.5); // still damp
        run(150);
        expect(weather.wet01).toBe(0);
        weather.override = 0.4;
        run(5);
        expect(weather.kind).toBe(WX.RAIN);
        weather.override = null;
    });

    it('claps thunder every 20–32 s inside a storm and opens the cover window', () => {
        reset();
        // run into the first storm (starts ~74 s for seed 1997)
        let t = 0;
        while (kindAt(t) !== WX.STORM || t < 70) t += 0.25;
        simClock.now = t;
        weather.update(1 / 60);
        const claps = [];
        for (let i = 0; i < 60 * 50; i++) {
            simClock.advance(1 / 60);
            weather.update(1 / 60);
            if (weather.thunder) {
                weather.thunder = false;
                claps.push({ t: simClock.now, cover: weather.thunderCoverT, flash: weather.lightning01 });
                weather.lightning01 = 0; // let the next clap be visible
            }
        }
        expect(claps.length).toBeGreaterThanOrEqual(2);
        expect(claps[0].cover).toBeCloseTo(THUNDER_COVER_SEC);
        expect(claps[0].flash).toBe(1);
        for (let i = 1; i < claps.length; i++) {
            const gap = claps[i].t - claps[i - 1].t;
            expect(gap).toBeGreaterThan(19);
            expect(gap).toBeLessThan(34);
        }
        expect(THUNDER_COVER_SEC).toBeGreaterThan(LIGHTNING_DECAY_SEC);
    });

    it('the lightning flash decays in 0.15 s', () => {
        weather.override = null;
        weather.lightning01 = 1;
        for (let i = 0; i < Math.ceil(LIGHTNING_DECAY_SEC * 60) + 2; i++) {
            simClock.advance(1 / 60);
            weather.update(1 / 60);
        }
        expect(weather.lightning01).toBe(0);
    });

    it('pages exactly one weather advisory per incoming front', () => {
        reset();
        let advisories = 0;
        for (let i = 0; i < 60 * 80; i++) {
            simClock.advance(1 / 60);
            weather.update(1 / 60);
            if (weather.advisory) {
                advisories++;
                weather.advisory = false;
            }
        }
        expect(advisories).toBe(1); // one front inside 80 s: one advisory
        expect(weather.kind).not.toBe(WX.CLEAR);
    });

    it('overcast01 rises before the drops and the wet road follows', () => {
        reset();
        let rain = -1;
        for (let t = 0; t < 120 && rain < 0; t += 0.25) if (rainAt(t) > 0) rain = t;
        expect(overcastAt(rain - 12)).toBeGreaterThan(0.3); // the target sky 12 s before the first drop
        simClock.now = rain - 16;
        run(12);
        expect(weather.overcast01).toBeGreaterThan(0.3);
        expect(weather.rain01).toBe(0);
        // into the downpour: overcast saturates and wet roads follow
        simClock.now = rain + 8;
        run(6);
        expect(weather.overcast01).toBeGreaterThan(0.8);
        expect(weather.rain01).toBeGreaterThan(0.3);
        expect(weather.wet01).toBeGreaterThan(0.05);
    });
});
