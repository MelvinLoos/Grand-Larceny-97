import { describe, expect, it } from 'vitest';
import { fitCityMapSize } from '../src/minimap.js';

// The fold-out city map (M) must fit its window with ZERO scrollbars on every standard viewport. `fitCityMapSize`
// is the pure sizing core of `fitCityMap()`; chrome heights mirror the measured legend/button (portrait/desktop
// stacks the legend below the canvas, compact landscape uses a fixed 230px side column).
const CHROME_W = 230 + 14 + 16; // legend column + column gap + canvas border+shadow ring
const CHROME_H = 70 + 44 + 2 * 10 + 16; // legend (~2 rows) + button + 2x .map-wrap gap + ring
const BORDER = 8; // #citymap 4px border on each side (the element's own layout size)

const VIEWPORTS = [
    ['desktop 1920x1080', 1920, 1080, false],
    ['laptop 1366x768', 1366, 768, false],
    ['portrait 390x844', 390, 844, false],
    ['portrait 360x640', 360, 640, false],
    ['landscape 844x390', 844, 390, true],
    ['landscape 667x375', 667, 375, true]
];

describe('fold-out map fits with zero scroll', () => {
    for (const [name, w, h, compact] of VIEWPORTS) {
        it(name, () => {
            const availW = w - 16; // #map-overlay 8px padding top/bottom/left/right
            const availH = h - 16;
            const size = fitCityMapSize(availW, availH, compact, CHROME_H, CHROME_W);
            expect(size).toBeGreaterThanOrEqual(120);
            const usedW = compact ? size + CHROME_W : size + BORDER; // includes the canvas border
            const usedH = size + (compact ? BORDER : CHROME_H);
            expect(usedW).toBeLessThanOrEqual(availW); // no horizontal scroll
            expect(usedH).toBeLessThanOrEqual(availH); // no vertical scroll
        });
    }

    it('adapts when the legend wraps taller than the default estimate', () => {
        const availH = 640 - 16;
        const tallKey = 160 + 44 + 2 * 10 + 16; // legend wrapped to 4+ rows
        const size = fitCityMapSize(374, availH, false, tallKey, CHROME_W);
        expect(size + BORDER + tallKey).toBeLessThanOrEqual(availH);
        expect(size).toBeGreaterThanOrEqual(120);
    });
});
