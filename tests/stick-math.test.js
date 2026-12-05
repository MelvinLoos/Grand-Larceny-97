import { describe, expect, it } from 'vitest';
import { STICK_RADIUS, stickVector } from '../src/input/stick-math.js';

describe('stickVector', () => {
    it('starts neutral where the finger lands', () => {
        const v = stickVector(100, 100, 100, 100);
        expect(v.mag).toBe(0);
        expect(v.dead).toBe(true);
    });
    it('keeps the direction but zero magnitude inside the 18% deadzone', () => {
        const v = stickVector(0, 0, STICK_RADIUS * 0.1, 0);
        expect(v.dead).toBe(true);
        expect(v.mag).toBe(0);
        expect(v.nx).toBe(1);
    });
    it('scales magnitude from the deadzone edge to the radius', () => {
        const dz = STICK_RADIUS * 0.18;
        expect(stickVector(0, 0, dz, 0).mag).toBe(0);
        expect(stickVector(0, 0, STICK_RADIUS, 0).mag).toBe(1);
        expect(stickVector(0, 0, (dz + STICK_RADIUS) / 2, 0).mag).toBeCloseTo(0.5, 10);
    });
    it('clamps the knob to the radius', () => {
        const v = stickVector(0, 0, 70, 0);
        expect(v.knobX).toBe(STICK_RADIUS);
        expect(v.mag).toBe(1);
    });
    it('drags the origin along past 1.4 radii so the stick re-centres under the thumb', () => {
        const follow = STICK_RADIUS * 1.4;
        const v = stickVector(0, 0, 200, 0);
        expect(v.ox).toBeCloseTo(200 - follow, 10);
        expect(v.oy).toBe(0);
        expect(v.mag).toBe(1);
        const still = stickVector(0, 0, follow - 1, 0);
        expect(still.ox).toBe(0);
    });
});
