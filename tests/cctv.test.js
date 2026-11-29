import { describe, expect, it } from 'vitest';
import { cctvView, inCctv } from '../src/render/views.js';

describe('cctv view', () => {
    it('sees nothing while off, and a zoom-scaled box around its target while on', () => {
        cctvView.on = false;
        expect(inCctv(0, 0, 1000)).toBe(false);
        Object.assign(cctvView, { on: true, x: 1000, y: 2000, zoom: 0.8, w: 192, h: 144 });
        // half extents: 192 / 2 / 0.8 = 120 and 144 / 2 / 0.8 = 90 world px
        expect(inCctv(1000, 2000)).toBe(true);
        expect(inCctv(1119, 2000)).toBe(true);
        expect(inCctv(1121, 2000)).toBe(false);
        expect(inCctv(1000, 2089)).toBe(true);
        expect(inCctv(1000, 2091)).toBe(false);
        expect(inCctv(1121, 2000, 10)).toBe(true); // margin widens it
        cctvView.on = false;
    });
});
