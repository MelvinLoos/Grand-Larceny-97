import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

describe('flat tile storage', () => {
    it('mapGrid rows are live views over tileType', async () => {
        const { state, config } = await boot(1997, { populate: false });
        const g = await import('../src/world/grid.js');
        const N = config.MAP_SIZE;
        expect(g.mapGrid.length).toBe(N);
        for (let y = 0; y < N; y += 7)
            for (let x = 0; x < N; x += 5) expect(state.mapGrid[y][x]).toBe(g.tileType[y * N + x]);
        const old = g.tileType[5 * N + 9];
        state.mapGrid[5][9] = 3;
        expect(g.tileType[5 * N + 9]).toBe(3);
        state.mapGrid[5][9] = old;
    });

    it('district column matches districtAtTile everywhere', async () => {
        const { config } = await boot(1997, { populate: false });
        const g = await import('../src/world/grid.js');
        const { districtAtTile } = await import('../src/districts.js');
        const N = config.MAP_SIZE;
        for (let y = 0; y < N; y++)
            for (let x = 0; x < N; x++) expect(g.district[y * N + x]).toBe(districtAtTile(x, y));
    });

    it('bldgMeta facade, BuildingRegistry and zProfile agree on every tile', async () => {
        const { state, config } = await boot(1997, { populate: false });
        const g = await import('../src/world/grid.js');
        const { buildings, BK } = await import('../src/world/buildings.js');
        const N = config.MAP_SIZE;
        let rows = 0;
        const z = { bridge: 0, ramp: 0, gap: 0 };
        for (let y = 0; y < N; y++)
            for (let x = 0; x < N; x++) {
                const i = y * N + x;
                const m = state.bldgMeta[y][x];
                const id = g.buildingId[i];
                const registered =
                    m &&
                    [
                        'building',
                        'container',
                        'hospital',
                        'precinct',
                        'firehouse',
                        'gun_shop',
                        'store',
                        'mall',
                        'bank',
                        'safehouse'
                    ].includes(m.kind);
                if (registered) {
                    rows++;
                    expect(id).toBeGreaterThan(0);
                    expect(buildings.meta[id]).toBe(m); // the very same object
                    const kindOf = {
                        container: BK.CONTAINER,
                        hospital: BK.HOSPITAL,
                        precinct: BK.PRECINCT,
                        firehouse: BK.FIREHOUSE,
                        gun_shop: BK.GUN_SHOP,
                        store: BK.STORE,
                        mall: BK.MALL,
                        bank: BK.BANK,
                        safehouse: BK.SAFEHOUSE
                    };
                    expect(buildings.kind[id]).toBe(kindOf[m.kind] ?? BK.GENERIC);
                    expect([buildings.tx[id], buildings.ty[id]]).toEqual([x, y]);
                    expect(buildings.heightPx[id]).toBeCloseTo(m.h, 5);
                } else expect(id).toBe(0);
                if (m?.kind === 'bridge') {
                    z.bridge++;
                    expect(g.zProfile[i]).toBe(g.Z.DECK);
                } else if (m?.kind === 'ramp') {
                    z.ramp++;
                    expect(g.zProfile[i]).toBe(m.west ? g.Z.RAMP_W : g.Z.RAMP_E);
                } else if (m?.kind === 'gap') {
                    z.gap++;
                    expect(g.zProfile[i]).toBe(g.Z.GAP);
                } else expect(g.zProfile[i]).toBe(g.Z.FLAT);
            }
        expect(buildings.count).toBe(rows);
        expect(z).toEqual({ bridge: 30, ramp: 2, gap: 1 }); // 3 channel columns x 10 deck rows (4 road decks, the beltway's 4 track decks and its 2 pass-lane decks)
    });

    it('overwriting a tile frees its registry row for reuse', async () => {
        await boot(1997, { populate: false });
        const g = await import('../src/world/grid.js');
        const { buildings } = await import('../src/world/buildings.js');
        const before = buildings.count;
        g.setMeta(10, 10, { kind: 'building', h: 0.3 });
        g.setMeta(10, 10, null);
        expect(buildings.count).toBe(before);
        const i = 10 * MAP_SIZE + 10;
        expect(g.buildingId[i]).toBe(0);
    });
});

describe('BarrierTable', () => {
    it('indexes every barrier under its own tile, in insertion order', async () => {
        await boot(1997, { populate: false });
        const b = await import('../src/world/barriers.js');
        const T = b.barrierTable;
        expect(T.count).toBeGreaterThan(100);
        let seen = 0;
        for (let ty = 0; ty < MAP_SIZE; ty++)
            for (let tx = 0; tx < MAP_SIZE; tx++) {
                const list = b.barriersAt(tx, ty);
                if (!list) continue;
                seen += list.length;
                list.forEach((h, k) => {
                    expect([h.tx, h.ty]).toEqual([tx, ty]);
                    expect(h.x1).toBeGreaterThan(h.x0);
                    if (k) expect(h.id).toBeGreaterThan(list[k - 1].id);
                });
            }
        expect(seen).toBe(T.count);
    });

    it('breakable sawhorses block, break, and heal once the player is far away', async () => {
        const sim = await boot(1997, { populate: false });
        const b = await import('../src/world/barriers.js');
        const river = sim.river;
        const saw = b.allBarriers.find((h) => h.kind === 'sawhorse');
        expect(saw.breakable).toBe(true);
        expect(saw.d).toBeUndefined();
        const cx = (saw.x0 + saw.x1) / 2;
        const cy = (saw.y0 + saw.y1) / 2;
        expect(river.lowBarrierAt(cx, cy, 0)).toBe(saw);
        expect(river.lowBarrierAt(cx, cy, 14)).toBeNull(); // a airborne car clears it (top = 14)
        saw.broken = true;
        expect(river.lowBarrierAt(cx, cy, 0)).toBeNull();
        sim.state.player.x = cx + 5000;
        sim.state.player.y = cy;
        river.updateRiver(2);
        expect(saw.broken).toBe(false);
    });

    it('ladders are climbable on foot but still stop cars', async () => {
        const sim = await boot(1997, { populate: false });
        const b = await import('../src/world/barriers.js');
        const ladder = b.allBarriers.find((h) => h.kind === 'ladder');
        const cx = (ladder.x0 + ladder.x1) / 2;
        const cy = (ladder.y0 + ladder.y1) / 2;
        expect(ladder.climb).toBe(true);
        expect(sim.river.lowBarrierAt(cx, cy, 0, false)).toBe(ladder);
        expect(sim.river.lowBarrierAt(cx, cy, 0, true)).toBeNull();
    });

    it('files every compound fence and gate under its own tile', async () => {
        const sim = await boot(1997, { populate: false });
        const b = await import('../src/world/barriers.js');
        const lots = sim.city.LANDMARKS.compoundLots.map((r) => ({
            x0: r.x0 * 144,
            y0: r.y0 * 144,
            x1: (r.x1 + 1) * 144,
            y1: (r.y1 + 1) * 144
        }));
        const inLot = (h) => lots.some((r) => h.x0 >= r.x0 && h.x1 <= r.x1 && h.y0 >= r.y0 && h.y1 <= r.y1);
        const fences = b.allBarriers.filter((h) => h.kind === 'fence' && inLot(h));
        const gates = b.allBarriers.filter((h) => h.kind === 'gate' && inLot(h));
        expect(fences.length).toBe(2 * 6); // six segments per precinct
        expect(gates.length).toBe(2 * 2); // two halves per precinct gate
        for (const h of [...fences, ...gates]) {
            const list = b.barriersAt(h.tx, h.ty);
            expect(list).toContain(h);
            expect(144 * h.tx).toBeLessThanOrEqual(h.x0);
            expect(h.x1).toBeLessThanOrEqual(144 * (h.tx + 1));
            expect(144 * h.ty).toBeLessThanOrEqual(h.y0);
            expect(h.y1).toBeLessThanOrEqual(144 * (h.ty + 1));
        }
        expect(fences.filter((h) => h.climb)).toHaveLength(2); // exactly one pedestrian wicket per yard
        expect(fences.filter((h) => h.breakable)).toHaveLength(0);
        expect(gates.every((h) => h.breakable)).toBe(true);
    });

    it('stays well inside the barrier cap after the PR 22.5 merged dual-beacon housings', async () => {
        await boot(1997, { populate: false });
        const b = await import('../src/world/barriers.js');
        const s = await import('../src/world/signals.js');
        const stats = s.signalStats();
        expect(stats.housings).toBeGreaterThan(600); // one merged housing per corner group (measured 657)
        expect(stats.beacons).toBeGreaterThan(1000); // two lenses side by side in most of them (measured 1212)
        expect(b.barrierTable.count).toBeLessThan(5000); // measured 1314 of MAX 4096
        const housings = b.allBarriers.filter((h) => h.kind === 'signal');
        expect(housings.length).toBe(stats.housings);
        for (const h of housings) {
            expect(h.d).toBeGreaterThanOrEqual(0); // every housing knows the approach nearest its stop line
            expect(h.dirs.length).toBeGreaterThanOrEqual(1); // and every lens it carries
            expect(h.dirs.length).toBeLessThanOrEqual(2); // at most one lens per approach side per corner
        }
    });
});

describe('flow field', () => {
    // Straightforward O(n^2) Dijkstra with the same rules, as the oracle
    function reference(sim, wx, wy) {
        const { MAP_SIZE: N, TILE, TILE_PROPS, T_BAY, isSolidTile } = sim.config;
        const dist = Array.from({ length: N }, () => new Float32Array(N).fill(9999));
        const clamp = (v) => Math.max(0, Math.min(N - 1, v));
        const sx = clamp(Math.floor(wx / TILE));
        const sy = clamp(Math.floor(wy / TILE));
        if (isSolidTile(sim.state.mapGrid[sy][sx]) && sim.city.isSolidPoint(wx, wy)) return dist;
        dist[sy][sx] = 0;
        const done = new Uint8Array(N * N);
        for (;;) {
            let best = -1;
            let bc = Infinity;
            for (let i = 0; i < N * N; i++) {
                const c = dist[(i / N) | 0][i % N];
                if (!done[i] && c < bc) {
                    bc = c;
                    best = i;
                }
            }
            if (best < 0 || bc >= 9999) break;
            done[best] = 1;
            const cx = best % N;
            const cy = (best / N) | 0;
            for (const dv of sim.city.DIR_VECS) {
                const nx = cx + dv.dx;
                const ny = cy + dv.dy;
                if (nx < 1 || ny < 1 || nx >= N - 1 || ny >= N - 1) continue;
                const t = sim.state.mapGrid[ny][nx];
                const step = TILE_PROPS[t].flowCost;
                if (step === Infinity || (t === T_BAY && sim.city.isBayShut(nx, ny))) continue;
                if (bc + step < dist[ny][nx]) dist[ny][nx] = bc + step;
            }
        }
        return dist;
    }

    it('typed-heap Dijkstra matches the oracle for several targets', async () => {
        const sim = await boot(1997, { populate: false });
        const { LANDMARKS, buildFlowField } = sim.city;
        const { MAP_SIZE: N } = sim.config;
        const targets = [
            LANDMARKS.playerSpawn,
            LANDMARKS.missions.drop,
            LANDMARKS.missions.boss,
            { x: 22.5 * 144, y: 36.5 * 144 },
            { x: 8 * 144 + 70, y: 8 * 144 + 70 }
        ];
        const out = Array.from({ length: N }, () => new Float32Array(N));
        for (const t of targets) {
            buildFlowField(out, t.x, t.y);
            const ref = reference(sim, t.x, t.y);
            for (let y = 0; y < N; y++) expect(Array.from(out[y])).toEqual(Array.from(ref[y]));
        }
    });

    it('a solid target leaves the whole field unreachable', async () => {
        const sim = await boot(1997, { populate: false });
        const out = Array.from({ length: MAP_SIZE }, () => new Float32Array(MAP_SIZE));
        sim.city.buildFlowField(out, 144 * 0.5, 144 * 0.5); // open sea corner
        expect(out.every((row) => row.every((v) => v === 9999))).toBe(true);
    });

    it('MinHeap pops in cost order, grows past its capacity, and never reallocates in steady state', async () => {
        await boot(1997, { populate: false });
        const { MinHeap } = await import('../src/world/flow.js');
        const h = new MinHeap(4);
        const costs = Array.from({ length: 200 }, (_, i) => ((i * 7919) % 211) + 0.5);
        costs.forEach((c, i) => h.push(c, i));
        const popped = [];
        while (h.size) {
            const cell = h.pop();
            expect(costs[cell]).toBe(h.popCost);
            popped.push(h.popCost);
        }
        expect(popped).toEqual([...costs].sort((a, b) => a - b));
        const buf = h.cost;
        for (let r = 0; r < 20; r++) {
            for (let i = 0; i < 150; i++) h.push(i % 13, i);
            while (h.size) h.pop();
        }
        expect(h.cost).toBe(buf);
    });

    it('rebuilding the police field reuses the same buffers', async () => {
        const sim = await boot(1997, { populate: false });
        const flow = await import('../src/world/flow.js');
        const rows = flow.policeFlowDist.slice();
        const sp = sim.city.LANDMARKS.playerSpawn;
        for (let i = 0; i < 25; i++) sim.city.buildFlowField(flow.policeFlowDist, sp.x + i * 50, sp.y);
        expect(flow.policeFlowDist.every((r, k) => r === rows[k])).toBe(true);
    });
});

describe('FlowFieldPool', () => {
    it('leases up to 5 rescue fields, reclaims dead owners, and honours release', async () => {
        await boot(1997, { populate: false });
        const f = await import('../src/world/flow.js');
        const live = new Set();
        f.setFieldReaper((owner) => live.has(owner));
        const owners = Array.from({ length: 6 }, (_, i) => ({ i }));
        const got = owners.map((o) => {
            live.add(o);
            return f.acquireField(o);
        });
        expect(got.slice(0, 5).every(Boolean)).toBe(true);
        expect(new Set(got.slice(0, 5)).size).toBe(5);
        expect(got[5]).toBeNull(); // pool exhausted
        expect(f.leasedFields()).toBe(5);
        expect(got.includes(f.policeFlowDist)).toBe(false); // slot 0 is never leased

        f.releaseField(got[2]);
        expect(f.acquireField(owners[5])).toBe(got[2]);
        live.delete(owners[0]); // owner vanished without releasing (sunk / hijacked / restart)
        expect(f.acquireField({ fresh: true })).toBe(got[0]);
    });
});
