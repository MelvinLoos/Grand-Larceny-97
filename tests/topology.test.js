import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

// Small deterministic generator so the property tests do not depend on the sim RNG
const lcg = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

describe('SpatialHash', () => {
    async function make() {
        await boot(1997, { populate: false });
        return import('../src/world/spatial.js');
    }
    const clampCell = (v, n) => Math.max(0, Math.min(n - 1, v));

    it('returns exactly the items whose cell touches the query box, ascending, no duplicates', async () => {
        const { SpatialHash } = await make();
        const rnd = lcg(7);
        const W = 60 * 144;
        const list = Array.from({ length: 400 }, () => ({ x: rnd() * W, y: rnd() * W }));
        const h = new SpatialHash();
        h.build(list);
        for (let q = 0; q < 300; q++) {
            const x = rnd() * W;
            const y = rnd() * W;
            const r = 20 + rnd() * 250;
            const after = rnd() < 0.5 ? -1 : Math.floor(rnd() * 400);
            const n = h.query(x, y, r, after);
            const got = Array.from(h.out.subarray(0, n));
            const cx0 = clampCell(Math.floor((x - r) / 144), 60);
            const cx1 = clampCell(Math.floor((x + r) / 144), 60);
            const cy0 = clampCell(Math.floor((y - r) / 144), 60);
            const cy1 = clampCell(Math.floor((y + r) / 144), 60);
            const want = [];
            list.forEach((it, i) => {
                const cx = clampCell(Math.floor(it.x / 144), 60);
                const cy = clampCell(Math.floor(it.y / 144), 60);
                if (i > after && cx >= cx0 && cx <= cx1 && cy >= cy0 && cy <= cy1) want.push(i);
            });
            expect(got).toEqual(want);
        }
    });

    it('never misses anything within the radius (superset of the brute-force circle)', async () => {
        const { SpatialHash } = await make();
        const rnd = lcg(11);
        const W = 60 * 144;
        const list = Array.from({ length: 300 }, () => ({ x: rnd() * W, y: rnd() * W }));
        const h = new SpatialHash();
        h.build(list);
        for (let q = 0; q < 300; q++) {
            const x = rnd() * W;
            const y = rnd() * W;
            const r = 30 + rnd() * 200;
            const n = h.query(x, y, r);
            const got = new Set(h.out.subarray(0, n));
            list.forEach((it, i) => {
                if (Math.hypot(it.x - x, it.y - y) <= r) expect(got.has(i)).toBe(true);
            });
        }
    });

    it('offers things appended after the build, ignores removed ones, and handles off-map positions', async () => {
        const { SpatialHash } = await make();
        const list = [
            { x: 100, y: 100 },
            { x: 150, y: 120 },
            { x: -500, y: -500 }, // off the map: clamped into the corner cell
            { x: 99999, y: 99999 } // off the far edge
        ];
        const h = new SpatialHash();
        h.build(list);
        list.push({ x: 120, y: 110 }); // spawned mid-tick
        let n = h.query(110, 110, 60);
        expect(Array.from(h.out.subarray(0, n))).toEqual([0, 1, 2, 4]); // cell-level: item 2 was clamped into this corner cell
        n = h.query(5000, 5000, 10);
        expect(Array.from(h.out.subarray(0, n))).toEqual([4]); // nothing bucketed here, but the mid-tick spawn is always offered
        n = h.query(99999, 99999, 10);
        expect(Array.from(h.out.subarray(0, n))).toEqual([3, 4]); // item 3 clamped into the far corner cell
        list.length = 2; // the list shrank: stale ids are dropped
        n = h.query(110, 110, 60);
        expect(Array.from(h.out.subarray(0, n))).toEqual([0, 1]);
    });

    it('grows past its initial capacity and keeps working', async () => {
        const { SpatialHash } = await make();
        const rnd = lcg(3);
        const list = Array.from({ length: 5000 }, () => ({ x: rnd() * 8640, y: rnd() * 8640 }));
        const h = new SpatialHash(144, 60, 60, 16);
        h.build(list);
        expect(h.count).toBe(5000);
        const n = h.query(4000, 4000, 4000);
        expect(n).toBeGreaterThan(1000);
        expect(n).toBeLessThanOrEqual(5000);
        for (let i = 1; i < n; i++) expect(h.out[i]).toBeGreaterThan(h.out[i - 1]);
    });

    it('the live sim keeps cars and peds hashed every tick', async () => {
        const sim = await boot(1997);
        const { carHash, pedHash } = await import('../src/world/spatial.js');
        sim.tick(30);
        expect(carHash.count).toBe(sim.state.cars.length);
        expect(pedHash.count).toBe(sim.state.peds.length);
    });
});

describe('chunk table', () => {
    it('maps world positions to 16x16-tile chunks, clamping off-map points', async () => {
        await boot(1997, { populate: false });
        const c = await import('../src/world/chunks.js');
        expect([c.CHUNKS_X, c.CHUNKS_Y, c.CHUNK_PX]).toEqual([6, 6, 2304]);
        expect(c.chunkOf(0, 0)).toBe(0);
        expect(c.chunkOf(2303.9, 0)).toBe(0);
        expect(c.chunkOf(2304, 0)).toBe(1);
        expect(c.chunkOf(0, 2304)).toBe(6); // one row of chunks down (CHUNKS_X per row)
        expect(c.chunkOf((MAP_SIZE - 1) * 144, (MAP_SIZE - 1) * 144)).toBe(35);
        expect(c.chunkOf(-100, -100)).toBe(0);
        expect(c.chunkOf(1e6, 1e6)).toBe(35);
        expect(c.chunkOfTile(17, 33)).toBe(2 * 6 + 1);
    });

    it('counts living cars per chunk', async () => {
        const sim = await boot(1997);
        const c = await import('../src/world/chunks.js');
        sim.tick(5);
        const alive = sim.state.cars.filter((car) => car.hp > 0).length;
        expect(Array.from(c.chunks.residentCount).reduce((a, b) => a + b, 0)).toBe(alive);
        const p = sim.state.cars[0];
        expect(c.chunks.residentCount[c.chunkOf(p.x, p.y)]).toBeGreaterThan(0);
    });
});

describe('road graph', () => {
    async function graph() {
        const sim = await boot(1997, { populate: false });
        const g = await import('../src/world/roadgraph.js');
        return { sim, g };
    }

    it('covers every road tile exactly once and is connected like validateRoadNetwork', async () => {
        const { sim, g } = await graph();
        const v = sim.city.validateRoadNetwork();
        const { roadNodes: N, roadEdges: E, RE } = g;
        // tiles = nodes + interior tiles of each undirected civilian edge (counted once via its E or S direction)
        let tiles = N.count;
        for (let e = 0; e < E.count; e++) if (E.flags[e] & RE.CIVILIAN_OK && E.dir[e] < 2) tiles += E.len[e] / 144 - 1;
        expect(tiles).toBe(v.total);

        // BFS over civilian edges reaches every node
        const seen = new Uint8Array(N.count);
        const stack = [0];
        seen[0] = 1;
        let reached = 1;
        while (stack.length) {
            const n = stack.pop();
            for (let e = N.start[n]; e < N.start[n + 1]; e++) {
                if (!(E.flags[e] & RE.CIVILIAN_OK)) continue;
                if (!seen[E.to[e]]) {
                    seen[E.to[e]] = 1;
                    reached++;
                    stack.push(E.to[e]);
                }
            }
        }
        expect(reached).toBe(N.count);
        expect(v.ok).toBe(true);
    });

    it('every civilian edge has a reverse edge, and no node is a dead end', async () => {
        const { g } = await graph();
        const { roadNodes: N, roadEdges: E, RE } = g;
        for (let e = 0; e < E.count; e++) {
            if (!(E.flags[e] & RE.CIVILIAN_OK)) continue;
            let rev = false;
            for (let r = N.start[E.to[e]]; r < N.start[E.to[e] + 1]; r++)
                if (E.to[r] === E.from[e] && E.dir[r] === (E.dir[e] + 2) % 4 && E.len[r] === E.len[e]) rev = true;
            expect(rev).toBe(true);
        }
        for (let n = 0; n < N.count; n++) {
            const out = N.start[n + 1] - N.start[n];
            expect(out).toBeGreaterThanOrEqual(2);
            expect(g.roadNodeAt[N.ty[n] * MAP_SIZE + N.tx[n]]).toBe(n);
        }
    });

    it('edge lanes sit exactly on getLaneCoord, between node centres', async () => {
        const { sim, g } = await graph();
        const { roadNodes: N, roadEdges: E } = g;
        const out = [];
        for (let e = 0; e < E.count; e++) {
            g.edgeLane(e, out);
            const a = E.from[e];
            const b = E.to[e];
            const d = E.dir[e];
            if (d % 2 === 0) {
                expect(out[1]).toBe(sim.city.getLaneCoord(N.ty[a], d));
                expect(out[3]).toBe(out[1]);
                expect(out[0]).toBe((N.tx[a] + 0.5) * 144);
                expect(out[2]).toBe((N.tx[b] + 0.5) * 144);
                expect(Math.abs(out[2] - out[0])).toBe(E.len[e]);
            } else {
                expect(out[0]).toBe(sim.city.getLaneCoord(N.tx[a], d));
                expect(out[2]).toBe(out[0]);
                expect(out[1]).toBe((N.ty[a] + 0.5) * 144);
                expect(out[3]).toBe((N.ty[b] + 0.5) * 144);
                expect(Math.abs(out[3] - out[1])).toBe(E.len[e]);
            }
        }
    });

    it('marks the three intact bridges, and the broken drawbridge as a police-only stunt edge', async () => {
        const { sim, g } = await graph();
        const { roadNodes: N, roadEdges: E, RE } = g;
        const bridge = [];
        const stunt = [];
        for (let e = 0; e < E.count; e++) {
            if (E.flags[e] & RE.BRIDGE) bridge.push(e);
            if (E.flags[e] & RE.STUNT_RAMP) stunt.push(e);
        }
        expect(bridge.length).toBe(12); // 6 deck rows x 2 directions
        expect(
            bridge.every((e) => N.ty[E.from[e]] === N.ty[E.to[e]] && sim.river.RIVER.decks.includes(N.ty[E.from[e]])) // bascule + fixed decks
        ).toBe(true);
        expect(stunt.length).toBe(2);
        for (const e of stunt) {
            expect(E.flags[e] & RE.CIVILIAN_OK).toBe(0); // broken drawbridge: no civilian traffic
            expect(N.ty[E.from[e]]).toBe(sim.river.RIVER.broken);
            expect(E.len[e]).toBe(4 * 144);
        }
    });

    it('node tables stay within their budget', async () => {
        const { g } = await graph();
        expect(g.roadNodes.count).toBeGreaterThan(100);
        expect(g.roadNodes.count).toBeLessThan(g.roadNodes.tx.length);
        expect(g.roadEdges.count).toBeLessThan(g.roadEdges.from.length);
    });
});

describe('walk graph', () => {
    it('edges are symmetric, crosswalks only touch junction tiles, alleys are foot-only', async () => {
        const sim = await boot(1997, { populate: false });
        const g = await import('../src/world/roadgraph.js');
        const { walkNodes: N, walkEdges: E, WE } = g;
        const { T_ROAD_X, T_ALLEY } = sim.config;
        const tile = (n) => sim.state.mapGrid[N.ty[n]][N.tx[n]];
        expect(N.count).toBeGreaterThan(500);
        for (let n = 0; n < N.count; n++)
            for (let e = N.start[n]; e < N.start[n + 1]; e++) {
                const to = E.to[e];
                let back = -1;
                for (let r = N.start[to]; r < N.start[to + 1]; r++) if (E.to[r] === n) back = r;
                expect(back).toBeGreaterThanOrEqual(0);
                expect(E.flags[back]).toBe(E.flags[e]);
                const touchesX = tile(n) === T_ROAD_X || tile(to) === T_ROAD_X;
                expect(!!(E.flags[e] & WE.CROSSWALK)).toBe(touchesX);
                const touchesAlley = tile(n) === T_ALLEY || tile(to) === T_ALLEY;
                expect(!!(E.flags[e] & WE.FOOT_ONLY)).toBe(touchesAlley);
            }
    });

    it('pedestrians get exactly two connected banks, split by the river, and every landmark is on one', async () => {
        const sim = await boot(1997, { populate: false });
        const g = await import('../src/world/roadgraph.js');
        const { walkNodes: N, walkEdges: E } = g;
        const comp = new Int32Array(N.count).fill(-1);
        const sizes = [];
        for (let s = 0; s < N.count; s++) {
            if (comp[s] >= 0) continue;
            const id = sizes.length;
            let size = 0;
            const stack = [s];
            comp[s] = id;
            while (stack.length) {
                const n = stack.pop();
                size++;
                for (let e = N.start[n]; e < N.start[n + 1]; e++)
                    if (comp[E.to[e]] < 0) {
                        comp[E.to[e]] = id;
                        stack.push(E.to[e]);
                    }
            }
            sizes.push(size);
        }
        // bridge decks are road tiles peds cannot walk, so the west and east banks are separate components
        expect(sizes.length).toBe(2);
        expect(Math.min(...sizes)).toBeGreaterThan(500);
        const { x0, x1 } = sim.river.RIVER;
        for (let n = 0; n < N.count; n++) {
            expect(N.tx[n] < x0 || N.tx[n] > x1).toBe(true);
            expect(comp[n] === comp[0]).toBe(N.tx[n] < x0 === N.tx[0] < x0);
        }
        const spawn = sim.city.LANDMARKS.playerSpawn;
        const spots = [spawn, ...sim.state.payphones, ...sim.city.LANDMARKS.pickups];
        for (const p of spots) {
            const id = g.walkNodeAt[Math.floor(p.y / 144) * MAP_SIZE + Math.floor(p.x / 144)];
            expect(id).toBeGreaterThanOrEqual(0);
        }
    });
});
