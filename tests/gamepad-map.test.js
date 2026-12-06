import { describe, expect, it } from 'vitest';
import { DEADZONE, mapGamepad, radial } from '../src/input/gamepad-map.js';
import { createPadState, mergePads, smoothSteer } from '../src/input/pad-state.js';

// A standard-mapping gamepad with `pressed` button indices held and optional axes / analog trigger values
function pad({ axes = [0, 0, 0, 0], pressed = [], values = {}, mapping = 'standard' } = {}) {
    const buttons = Array.from({ length: 17 }, (_, i) => ({
        pressed: pressed.includes(i),
        value: values[i] ?? (pressed.includes(i) ? 1 : 0)
    }));
    return { mapping, axes, buttons };
}

describe('radial deadzone', () => {
    it('zeroes everything inside 0.15 and rescales the rest', () => {
        expect(radial(0.1, 0.1).mag).toBe(0); // |v| = 0.141
        expect(radial(0.15, 0).mag).toBe(0);
        expect(radial(0.575, 0).mag).toBeCloseTo(0.5, 5);
        expect(radial(1, 0).mag).toBe(1);
        expect(radial(1, 1).mag).toBe(1); // clamped, the square corner is not 1.41
    });
    it('keeps the direction unit-length', () => {
        const r = radial(0.6, 0.8);
        expect(Math.hypot(r.x, r.y)).toBeCloseTo(1, 10);
        expect(DEADZONE).toBe(0.15);
    });
});

describe('mapGamepad (standard layout)', () => {
    it('steers from LX and ignores stick drift', () => {
        expect(mapGamepad(pad({ axes: [0.1, 0.05, 0, 0] }), { inCar: true }).steer).toBe(0);
        const s = mapGamepad(pad({ axes: [-1, 0, 0, 0] }), { inCar: true });
        expect(s.steer).toBe(-1);
        expect(s.mmag).toBe(1);
    });
    it('steers digitally from the D-pad', () => {
        expect(mapGamepad(pad({ pressed: [15] }), { inCar: true }).steer).toBe(1);
        expect(mapGamepad(pad({ pressed: [14] }), { inCar: true }).steer).toBe(-1);
    });
    it('reads RT / LT as analog pedals and A / X as full pedals', () => {
        const half = mapGamepad(pad({ values: { 7: 0.5, 6: 0.25 } }), { inCar: true });
        expect(half.gas).toBe(0.5);
        expect(half.brake).toBe(0.25);
        const faces = mapGamepad(pad({ pressed: [0, 2] }), { inCar: true });
        expect(faces.gas).toBe(1);
        expect(faces.brake).toBe(1);
    });
    it('puts the handbrake on B and fire on RB in a car', () => {
        const s = mapGamepad(pad({ pressed: [1, 5] }), { inCar: true });
        expect(s.handbrake).toBe(true);
        expect(s.fire).toBe(true);
        expect(mapGamepad(pad({ pressed: [0] }), { inCar: true }).fire).toBe(false); // A is gas in a car
    });
    it('fires on foot with A, RB or RT', () => {
        for (const p of [{ pressed: [0] }, { pressed: [5] }, { values: { 7: 0.9 } }])
            expect(mapGamepad(pad(p), { inCar: false }).fire).toBe(true);
    });
    it('maps the action buttons', () => {
        const k = (i) => mapGamepad(pad({ pressed: [i] })).buttons;
        expect(k(3).enter).toBe(true);
        expect(k(4).next).toBe(true);
        expect(k(13).next).toBe(true);
        expect(k(12).prev).toBe(true);
        expect(k(8).map).toBe(true);
        expect(k(9).pause).toBe(true);
        expect(k(10).horn).toBe(true);
        expect(k(11).radio).toBe(true);
    });
    it('aims with the right stick', () => {
        const s = mapGamepad(pad({ axes: [0, 0, 0, -1] }));
        expect(s.rmag).toBe(1);
        expect(s.ry).toBe(-1);
    });
    it('turns the left stick into menu directions past 0.6', () => {
        expect(mapGamepad(pad({ axes: [0, -0.7, 0, 0] })).buttons.up).toBe(true);
        expect(mapGamepad(pad({ axes: [0, -0.5, 0, 0] })).buttons.up).toBe(false);
    });
    it('reports idle pads as inactive', () => {
        const s = mapGamepad(pad());
        expect(s.connected).toBe(true);
        expect(s.activity).toBe(false);
    });
});

describe('mapGamepad fallbacks', () => {
    it('non-standard layouts use axes 0/1 and buttons 0..3 only', () => {
        const odd = pad({ mapping: '', axes: [1, 0, 0, 1], pressed: [0, 3, 5, 9, 12] });
        const s = mapGamepad(odd, { inCar: true });
        expect(s.steer).toBe(1);
        expect(s.gas).toBe(1);
        expect(s.buttons.enter).toBe(true);
        expect(s.fire).toBe(false); // RB / Start / D-pad are not trusted
        expect(s.buttons.pause).toBe(false);
        expect(s.buttons.prev).toBe(false);
        expect(s.rmag).toBe(0);
    });
    it('tolerates a missing pad and missing arrays', () => {
        expect(mapGamepad(null).connected).toBe(false);
        expect(() => mapGamepad({ mapping: 'standard' })).not.toThrow();
    });
});

describe('pad state helpers', () => {
    it('merges: strongest axis wins, pedals max, buttons OR', () => {
        const a = mapGamepad(pad({ axes: [0.5, 0, 0, 0], values: { 7: 0.3 } }), { inCar: true });
        const b = mapGamepad(pad({ axes: [-0.9, 0, 0, 0], pressed: [3] }), { inCar: true });
        const m = mergePads([a, b, createPadState()]);
        expect(m.steer).toBeLessThan(-0.5);
        expect(m.gas).toBe(0.3);
        expect(m.buttons.enter).toBe(true);
        expect(mergePads([createPadState()]).connected).toBe(false);
    });
    it('smooths steering toward the target and passes through when tau is 0', () => {
        expect(smoothSteer(0, 1, 1 / 60, 0)).toBe(1);
        const a = smoothSteer(0, 1, 1 / 60, 0.07);
        expect(a).toBeGreaterThan(0);
        expect(a).toBeLessThan(0.3);
        let v = 0;
        for (let i = 0; i < 60; i++) v = smoothSteer(v, 1, 1 / 60, 0.07);
        expect(v).toBeGreaterThan(0.99);
    });
});

describe('city-map zoom axis', () => {
    const pad = (over) => ({
        mapping: 'standard',
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
        ...over
    });
    it('is the trigger difference, and ignores A / X', () => {
        const b = pad().buttons;
        b[7] = { pressed: true, value: 1 };
        expect(mapGamepad(pad({ buttons: b })).zoom).toBe(1);
        const c = pad().buttons;
        c[6] = { pressed: true, value: 0.5 };
        expect(mapGamepad(pad({ buttons: c })).zoom).toBe(-0.5);
        const d = pad().buttons;
        d[0] = { pressed: true, value: 1 };
        d[2] = { pressed: true, value: 1 };
        expect(mapGamepad(pad({ buttons: d })).zoom).toBe(0);
    });
});
