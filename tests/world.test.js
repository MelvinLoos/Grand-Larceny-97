import { describe, expect, it } from 'vitest';
import { RIVER } from '../src/river.js';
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

    it('passes validateCity: road arms, two walk banks and every landmark', async () => {
        const { city } = await boot(1997, { populate: false });
        expect(city.validateCity()).toEqual({ ok: true, errors: [] });
    });

    it('places the hospitals and precincts clear of every other landmark', async () => {
        const { city, state, river } = await boot(1997, { populate: false });
        const { LANDMARKS } = city;
        const T = 144;
        const tile = (px) => Math.floor(px / T);
        const rects = [...LANDMARKS.hospitals, ...LANDMARKS.precincts].map((p) => ({
            name: p.name,
            // the compound rect plus its L-shaped apron (the rest of the 3x3 block)
            x0: p.tx,
            y0: p.ty,
            x1: p.tx + 2,
            y1: p.ty + 2
        }));
        const overlap = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
        const reserved = [
            { name: 'park', ...LANDMARKS.parkRect },
            { name: 'plaza', ...LANDMARKS.plazaRect },
            { name: 'yard', ...LANDMARKS.yardRect }
        ];
        for (const r of rects)
            for (const other of reserved) expect([r.name, overlap(r, other)]).toEqual([r.name, false]);
        for (let i = 0; i < rects.length; i++)
            for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i], rects[j])).toBe(false);
        // no bridge row, no bay, no payphone, no pickup inside a compound block
        for (const r of rects) {
            for (let ty = r.y0; ty <= r.y1; ty++)
                for (let tx = r.x0; tx <= r.x1; tx++) expect(river.RIVER.bridges.includes(ty)).toBe(false);
            for (const b of state.bays)
                expect(b.tx >= r.x0 && b.tx <= r.x1 && b.ty >= r.y0 && b.ty <= r.y1).toBe(false);
            for (const ph of state.payphones)
                expect(tile(ph.x) >= r.x0 && tile(ph.x) <= r.x1 && tile(ph.y) >= r.y0 && tile(ph.y) <= r.y1).toBe(
                    false
                );
            // the compounds' own ER health pickups live on their apron on purpose; the legacy ones never do
            for (const pk of LANDMARKS.pickups.filter((p) => p.seed === undefined))
                expect(tile(pk.x) >= r.x0 && tile(pk.x) <= r.x1 && tile(pk.y) >= r.y0 && tile(pk.y) <= r.y1).toBe(
                    false
                );
        }
        // each compound sits on its own block, in the district its name promises
        expect(rects.map((r) => [Math.floor((r.x0 - 3) / 4), Math.floor((r.y0 - 3) / 4)])).toEqual([
            [0, 2],
            [12, 2],
            [2, 12],
            [12, 18]
        ]);
    });

    it('keeps trees off every compound lot and forecourt', async () => {
        const { city, state } = await boot(1997);
        const T = 144;
        expect(city.LANDMARKS.compoundLots).toHaveLength(4);
        for (const r of city.LANDMARKS.compoundLots) {
            expect([r.x1 - r.x0, r.y1 - r.y0]).toEqual([2, 2]); // the whole 3x3 block, in tile coords
            for (const f of state.foliage)
                expect(f.x < r.x0 * T || f.x >= (r.x1 + 1) * T || f.y < r.y0 * T || f.y >= (r.y1 + 1) * T).toBe(true);
        }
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
        const mid = at(RIVER.center, row);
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
        expect(at(RIVER.center, br)).toMatchObject({ water: true, gap: true });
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
