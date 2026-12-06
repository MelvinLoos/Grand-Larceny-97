import { describe, expect, it } from 'vitest';
import { WORLD_SIZE } from '../src/config.js';
import {
    clampMapView,
    computeInitialMapView,
    mapCanvasPixels,
    mapDefaultZoom,
    mapZoomLimits,
    panMapView,
    pinchMapView,
    stepMapInput,
    zoomMapAt
} from '../src/minimap.js';

// PR 20B: the city map is a fullscreen viewport canvas (100vw x 100dvh) with a pan/pinch camera in WORLD coordinates.
// These are the pure math cores of openCityMap / wheel / drag / pinch; the DOM layout itself is verified headlessly.
const VIEWPORTS = [
    ['desktop 1440x900', 1440, 900],
    ['iphone landscape 844x390', 844, 390],
    ['iphone portrait 390x844', 390, 844],
    ['compact landscape 667x375', 667, 375],
    ['desktop 1920x1080', 1920, 1080],
    ['small portrait 360x640', 360, 640]
];

function worldAt(v, sx, sy) {
    return { x: (sx - v.vw / 2) / v.zoom + v.cx, y: (sy - v.vh / 2) / v.zoom + v.cy };
}

describe('fullscreen map camera math', () => {
    it('zooms to a whole-city overview, capped at 5x street level', () => {
        for (const [name, vw, vh] of VIEWPORTS) {
            const { fit, fill, min, max } = mapZoomLimits(vw, vh);
            expect(fit).toBeCloseTo(Math.min(vw, vh) / WORLD_SIZE, 12);
            expect(fill).toBeCloseTo(Math.max(vw, vh) / WORLD_SIZE, 12);
            expect(min).toBeCloseTo(fit * 0.92, 12);
            expect(max).toBeCloseTo(fit * 5, 12);
            expect(max / min).toBeCloseTo(5 / 0.92, 9);
            expect(name).toBeTruthy();
        }
    });

    it('sizes the backing store to the viewport at the device pixel ratio (capped at 2)', () => {
        expect(mapCanvasPixels(844, 390, 2)).toEqual({ w: 1688, h: 780, dpr: 2 });
        expect(mapCanvasPixels(844, 390, 3)).toEqual({ w: 1688, h: 780, dpr: 2 });
        expect(mapCanvasPixels(390, 844, 1)).toEqual({ w: 390, h: 844, dpr: 1 });
        expect(mapCanvasPixels(375, 667, 1.5)).toEqual({ w: 563, h: 1001, dpr: 1.5 });
    });

    it('landscape opens filling the full width; portrait uses a comfortable overview', () => {
        for (const [, vw, vh] of VIEWPORTS) {
            const z = mapDefaultZoom(vw, vh);
            const { min, max } = mapZoomLimits(vw, vh);
            expect(z).toBeGreaterThanOrEqual(min);
            expect(z).toBeLessThanOrEqual(max);
            if (vw > vh)
                expect(z).toBeCloseTo(vw / WORLD_SIZE, 12); // no side gutters in landscape
            else expect(z).toBeCloseTo((vw / WORLD_SIZE) * 1.15, 12); // portrait: fit on the short axis * 1.15
        }
        // 844x390: the city is exactly 844 world-scaled px wide, instead of 624 with 110px gutters.
        expect(WORLD_SIZE * mapDefaultZoom(844, 390)).toBeCloseTo(844, 9);
    });

    it('initial framing centres on the player, clamped to the island + water margin', () => {
        const desktop = computeInitialMapView(1440, 900, WORLD_SIZE / 2, WORLD_SIZE / 2);
        expect(desktop.zoom).toBeCloseTo(1440 / WORLD_SIZE, 12);
        expect(desktop.cx).toBeCloseTo(WORLD_SIZE / 2, 6);
        expect(desktop.cy).toBeCloseTo(WORLD_SIZE / 2, 6);

        const landscape = computeInitialMapView(844, 390, 300, 300);
        expect(landscape.zoom).toBeCloseTo(844 / WORLD_SIZE, 12);
        expect(landscape.cx).toBeCloseTo(WORLD_SIZE / 2 - WORLD_SIZE * 0.05, 6); // world exactly fills the width: clamped flush to the margin
        expect(landscape.cy).toBeLessThan(WORLD_SIZE / 2); // clamped toward the top of the island

        for (const [, vw, vh] of VIEWPORTS) {
            const v = computeInitialMapView(vw, vh, 300, 300);
            const { min, max } = mapZoomLimits(vw, vh);
            expect(v.zoom).toBeGreaterThanOrEqual(min);
            expect(v.zoom).toBeLessThanOrEqual(max);
            const halfW = vw / (2 * v.zoom);
            const halfH = vh / (2 * v.zoom);
            const margin = WORLD_SIZE * 0.05;
            if (2 * halfW >= WORLD_SIZE + 2 * margin) expect(v.cx).toBeCloseTo(WORLD_SIZE / 2, 6);
            else {
                expect(v.cx - halfW).toBeGreaterThanOrEqual(-margin - 1e-6);
                expect(v.cx + halfW).toBeLessThanOrEqual(WORLD_SIZE + margin + 1e-6);
            }
            if (2 * halfH >= WORLD_SIZE + 2 * margin) expect(v.cy).toBeCloseTo(WORLD_SIZE / 2, 6);
            else {
                expect(v.cy - halfH).toBeGreaterThanOrEqual(-margin - 1e-6);
                expect(v.cy + halfH).toBeLessThanOrEqual(WORLD_SIZE + margin + 1e-6);
            }
        }
    });

    it('wheel zoom is anchored under the cursor', () => {
        let v = { zoom: 0.2, cx: 4000, cy: 4200, vw: 844, vh: 390 };
        for (const [sx, sy, factor] of [
            [700, 300, 1.7],
            [120, 40, 0.55],
            [422, 195, 2.2],
            [800, 360, 0.8]
        ]) {
            const before = worldAt(v, sx, sy);
            v = zoomMapAt(v, sx, sy, factor);
            const after = worldAt(v, sx, sy);
            expect(after.x).toBeCloseTo(before.x, 6);
            expect(after.y).toBeCloseTo(before.y, 6);
        }
        // clamped zoom stays anchored too
        const before = worldAt(v, 500, 200);
        v = zoomMapAt(v, 500, 200, 1e6);
        expect(v.zoom).toBeCloseTo(mapZoomLimits(844, 390).max, 12);
        const after = worldAt(v, 500, 200);
        expect(after.x).toBeCloseTo(before.x, 6);
        expect(after.y).toBeCloseTo(before.y, 6);
    });

    it('drag pan is 1:1 and cannot drag the island off screen', () => {
        let v = { zoom: 0.5, cx: 4000, cy: 4000, vw: 844, vh: 390 };
        const moved = panMapView(v, 100, -50);
        expect(moved.cx).toBeCloseTo(4000 - 200, 6); // 100 screen px / 0.5 zoom
        expect(moved.cy).toBeCloseTo(4000 + 100, 6);

        v = panMapView(v, -10000, 10000);
        const margin = WORLD_SIZE * 0.05;
        expect(v.cx + v.vw / (2 * v.zoom)).toBeLessThanOrEqual(WORLD_SIZE + margin + 1e-6);
        expect(v.cy - v.vh / (2 * v.zoom)).toBeGreaterThanOrEqual(-margin - 1e-6);
    });

    it('two-finger pinch scales around the midpoint; 2 -> 1 re-anchors with no jump', () => {
        let v = { zoom: 0.06, cx: WORLD_SIZE / 2, cy: WORLD_SIZE / 2, vw: 844, vh: 390 };
        const before = worldAt(v, 200, 200); // midpoint world point
        v = pinchMapView(v, { x: 100, y: 200 }, { x: 300, y: 200 }, { x: 50, y: 180 }, { x: 450, y: 220 });
        expect(v.zoom).toBeCloseTo(0.06 * (Math.hypot(400, 40) / 200), 6); // finger distance ratio
        const after = worldAt(v, 250, 200); // midpoint moved to (250, 200)
        expect(after.x).toBeCloseTo(before.x, 3);
        expect(after.y).toBeCloseTo(before.y, 2);

        // 2 -> 1: releasing one finger only drops the pinch baseline; the next single-finger move is a pure delta.
        const single = { ...v };
        expect(panMapView(single, 0, 0).cx).toBeCloseTo(single.cx, 9);
        expect(panMapView(single, 0, 0).cy).toBeCloseTo(single.cy, 9);
    });

    it('clampMapView centres an axis that is wider than the island', () => {
        const wide = clampMapView({ zoom: mapZoomLimits(844, 390).min, cx: 0, cy: 0, vw: 844, vh: 390 });
        expect(wide.cx).toBeCloseTo(WORLD_SIZE / 2, 6); // long axis: centred, not dragged to an edge
        const margin = WORLD_SIZE * 0.05;
        expect(wide.cy - 390 / (2 * wide.zoom)).toBeGreaterThanOrEqual(-margin - 1e-6);
        expect(wide.cy + 390 / (2 * wide.zoom)).toBeLessThanOrEqual(WORLD_SIZE + margin + 1e-6);
    });
});

describe('stepMapInput (keyboard / pad camera)', () => {
    const start = computeInitialMapView(1440, 900, WORLD_SIZE / 2, WORLD_SIZE / 2);
    const zoomed = zoomMapAt(start, 720, 450, 2.5);

    it('does nothing with neutral input', () => {
        expect(stepMapInput(zoomed, { px: 0, py: 0, zoom: 0 }, 0.016)).toBe(zoomed);
    });

    it('pans in the pressed direction and stays clamped', () => {
        const right = stepMapInput(zoomed, { px: 1, py: 0, zoom: 0 }, 0.1);
        expect(right.cx).toBeGreaterThan(zoomed.cx);
        expect(right.cy).toBe(zoomed.cy);
        const up = stepMapInput(zoomed, { px: 0, py: -1, zoom: 0 }, 0.1);
        expect(up.cy).toBeLessThan(zoomed.cy);
        let v = zoomed;
        for (let i = 0; i < 600; i++) v = stepMapInput(v, { px: 1, py: 1, zoom: 0 }, 0.05);
        expect(v).toEqual(clampMapView(v));
    });

    it('pans slower in world units when zoomed in (constant screen speed)', () => {
        const a = stepMapInput(start, { px: 1, py: 0, zoom: 0 }, 0.1);
        const b = stepMapInput(zoomed, { px: 1, py: 0, zoom: 0 }, 0.1);
        expect(b.cx - zoomed.cx).toBeLessThan(a.cx - start.cx);
    });

    it('zooms in and out within the limits', () => {
        expect(stepMapInput(zoomed, { px: 0, py: 0, zoom: 1 }, 0.1).zoom).toBeGreaterThan(zoomed.zoom);
        expect(stepMapInput(zoomed, { px: 0, py: 0, zoom: -1 }, 0.1).zoom).toBeLessThan(zoomed.zoom);
        const { min, max } = mapZoomLimits(1440, 900);
        let v = zoomed;
        for (let i = 0; i < 400; i++) v = stepMapInput(v, { px: 0, py: 0, zoom: 1 }, 0.05);
        expect(v.zoom).toBeCloseTo(max);
        for (let i = 0; i < 800; i++) v = stepMapInput(v, { px: 0, py: 0, zoom: -1 }, 0.05);
        expect(v.zoom).toBeCloseTo(min);
    });
});
