import { describe, expect, it } from 'vitest';
import { boot, fnv1a } from './harness.js';

describe('seeded city', () => {
    it('builds the same city for the same seed (hash snapshot)', async () => {
        const hashOf = async () => {
            const { state, city } = await boot(1997, { populate: false });
            const meta = state.bldgMeta.map((row) =>
                row
                    .map((m) => (m ? [m.kind, m.roof, m.h, m.neon, m.style, m.fp?.x0, m.fp?.y1].join(',') : '-'))
                    .join('|')
            );
            const payload = JSON.stringify([
                state.mapGrid.map((r) => Array.from(r)),
                meta,
                city.LANDMARKS,
                state.payphones,
                state.bays.length
            ]);
            return fnv1a(payload);
        };
        const a = await hashOf();
        expect(await hashOf()).toBe(a);
        expect(a).toMatchSnapshot();
    });

    it('has a connected road network with no dead ends', async () => {
        const { city } = await boot(1997, { populate: false });
        const v = city.validateRoadNetwork();
        expect(v.deadEnds).toEqual([]);
        expect(v.ok).toBe(true);
    });
});

describe('surfaceAt elevation profiles', () => {
    it('flat ground, open water and the drawbridge', async () => {
        const { city, river, config } = await boot(1997, { populate: false });
        const { TILE, DECK_Z, RAMP_Z } = config;
        const at = (wx, wy) => ({ ...river.surfaceAt(wx, wy) }); // surfaceAt reuses one object
        const sp = city.LANDMARKS.playerSpawn;

        expect(at(sp.x, sp.y)).toMatchObject({ z: 0, water: false, deck: false, ramp: false, gap: false });
        expect(at(TILE * 0.5, TILE * 0.5)).toMatchObject({ water: true, gap: false }); // perimeter sea

        // Intact bridge (row 30): smoothstep up from the bank to the flat DECK_Z, level across the middle
        const row = (river.RIVER.bridges[1] + 0.5) * TILE;
        const edge = at(river.RIVER.x0 * TILE + 0.5, row);
        const quarter = at(river.RIVER.x0 * TILE + 36, row); // k = 0.5 -> smoothstep midpoint
        const mid = at(28.5 * TILE, row);
        expect(edge.deck).toBe(true);
        expect(edge.z).toBeLessThan(0.1);
        expect(quarter.z).toBeCloseTo(DECK_Z * 0.5, 5);
        expect(mid).toMatchObject({ deck: true, z: DECK_Z });

        // Broken drawbridge (row 42): ramp lips at RAMP_Z, open water gap between them
        const br = (river.RIVER.broken + 0.5) * TILE;
        const lipW = at((river.RIVER.x0 + 0.5) * TILE - 1, br); // just inside the west lip (lx = LIP - 1)
        expect(lipW.ramp).toBe(true);
        expect(lipW.z).toBeGreaterThan(RAMP_Z * 0.95);
        expect(lipW.z).toBeLessThanOrEqual(RAMP_Z);
        expect(at(28.5 * TILE, br)).toMatchObject({ water: true, gap: true });
        expect(at(river.RIVER.x0 * TILE + 0.5, br)).toMatchObject({ ramp: true });
    });
});

describe('tire helpers', () => {
    it('flatCount is the popcount of the 4-bit mask, flatSpeedMul steps 1 / 0.65 / 0.45', async () => {
        const { config } = await boot(1997, { populate: false });
        for (let m = 0; m < 16; m++) {
            const n = [0, 1, 2, 3].filter((i) => m & (1 << i)).length;
            expect(config.flatCount({ poppedTires: m })).toBe(n);
            expect(config.flatSpeedMul({ poppedTires: m })).toBe(n === 0 ? 1 : n <= 2 ? 0.65 : 0.45);
        }
        expect(config.flatCount({})).toBe(0); // cars that never popped a tire
    });
});
