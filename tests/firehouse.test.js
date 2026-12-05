import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

// PR 17: two firehouses (one per bank) with a distinct multi-mass silhouette, clean placement, and a six-station
// fleet table wired to its parked rigs.
describe('firehouses', () => {
    it('places one firehouse on each river bank, clear of every other landmark', async () => {
        const sim = await boot(1997, { populate: false });
        const { LANDMARKS: L } = sim.city;
        const { RIVER } = sim.river;
        const T = 144;
        expect(L.firehouses).toHaveLength(2);
        expect(L.firehouses.filter((f) => f.x < RIVER.x0 * T)).toHaveLength(1);
        expect(L.firehouses.filter((f) => f.x > (RIVER.x1 + 1) * T)).toHaveLength(1);
        expect(L.firehouses.some((f) => f.name.includes('HARBOR'))).toBe(true); // south coverage

        const rects = L.firehouses.map((f) => ({ name: f.name, x0: f.tx, y0: f.ty, x1: f.tx + 2, y1: f.ty + 2 }));
        const overlap = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
        const reserved = [
            { name: 'park', ...L.parkRect },
            { name: 'plaza', ...L.plazaRect },
            { name: 'yard', ...L.yardRect },
            ...[...L.hospitals, ...L.precincts].map((p) => ({
                name: p.name,
                x0: p.tx,
                y0: p.ty,
                x1: p.tx + 2,
                y1: p.ty + 2
            }))
        ];
        const tileIn = (x, y, r) => {
            const tx = Math.floor(x / T);
            const ty = Math.floor(y / T);
            return tx >= r.x0 && tx <= r.x1 && ty >= r.y0 && ty <= r.y1;
        };
        for (const r of rects) {
            for (const o of reserved) expect([r.name, o.name, overlap(r, o)]).toEqual([r.name, o.name, false]);
            for (let ty = r.y0; ty <= r.y1; ty++) expect(RIVER.bridges.includes(ty)).toBe(false);
            for (const b of sim.state.bays) expect(tileIn(b.x, b.y, r)).toBe(false);
            for (const ph of sim.state.payphones) expect(tileIn(ph.x, ph.y, r)).toBe(false);
            for (const pk of L.pickups) expect(tileIn(pk.x, pk.y, r)).toBe(false);
        }
        expect(sim.city.validateRoadNetwork().ok).toBe(true);
    });

    it('builds a wide low engine hall plus a tall drill tower (two wings), registry + anchors', async () => {
        const sim = await boot(1997, { populate: false });
        const { BK, buildings } = await import('../src/world/buildings.js');
        const anchors = await import('../src/world/anchors.js');
        for (const f of sim.city.LANDMARKS.firehouses) {
            expect(f.wings).toHaveLength(2);
            expect(f.wings.map((w) => w.tw * w.th)).toEqual([1, 2]); // tower 1x1 + hall 2x1
            const heights = f.wings.map((w) => sim.state.bldgMeta[w.ty][w.tx].h);
            expect(heights[0]).toBeCloseTo(0.48, 5); // hose-drying drill tower
            expect(heights[1]).toBeCloseTo(0.24, 5); // apparatus engine hall
            for (const w of f.wings)
                for (let j = 0; j < w.th; j++)
                    for (let i = 0; i < w.tw; i++) {
                        const tx = w.tx + i;
                        const ty = w.ty + j;
                        expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BLDG);
                        const meta = sim.state.bldgMeta[ty][tx];
                        expect(meta.kind).toBe('firehouse');
                        expect(meta.compound).toEqual({ tx: w.tx, ty: w.ty });
                        expect(meta.fp).toBeUndefined(); // solid to its tile edges: no walk node here
                    }
            expect(buildings.kind[f.row]).toBe(BK.FIREHOUSE);
            expect(anchors.anchorOfOwner(anchors.AK.FIRE_BAY, f.row)).toBeTruthy();
            expect(buildings.flags[f.row] & (32 | 64 | 16)).toBe(0); // no RESPAWN_WASTED / BUSTED / IMPOUND
        }
        expect(sim.city.LANDMARKS.compoundLots).toHaveLength(4); // hospitals/precincts unchanged
        expect(sim.city.LANDMARKS.firehouseLots).toHaveLength(2);
    });

    it('keeps the six stations in the fleet table, each linked to its parked rig', async () => {
        const sim = await boot(1997);
        const { fleet } = await import('../src/sim/fleet.js');
        expect(fleet).toHaveLength(6);
        expect(fleet.filter((s) => s.kind === 'firehouse')).toHaveLength(2);
        expect(fleet.filter((s) => s.kind === 'hospital')).toHaveLength(2);
        expect(fleet.filter((s) => s.kind === 'precinct')).toHaveLength(2);
        for (const s of fleet) {
            expect(s.car).toBeTruthy();
            expect(s.car.station).toBe(s);
            expect(s.car.aiMode).toBe('parked');
            expect(Math.hypot(s.car.x - s.homeX, s.car.y - s.homeY)).toBeLessThan(1);
        }
        // firetrucks are appended after the original four lot cars, so indices 0..3 never shift
        const types = sim.city.LANDMARKS.lotCars.map((p) => p.type);
        expect(types.slice(0, 4)).toEqual(['ambulance', 'police', 'ambulance', 'police']);
        expect(types.slice(4)).toEqual(['firetruck', 'firetruck']);
    });

    it('keeps the changed firehouse footprint off the pedestrian grid (spawn-rng safe)', async () => {
        const sim = await boot(1997);
        const { walkNodeAt } = await import('../src/world/roadgraph.js');
        const T = 144;
        // Only the tiles we convert from plaza pavement to building/bay change a ped sample's accept/reject. They must
        // never be sidewalk and never a walk node, or the ambient spawner would re-roll there and shift the golden
        // stream. The other five apron tiles stay pavement (same accept/reject as the plaza they replaced).
        for (const f of sim.city.LANDMARKS.firehouses) {
            const changed = [
                ...f.wings.flatMap((w) => {
                    const out = [];
                    for (let j = 0; j < w.th; j++) for (let i = 0; i < w.tw; i++) out.push([w.tx + i, w.ty + j]);
                    return out;
                }),
                [f.open.tx, f.open.ty]
            ];
            for (const [tx, ty] of changed) {
                const t = sim.state.mapGrid[ty][tx];
                expect(t === sim.config.T_BLDG || t === sim.config.T_BAY).toBe(true);
                expect(sim.city.isSidewalkAt((tx + 0.5) * T, (ty + 0.5) * T)).toBe(false);
                expect(walkNodeAt[ty * MAP_SIZE + tx]).toBe(-1);
            }
        }
    });
});
