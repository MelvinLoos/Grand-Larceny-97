import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

const T = 144;

async function open() {
    const sim = await boot(1997, { populate: true });
    const interiors = await import('../src/interiors.js');
    const river = await import('../src/river.js');
    const roadgraph = await import('../src/world/roadgraph.js');
    return { sim, interiors, river, roadgraph };
}

describe('cutaway interiors — geometry & collision', () => {
    it('stamps eight enterable shops on real T_BLDG tiles, each carrying BF.ENTERABLE', async () => {
        const { sim, interiors } = await open();
        const { INTERIORS } = interiors;
        const { BF } = await import('../src/world/buildings.js');
        expect(INTERIORS).toHaveLength(8);
        let gun = 0;
        let store = 0;
        for (const s of INTERIORS) {
            if (s.kind === 'gun_shop') gun++;
            else store++;
            for (const { tx, ty } of s.tiles) {
                expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BLDG);
                const meta = sim.state.bldgMeta[ty][tx];
                expect(meta.interior).toBe(s);
                expect(meta.compound).toBeTruthy();
                expect(meta.flags & BF.ENTERABLE).toBe(BF.ENTERABLE);
                expect(meta.flags & BF.HAS_ALARM).toBe(BF.HAS_ALARM);
            }
        }
        expect(gun).toBe(2);
        expect(store).toBe(6);
    });

    it('places every shop clear of compounds, payphones, pickups and bays', async () => {
        const { sim, interiors } = await open();
        const { LANDMARKS } = sim.city;
        const tile = (v) => Math.floor(v / T);
        const shopTiles = new Set();
        for (const s of interiors.INTERIORS) for (const { tx, ty } of s.tiles) shopTiles.add(ty * MAP_SIZE + tx);
        for (const c of [...LANDMARKS.hospitals, ...LANDMARKS.precincts, ...LANDMARKS.firehouses])
            for (let ty = c.ty; ty <= c.ty + 2; ty++)
                for (let tx = c.tx; tx <= c.tx + 2; tx++) expect(shopTiles.has(ty * MAP_SIZE + tx)).toBe(false);
        for (const ph of sim.state.payphones) expect(shopTiles.has(tile(ph.y) * MAP_SIZE + tile(ph.x))).toBe(false);
        for (const pk of LANDMARKS.pickups) expect(shopTiles.has(tile(pk.y) * MAP_SIZE + tile(pk.x))).toBe(false);
        for (const b of sim.state.bays) expect(shopTiles.has(b.ty * MAP_SIZE + b.tx)).toBe(false);
    });

    it('keeps shop tiles on the walk graph but off the spawnable sidewalk', async () => {
        const { sim, interiors, roadgraph } = await open();
        for (const s of interiors.INTERIORS) {
            for (const { tx, ty } of s.tiles) {
                expect(roadgraph.walkNodeAt[ty * MAP_SIZE + tx]).toBeGreaterThanOrEqual(0);
                expect(sim.state.bldgMeta[ty][tx].fp).toBeTruthy();
            }
            const inside = interiors.shopToWorld(s, s.L / 2, s.D / 2);
            expect(sim.city.isSidewalkAt(inside.x, inside.y)).toBe(false);
            const strip = interiors.shopToWorld(s, s.L / 2, -10);
            expect(sim.city.isSidewalkAt(strip.x, strip.y)).toBe(true);
        }
    });

    it('shell is solid, interior + doorway are open, the window is a glass pane', async () => {
        const { sim, interiors, river } = await open();
        for (const s of interiors.INTERIORS) {
            const shell = interiors.shopToWorld(s, s.L / 2, s.D - 6);
            expect(sim.city.isWallPoint(shell.x, shell.y)).toBe(true);
            const floor = interiors.shopToWorld(s, s.L / 2, s.D / 2);
            expect(sim.city.isWallPoint(floor.x, floor.y)).toBe(false);
            const door = interiors.shopToWorld(s, (s.door.a0 + s.door.a1) / 2, 4);
            expect(sim.city.isWallPoint(door.x, door.y)).toBe(false);
            expect(s.door.a1 - s.door.a0).toBeCloseTo(interiors.DOOR_W, 5);
            const win = s.windows[0];
            expect(win.a1 - win.a0).toBeCloseTo(interiors.WIN_W, 5);
            const wp = interiors.shopToWorld(s, (win.a0 + win.a1) / 2, 6);
            expect(river.lowBarrierAt(wp.x, wp.y, 0, false)?.kind).toBe('glass');
        }
    });

    it('a walker (r=11) fits the doorway while a car (radius 15/22) is always blocked', async () => {
        const { sim, interiors } = await open();
        for (const s of interiors.INTERIORS) {
            const door = interiors.shopToWorld(s, (s.door.a0 + s.door.a1) / 2, 4);
            expect(sim.city.walkBlockedAt(door.x, door.y, 11)).toBe(false);
            expect(sim.city.blockerAt(door.x, door.y, 15, 0)).toBeTruthy();
            expect(sim.city.blockerAt(door.x, door.y, 22, 0)).toBeTruthy();
        }
    });

    it('glass blocks a walker, is transparent to line of sight, and shattering opens an escape route', async () => {
        const { sim, interiors, river } = await open();
        const s = interiors.INTERIORS.find((x) => x.kind === 'gun_shop');
        const win = s.windows[0];
        const midA = (win.a0 + win.a1) / 2;
        const outside = interiors.shopToWorld(s, midA, -3);
        expect(sim.city.walkBlockedAt(outside.x, outside.y, 11)).toBe(true);
        const inside = interiors.shopToWorld(s, midA, interiors.SHELL + 6);
        expect(sim.city.hasLineOfSight(outside.x, outside.y, inside.x, inside.y)).toBe(true);
        s.glass[0].broken = true;
        expect(river.lowBarrierAt(outside.x + 8, outside.y, 0, false)).toBeNull();
        expect(sim.city.walkBlockedAt(outside.x, outside.y, 11)).toBe(false);
        s.glass[0].broken = false;
    });

    it('a robbed shop seals its door and windows as solid steel until it reopens', async () => {
        const { sim, interiors } = await open();
        const s = interiors.INTERIORS.find((x) => x.kind === 'store');
        const door = interiors.shopToWorld(s, (s.door.a0 + s.door.a1) / 2, 4);
        expect(sim.city.isWallPoint(door.x, door.y)).toBe(false);
        s.state = 'robbed';
        expect(sim.city.isWallPoint(door.x, door.y)).toBe(true);
        s.state = 'open';
        expect(sim.city.isWallPoint(door.x, door.y)).toBe(false);
    });

    it('all shops are spacious (2x2 premium / 2x1 liquor) and none faces north', async () => {
        const { interiors } = await open();
        expect(interiors.DOOR_W).toBe(44);
        for (const s of interiors.INTERIORS) {
            expect(s.face).not.toBe(3); // no north-facing blind entrances
            if (s.kind === 'gun_shop' || s.jeweler) {
                expect(s.L).toBeGreaterThanOrEqual(220);
                expect(s.D).toBeGreaterThanOrEqual(200); // true 2x2 depth, not a 72 px corridor
                expect(s.tiles.length).toBe(4);
            } else {
                expect(s.L).toBeGreaterThanOrEqual(200); // 2x1 liquor
                expect(s.D).toBeGreaterThanOrEqual(80);
                expect(s.tiles.length).toBe(2);
            }
        }
    });
});
