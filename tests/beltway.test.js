import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// The Beltway (world/plan.js): a 7-wide ring of nested rectangles. Everything here reads the finished grid, so it fails
// loudly if a later pass breaks the tracks, the passing lane, the ramps or the two-bank pedestrian graph.

async function ring() {
    const sim = await boot(1997, { populate: false });
    const plan = await import('../src/world/plan.js');
    const grid = await import('../src/world/grid.js');
    const { MAP_SIZE, T_ALLEY, T_ROAD_H, T_ROAD_V, T_ROAD_X, T_WATER } = sim.config;
    const { mapGrid } = sim.state;
    const road = (t) => t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
    const roadAt = (x, y) => road(mapGrid[y]?.[x]);
    const apronAt = (x, y) => grid.apron[y * MAP_SIZE + x];
    const deg = (x, y) =>
        [
            [0, -1],
            [1, 0],
            [0, 1],
            [-1, 0]
        ].filter(([dx, dy]) => roadAt(x + dx, y + dy)).length;
    return { sim, plan, grid, mapGrid, road, roadAt, apronAt, deg, MAP_SIZE, T_ALLEY, T_ROAD_X, T_WATER };
}

describe('the beltway ring', () => {
    it('keeps the tracks apart: no two track tiles touch side by side, and no track tile is a 4-way', async () => {
        const { plan, mapGrid, roadAt, deg, grid, MAP_SIZE } = await ring();
        let tracks = 0;
        for (let y = plan.BELTWAY.y0; y <= plan.BELTWAY.y1; y++)
            for (let x = plan.BELTWAY.x0; x <= plan.BELTWAY.x1; x++) {
                const layer = plan.beltwayLayer(x, y);
                if (layer !== 2 && layer !== 4) continue;
                expect(grid.isHighwayTile(x, y)).toBe(true);
                expect(roadAt(x, y)).toBe(true);
                expect(deg(x, y)).toBeLessThanOrEqual(3);
                tracks++;
            }
        expect(tracks).toBe(256); // outer loop 35x35 perimeter + inner loop 31x31 perimeter, minus nothing
        // the two tracks of a leg are never adjacent: the passing lane (layer 3) always sits between them
        for (const [x, y] of [
            [33, 40],
            [35, 40],
            [65, 50],
            [67, 50],
            [40, 33],
            [40, 35],
            [50, 65],
            [50, 67]
        ])
            expect(mapGrid[y][x]).toBeGreaterThan(2);
        expect(grid.highway.length).toBe(MAP_SIZE * MAP_SIZE);
    });

    it('lays the passing lane as T_ALLEY + HWY_PASS, never a road cell, with crossovers as the only road tiles in it', async () => {
        const { plan, roadAt, apronAt, mapGrid, T_ALLEY, grid } = await ring();
        const cross = new Set(plan.BELTWAY_CROSSOVERS.map((c) => plan.beltwayTile(c.leg, 3, c.at).join(',')));
        const refuge = new Set(plan.BELTWAY_INTERCHANGES.map((c) => plan.beltwayTile(c.leg, 3, c.at).join(',')));
        let pass = 0;
        for (let y = plan.BELTWAY.y0; y <= plan.BELTWAY.y1; y++)
            for (let x = plan.BELTWAY.x0; x <= plan.BELTWAY.x1; x++) {
                if (plan.beltwayLayer(x, y) !== 3) continue;
                expect(grid.isHighwayTile(x, y)).toBe(true);
                if (cross.has(`${x},${y}`)) expect(roadAt(x, y)).toBe(true);
                else {
                    expect(roadAt(x, y)).toBe(false);
                    expect(mapGrid[y][x]).toBe(T_ALLEY);
                    expect(apronAt(x, y)).toBe(refuge.has(`${x},${y}`) ? grid.APRON.HWY_REFUGE : grid.APRON.HWY_PASS);
                    pass++;
                }
            }
        expect(pass).toBe(120); // the 33x33 pass-lane loop (128 tiles) minus its 8 crossovers
    });

    it('is a connected loop: every ramp reaches a surface avenue junction and every refuge sits between two track junctions', async () => {
        const { sim, plan, mapGrid, roadAt, T_ROAD_X } = await ring();
        expect(sim.city.validateCity().ok).toBe(true);
        const outward = { W: [-1, 0], E: [1, 0], N: [0, -1], S: [0, 1] };
        for (const ic of plan.BELTWAY_INTERCHANGES) {
            const [dx, dy] = outward[ic.leg];
            for (const L of [0, 1, 5, 6]) expect(roadAt(...plan.beltwayTile(ic.leg, L, ic.at))).toBe(true);
            const [ox, oy] = plan.beltwayTile(ic.leg, 0, ic.at);
            const [ix, iy] = plan.beltwayTile(ic.leg, 6, ic.at);
            expect(mapGrid[oy + dy][ox + dx]).toBe(T_ROAD_X); // outer ramp ends on the outer avenue
            expect(mapGrid[iy - dy][ix - dx]).toBe(T_ROAD_X); // inner ramp ends on the inner bay drive
            for (const L of [2, 4]) {
                const [tx, ty] = plan.beltwayTile(ic.leg, L, ic.at);
                expect(mapGrid[ty][tx]).toBe(T_ROAD_X); // a 3-arm T on each track
            }
        }
    });

    it('puts no signal on the highway and signals the surface junctions at every ramp mouth', async () => {
        const { sim, plan, grid } = await ring();
        const signals = await import('../src/world/signals.js');
        for (const r of signals.getSignals()) expect(grid.isHighwayTile(r.tx, r.ty)).toBe(false);
        // outer mouth = the avenue junction one tile past layer 0, inner mouth one tile past layer 6
        const out = { W: [-1, 0], E: [1, 0], N: [0, -1], S: [0, 1] };
        let signalled = 0;
        for (const ic of plan.BELTWAY_INTERCHANGES) {
            const [ox, oy] = plan.beltwayTile(ic.leg, 0, ic.at);
            const [ix, iy] = plan.beltwayTile(ic.leg, 6, ic.at);
            const [dx, dy] = out[ic.leg];
            if (signals.signalAt(ox + dx, oy + dy)) signalled++;
            if (signals.signalAt(ix - dx, iy - dy)) signalled++;
        }
        expect(signalled).toBeGreaterThanOrEqual(8);
        expect(sim.city.LANDMARKS.beltwayRect.x1).toBe(plan.BELTWAY.x1);
    });

    it('never spawns a pedestrian on the passing lane and gives it no walk node', async () => {
        const sim = await boot(1997, { populate: false });
        const plan = await import('../src/world/plan.js');
        const g = await import('../src/world/roadgraph.js');
        const { apron } = await import('../src/world/grid.js');
        const { MAP_SIZE, TILE } = sim.config;
        for (let i = 0; i < MAP_SIZE * MAP_SIZE; i++) if (apron[i] === 14) expect(g.walkNodeAt[i]).toBe(-1); // HWY_PASS
        let refuges = 0;
        for (const ic of plan.BELTWAY_INTERCHANGES) {
            const [x, y] = plan.beltwayTile(ic.leg, 3, ic.at);
            if (g.walkNodeAt[y * MAP_SIZE + x] >= 0) refuges++;
        }
        expect(refuges).toBe(plan.BELTWAY_INTERCHANGES.length);
        // sample the whole map the way spawnRandomPed does: no accepted point may land on the lane
        const city = sim.city;
        let accepted = 0;
        for (let n = 0; n < 4000; n++) {
            const wx = (2 + sim.rng.simRand() * (MAP_SIZE - 4)) * TILE;
            const wy = (2 + sim.rng.simRand() * (MAP_SIZE - 4)) * TILE;
            if (!city.isSidewalkAt(wx, wy)) continue;
            accepted++;
            expect(apron[Math.floor(wy / TILE) * MAP_SIZE + Math.floor(wx / TILE)]).not.toBe(14);
        }
        expect(accepted).toBeGreaterThan(500);
    });

    it('keeps exactly two pedestrian banks with at least two crossings of the ring on each', async () => {
        const sim = await boot(1997, { populate: false });
        const plan = await import('../src/world/plan.js');
        const g = await import('../src/world/roadgraph.js');
        const { MAP_SIZE } = sim.config;
        const { x0, x1 } = sim.river.RIVER;
        const N = g.walkNodes;
        const E = g.walkEdges;
        const comp = new Int32Array(N.count).fill(-1);
        let n = 0;
        for (let s = 0; s < N.count; s++) {
            if (comp[s] >= 0) continue;
            const st = [s];
            comp[s] = n;
            while (st.length) {
                const a = st.pop();
                for (let e = N.start[a]; e < N.start[a + 1]; e++)
                    if (comp[E.to[e]] < 0) {
                        comp[E.to[e]] = n;
                        st.push(E.to[e]);
                    }
            }
            n++;
        }
        expect(n).toBe(2);
        const perBank = [0, 0];
        for (const ic of plan.BELTWAY_INTERCHANGES) {
            const [x, y] = plan.beltwayTile(ic.leg, 3, ic.at);
            const id = g.walkNodeAt[y * MAP_SIZE + x];
            expect(id).toBeGreaterThanOrEqual(0);
            perBank[x < x0 ? 0 : 1]++;
            expect(x < x0 || x > x1).toBe(true);
        }
        expect(perBank[0]).toBeGreaterThanOrEqual(2);
        expect(perBank[1]).toBeGreaterThanOrEqual(2);
    });

    it('decks the whole three-lane span over the river, with rails only on its outer edges', async () => {
        const { sim, mapGrid, apronAt, T_ALLEY, grid } = await ring();
        const { RIVER, isBridgeTile } = sim.river;
        expect(RIVER.passRows).toEqual([34, 66]);
        for (const rows of [
            [33, 34, 35],
            [65, 66, 67]
        ])
            for (let x = RIVER.x0; x <= RIVER.x1; x++) {
                for (const y of rows) expect(isBridgeTile(x, y)).toBe(true);
                expect(mapGrid[rows[1]][x]).toBe(T_ALLEY);
                expect(apronAt(x, rows[1])).toBe(grid.APRON.HWY_PASS);
                expect(sim.river.surfaceAt((x + 0.5) * 144, (rows[1] + 0.5) * 144).deck).toBe(true);
            }
    });

    it('rails only the outer edges of each three-lane span, never the seams between lanes', async () => {
        const sim = await boot(1997, { populate: false });
        const { barriersAt } = await import('../src/world/barriers.js');
        const { RIVER } = sim.river;
        const T = sim.config.TILE;
        const x = RIVER.x0 + 1;
        const rails = (row) =>
            (barriersAt(x, row) ?? [])
                .filter((b) => b.kind === 'rail')
                .map((b) => (b.y0 < (row + 0.5) * T ? 'N' : 'S'));
        expect(rails(33)).toEqual(['N']);
        expect(rails(34)).toEqual([]);
        expect(rails(35)).toEqual(['S']);
        expect(rails(65)).toEqual(['N']);
        expect(rails(66)).toEqual([]);
        expect(rails(67)).toEqual(['S']);
        expect(rails(78).sort()).toEqual(['N', 'S']); // an ordinary single-lane deck keeps both rails
    });

    it('keeps every authored footprint out of the ring blocks', async () => {
        const { sim, plan } = await ring();
        const bad = [];
        for (const s of plan.SUPERBLOCKS)
            for (let bx = s.bx0; bx <= s.bx1; bx++)
                for (let by = s.by0; by <= s.by1; by++) if (plan.BELTWAY_BLOCKS.has(`${bx},${by}`)) bad.push(s.id);
        for (const h of plan.HUBS)
            for (const [bx, by] of h.blocks) if (plan.BELTWAY_BLOCKS.has(`${bx},${by}`)) bad.push(h.id);
        expect(bad).toEqual([]);
        expect(sim.city.validateCity().errors).toEqual([]);
    });
});

describe('driving the beltway', () => {
    it('lets the player floor it down the passing lane across the river without sinking, stopping or leaving the deck', async () => {
        const sim = await boot(1997, { populate: false });
        const { RIVER } = sim.river;
        const T = sim.config.TILE;
        const car = sim.entities.createCar('hellcrab', 39.5 * T, 34.5 * T, 0, 'player'); // north leg, pass lane, heading east
        sim.entities.addCar(car);
        const { player, keys } = sim.state;
        player.inCar = car;
        keys.KeyW = true;
        let crossed = false;
        let onDeck = false;
        for (let i = 0; i < 600 && !crossed; i++) {
            sim.tick(1);
            expect(car.sink).toBe(0);
            expect(Math.abs(car.y - 34.5 * T)).toBeLessThan(T * 0.45); // never drifts into a track or a rail
            if (car.x > RIVER.x0 * T && car.x < (RIVER.x1 + 1) * T)
                onDeck = onDeck || sim.river.surfaceAt(car.x, car.y).deck;
            crossed = car.x > (RIVER.x1 + 2) * T;
        }
        keys.KeyW = false;
        expect(crossed).toBe(true);
        expect(onDeck).toBe(true);
        expect(car.hp ?? 1).toBeGreaterThan(0);
    }, 120000);
});

describe('the harbour', () => {
    it('keeps every pier and quay tile on the east bank walk graph', async () => {
        const sim = await boot(1997, { populate: false });
        const plan = await import('../src/world/plan.js');
        const g = await import('../src/world/roadgraph.js');
        const { MAP_SIZE, T_PAVEMENT } = sim.config;
        const N = g.walkNodes;
        const E = g.walkEdges;
        const comp = new Int32Array(N.count).fill(-1);
        let sizeOfMain = 0;
        const start = g.walkNodeAt[56 * MAP_SIZE + 54 + 1] >= 0 ? g.walkNodeAt[56 * MAP_SIZE + 55] : 0;
        const st = [start];
        comp[start] = 1;
        while (st.length) {
            const a = st.pop();
            sizeOfMain++;
            for (let e = N.start[a]; e < N.start[a + 1]; e++)
                if (comp[E.to[e]] < 0) {
                    comp[E.to[e]] = 1;
                    st.push(E.to[e]);
                }
        }
        expect(sizeOfMain).toBeGreaterThan(500);
        let checked = 0;
        for (const p of plan.PIERS)
            for (let y = p.y0; y <= p.y1; y++)
                for (let x = p.x0; x <= p.x1; x++) {
                    if (sim.state.mapGrid[y][x] !== T_PAVEMENT) continue; // the container hub stamps steel on its quay
                    const id = g.walkNodeAt[y * MAP_SIZE + x];
                    expect(id).toBeGreaterThanOrEqual(0);
                    expect(comp[id]).toBe(1);
                    checked++;
                }
        expect(checked).toBeGreaterThan(80);
    });
});
