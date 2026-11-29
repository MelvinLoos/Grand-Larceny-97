import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

describe('streetlights', () => {
    it('sit on the kerb of a pavement tile that touches a road, one per tile', async () => {
        const sim = await boot(1997, { populate: false });
        const { getLamps } = await import('../src/world/lamps.js');
        const l = getLamps();
        expect(l.count).toBeGreaterThan(100);
        const { TILE, MAP_SIZE, T_PAVEMENT } = sim.config;
        for (let i = 0; i < l.count; i += 7) {
            const tx = Math.floor(l.x[i] / TILE);
            const ty = Math.floor(l.y[i] / TILE);
            expect(sim.state.mapGrid[ty][tx]).toBe(T_PAVEMENT);
            expect(l.byTile.get(ty * MAP_SIZE + tx)).toBe(i);
        }
    });

    it('a bullet through a lamp breaks it and flies on; a miss does not', async () => {
        await boot(1997, { populate: false });
        const { getLamps, shootLamp } = await import('../src/world/lamps.js');
        const l = getLamps();
        expect(shootLamp(l.x[3] + 60, l.y[3])).toBe(false);
        expect(l.broken[3]).toBe(0);
        expect(shootLamp(l.x[3] + 5, l.y[3] - 4)).toBe(true);
        expect(l.broken[3]).toBe(1);
        expect(shootLamp(l.x[3], l.y[3])).toBe(false); // already out
    });

    it('an explosion breaks the lamps inside its radius only', async () => {
        await boot(1997, { populate: false });
        const { getLamps, blastLamps } = await import('../src/world/lamps.js');
        const l = getLamps();
        const n = blastLamps(l.x[10], l.y[10], 200);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(l.broken[10]).toBe(1);
        for (let i = 0; i < l.count; i++) {
            const inside = Math.hypot(l.x[i] - l.x[10], l.y[i] - l.y[10]) < 200;
            expect(l.broken[i] === 1).toBe(inside);
        }
    });

    it('exposes a dense tile lookup for the zero-allocation illumination sweep', async () => {
        await boot(1997, { populate: false });
        const { getLamps } = await import('../src/world/lamps.js');
        const l = getLamps();
        let n = 0;
        for (let key = 0; key < l.byTileArr.length; key++) {
            const v = l.byTileArr[key];
            if (v < 0) continue;
            n++;
            expect(l.byTile.get(key)).toBe(v);
        }
        expect(n).toBe(l.count);
        expect(l.byTileArr[0]).toBe(-1); // a corner tile has no kerb lamp
    });

    it('a rebuilt city starts with whole lamps', async () => {
        const sim = await boot(1997, { populate: false });
        const { getLamps, blastLamps } = await import('../src/world/lamps.js');
        blastLamps(getLamps().x[0], getLamps().y[0], 300);
        sim.city.buildCity();
        expect(getLamps().broken.every((b) => b === 0)).toBe(true);
    });
});
