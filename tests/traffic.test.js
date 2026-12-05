import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

const T = 144;

// Deterministic clock setup: pick the sim time where a junction's chosen phase begins.
function timeForPhase(tx, ty, target) {
    const recOffset = ((((tx - 2) / 4 + (ty - 2) / 4) * 2.35) % 16).toFixed(6);
    const offset = Number(recOffset);
    return (((target - offset) % 16) + 16) % 16;
}

function placeCivilian(sim, x, y, angle, speed = 0) {
    const c = sim.entities.createCar('bumbler', x, y, angle, 'traffic');
    c.cruiseSpeed = Math.max(80, speed);
    c.vx = Math.cos(angle) * speed;
    c.vy = Math.sin(angle) * speed;
    c.speed = speed;
    sim.entities.addCar(c);
    return c;
}

describe('PR 22 deterministic signal clock', () => {
    it('builds a signal at every avenue junction and runs the exact 6.5/1.5/6.5/1.5 schedule', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const stats = signals.signalStats();
        expect(stats.junctions).toBeGreaterThan(150);
        expect(stats.housings).toBeGreaterThan(600); // PR 22.5: one merged housing per corner group
        expect(stats.beacons).toBeGreaterThan(1000); // two lenses side by side in most of them
        expect(stats.beacons).toBe(2 * stats.dual + stats.single); // every lens belongs to exactly one housing
        expect(stats.dual).toBeGreaterThan(500);
        expect(stats.single).toBeGreaterThan(50);
        expect(sim.city.LANDMARKS.parkingLots).toHaveLength(4);

        const rec = signals.getSignals().find((r) => r.tx === 34 && r.ty === 14);
        expect(rec).toBeTruthy();
        const at = (p) => signals.phaseAt(34, 14, p - rec.offset);
        expect(at(1)).toBe(signals.SIGNAL.NS_GREEN);
        expect(at(6)).toBe(signals.SIGNAL.NS_AMBER);
        expect(at(7)).toBe(signals.SIGNAL.NS_CLEAR);
        expect(at(9)).toBe(signals.SIGNAL.EW_GREEN);
        expect(at(14)).toBe(signals.SIGNAL.EW_AMBER);
        expect(at(15)).toBe(signals.SIGNAL.EW_CLEAR);
        // stateless: the same (tile, t) always answers the same
        expect(signals.phaseAt(34, 14, 3.3)).toBe(signals.phaseAt(34, 14, 3.3));
        // 2.35 s per block = one 576 px green-wave step at 245 px/s
        expect(signals.SIGNAL_TIMING.WAVE).toBeCloseTo(576 / 245, 2);
    });
});

describe('limited-access expressway', () => {
    it('puts zero signals on the carriageway and keeps them on the surface junctions that feed the ramps', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const plan = await import('../src/world/plan.js');
        const { EXPRESSWAY_ROW, MAP_SIZE, PARKWAY_ROW, blockOrigin } = sim.config;
        expect(signals.getSignals().some((r) => r.ty === EXPRESSWAY_ROW)).toBe(false);
        for (let x = 2; x <= MAP_SIZE - 2; x++) expect(signals.signalAt(x, EXPRESSWAY_ROW)).toBeNull();
        // each inboard ramp mouth stays an ordinary signalled surface junction (N ramp -> y=46, S ramp -> y=50).
        // The ring ends are map-edge junctions, where a housing has no sidewalk to stand on (same as any perimeter
        // corner), so only the four inboard mouths are asserted.
        const yN = blockOrigin(PARKWAY_ROW) - 1;
        const yS = blockOrigin(PARKWAY_ROW) + 3;
        const mouths = plan.PARKWAY_INTERCHANGES.flatMap((ic) => ic.ramps).filter((r) => r.x > 2 && r.x < MAP_SIZE - 2);
        expect(mouths).toHaveLength(4);
        for (const ramp of mouths) expect(signals.signalAt(ramp.x, ramp.side === 'N' ? yN : yS)).toBeTruthy();
    });
});

describe('PR 22 3-layer anti-gridlock', () => {
    it('clears a deliberate 4-car nose-to-nose crossroads jam in under 8 s', async () => {
        const sim = await boot(1997, { populate: false });
        const { player, camera } = sim.state;
        const jx = 30;
        const jy = 14;
        const cx = (jx + 0.5) * T;
        const cy = (jy + 0.5) * T;
        player.x = camera.x = cx + 420;
        player.y = camera.y = cy + 420;
        const list = [
            placeCivilian(sim, cx - 40, cy, 0, 0),
            placeCivilian(sim, cx + 40, cy, Math.PI, 0),
            placeCivilian(sim, cx, cy - 40, Math.PI * 0.5, 0),
            placeCivilian(sim, cx, cy + 40, -Math.PI * 0.5, 0)
        ];
        for (const c of list) c.cruiseSpeed = 200;
        let maxStuck = 0;
        sim.tick(480, () => {
            for (const c of list) maxStuck = Math.max(maxStuck, c.stuckT || 0);
        });
        for (const c of list) expect(Math.hypot(c.x - cx, c.y - cy)).toBeGreaterThan(T * 0.75);
        expect(list.filter((c) => (c.stuckT || 0) > 8)).toHaveLength(0);
        expect(maxStuck).toBeLessThan(8);
    }, 30000);

    it('1,800-tick high-density soak: sustained throughput and zero permanent deadlocks', async () => {
        const sim = await boot(1997);
        const { player, camera, cars, mapGrid } = sim.state;
        player.x = camera.x = sim.city.LANDMARKS.parkCenter.x;
        player.y = camera.y = sim.city.LANDMARKS.parkCenter.y;
        for (let i = 0; i < 25; i++) {
            const s = sim.city.pickRoadSpawnAnywhere();
            if (!s) continue;
            const c = sim.entities.createCar(sim.entities.pickCarType(0), s.x, s.y, s.angle, 'traffic');
            c.vx = Math.cos(s.angle) * c.cruiseSpeed;
            c.vy = Math.sin(s.angle) * c.cruiseSpeed;
            sim.entities.addCar(c);
        }
        const onX = new Set();
        let crossings = 0;
        let maxStuck = 0;
        sim.tick(1800, () => {
            for (const c of cars) {
                if (c.aiMode !== 'traffic' || c.hp <= 0) continue;
                maxStuck = Math.max(maxStuck, c.stuckT || 0);
                const tx = Math.floor(c.x / T);
                const ty = Math.floor(c.y / T);
                const x =
                    tx >= 0 && ty >= 0 && tx < MAP_SIZE && ty < MAP_SIZE && mapGrid[ty][tx] === sim.config.T_ROAD_X;
                if (x && !onX.has(c.id)) {
                    onX.add(c.id);
                    crossings++;
                } else if (!x) onX.delete(c.id);
            }
        });
        expect(crossings).toBeGreaterThan(150); // sustained junction throughput
        expect(maxStuck).toBeLessThan(10);
        expect(cars.filter((c) => c.aiMode === 'traffic' && (c.stuckT || 0) > 10)).toHaveLength(0);
    }, 60000);
});

describe('PR 22 siren traffic-parting and emergency preemption', () => {
    it('civilian ahead of an active siren shifts right, crawls and lights the brakes', async () => {
        const sim = await boot(1997, { populate: false });
        const { player, camera } = sim.state;
        const y = 14.5 * T + 31; // eastbound lane of avenue y=14
        player.x = camera.x = 4500;
        player.y = camera.y = 2400;
        const civ = placeCivilian(sim, 4500, y, 0, 80);
        const cop = sim.entities.createCar('police', 4250, y, 0, 'traffic');
        cop.cruiseSpeed = 120;
        cop.vx = 120;
        cop.speed = 120;
        cop.sirenOn = true;
        sim.entities.addCar(cop);
        sim.tick(30);
        expect(civ.curbShift).toBeGreaterThan(10);
        expect(civ.speed).toBeLessThanOrEqual(36);
        expect(civ.brakeLights).toBe(true);
    }, 30000);

    it('holds a civilian at a green stop line when a siren is approaching the junction', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const { player, camera } = sim.state;
        const jx = 34;
        const jy = 14;
        sim.clock.simClock.now = timeForPhase(jx, jy, 9); // EW green for eastbound traffic
        const state = signals.signalState(jx, jy);
        expect(signals.isGreenFor(state, 0)).toBe(true);
        const y = 14.5 * T + 31;
        player.x = camera.x = jx * T + 400;
        player.y = camera.y = jy * T + 400;
        const stopX = jx * T - 42;
        const civ = placeCivilian(sim, stopX - 6, y, 0, 60);
        const cop = sim.entities.createCar('police', stopX - 140, y, 0, 'traffic');
        cop.cruiseSpeed = 140;
        cop.vx = 120;
        cop.speed = 120;
        cop.sirenOn = true;
        sim.entities.addCar(cop);
        sim.tick(25);
        expect(civ.x).toBeLessThan(jx * T); // never entered the box on green
    }, 30000);

    it('a player-hijacked police siren parts traffic exactly like an AI responder', async () => {
        const sim = await boot(1997, { populate: false });
        const { player, camera, keys } = sim.state;
        const y = 14.5 * T + 31;
        player.x = camera.x = 4500;
        player.y = camera.y = 2400;
        const civ = placeCivilian(sim, 4520, y, 0, 70);
        const cop = sim.entities.createCar('police', 4300, y, 0, 'player');
        cop.sirenOn = true;
        cop.driver = true;
        sim.entities.addCar(cop);
        player.inCar = cop;
        keys.KeyW = true;
        for (let i = 0; i < 30; i++) {
            // keep the player cruiser moving briskly enough for the siren rule (speed > 35)
            cop.vx = 120;
            cop.speed = 120;
            sim.tick(1);
        }
        expect(player.inCar.sirenOn).toBe(true);
        expect(civ.curbShift).toBeGreaterThan(10);
    }, 30000);
});

describe('PR 22 breakable traffic signals', () => {
    it('a high-speed housing hit degrades the junction to caution, then off-screen repair restores it', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const rec = signals.getSignals().find((r) => r.beacons.length >= 6);
        expect(rec.beacons.length).toBeGreaterThanOrEqual(6);
        const housing = rec.housings.find((h) => h.handle.dirs && h.handle.dirs.length > 1);
        expect(housing).toBeTruthy();
        const pole = housing.handle;
        sim.state.player.x = sim.state.camera.x = rec.cx;
        sim.state.player.y = sim.state.camera.y = rec.cy;
        const px = (pole.x0 + pole.x1) / 2;
        const py = (pole.y0 + pole.y1) / 2;
        const ux = rec.cx - px;
        const uy = rec.cy - py;
        const d = Math.hypot(ux, uy) || 1;
        const sx = px + (ux / d) * 60;
        const sy = py + (uy / d) * 60;
        const ang = Math.atan2(py - sy, px - sx);
        const car = sim.entities.createCar('hauler', sx, sy, ang, 'player');
        car.vx = Math.cos(ang) * 220;
        car.vy = Math.sin(ang) * 220;
        car.speed = 220;
        sim.entities.addCar(car);
        // 14 ticks: the run-up is 60 px, so the hull needs ~0.2 s at 220 px/s to reach the housing box
        sim.tick(14);
        expect(pole.broken).toBe(true);
        expect(rec.degraded).toBe(true);
        expect(signals.signalState(rec.tx, rec.ty)).toBe(signals.SIGNAL.CAUTION);
        // repaired only when the player is far away
        sim.state.player.x = sim.state.camera.x = rec.cx + 2500;
        sim.river.updateRiver(2);
        signals.updateSignals();
        expect(pole.broken).toBe(false);
        expect(rec.degraded).toBe(false);
        expect(signals.signalState(rec.tx, rec.ty)).not.toBe(signals.SIGNAL.CAUTION);
    }, 30000);
});

describe('PR 22.5 merged dual-beacon housings', () => {
    it('merges the corner lenses into one barrier, off the asphalt and outside the junction box', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const { isRoadCell, DIR_VECS } = await import('../src/world/lanes.js');
        const { mapGrid } = sim.state;
        const { TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } = sim.config;
        let dual = 0;
        let single = 0;
        let lenses = 0;
        for (const rec of signals.getSignals()) {
            for (const h of rec.housings) {
                const t = h.handle;
                expect(t.kind).toBe('signal');
                expect(t.breakable).toBe(true);
                expect(t.d).toBeGreaterThanOrEqual(0); // it names the lens nearest the stop line
                expect(t.dirs.length).toBe(h.beacons.length);
                if (h.beacons.length > 1) {
                    dual++;
                    expect(h.beacons.length).toBe(2);
                    // a merged housing holds one lens from each of two PERPENDICULAR approaches
                    expect(Math.abs(h.dirs[0] - h.dirs[1]) % 2).toBe(1);
                } else single++;
                // one barrier, filed under one sidewalk tile, and its box never reaches asphalt
                for (const [x, y] of [
                    [t.x0, t.y0],
                    [t.x1, t.y0],
                    [t.x0, t.y1],
                    [t.x1, t.y1]
                ]) {
                    const ntx = Math.floor(x / TILE);
                    const nty = Math.floor(y / TILE);
                    expect(ntx).toBe(t.tx);
                    expect(nty).toBe(t.ty);
                    expect([T_ROAD_H, T_ROAD_V, T_ROAD_X]).not.toContain(mapGrid[nty][ntx]);
                }
                // and the housing itself sits outside the junction tile
                expect(
                    t.x1 < rec.tx * TILE ||
                        t.x0 >= (rec.tx + 1) * TILE ||
                        t.y1 < rec.ty * TILE ||
                        t.y0 >= (rec.ty + 1) * TILE
                ).toBe(true);
                for (const b of h.beacons) {
                    lenses++;
                    expect(h.beacons).toContain(b);
                    expect(b.housing).toBe(h);
                    expect(b.handle).toBe(t);
                    const bt = mapGrid[Math.floor(b.y / TILE)][Math.floor(b.x / TILE)];
                    expect([T_ROAD_H, T_ROAD_V, T_ROAD_X]).not.toContain(bt); // on the sidewalk, never in a lane
                    const v = DIR_VECS[b.dir];
                    expect(isRoadCell(rec.tx + v.dx, rec.ty + v.dy)).toBe(true); // it faces a leg that really exists
                }
            }
            for (let dir = 0; dir < DIR_VECS.length; dir++) {
                const shown = rec.beacons.filter((b) => b.dir === dir);
                expect(shown.length).toBeLessThanOrEqual(2); // a leg shows at most one lens per side, merged or not
            }
        }
        const stats = signals.signalStats();
        expect(lenses).toBe(stats.beacons);
        expect(lenses).toBe(2 * dual + single);
        expect(dual).toBeGreaterThan(500);
        expect(single).toBeGreaterThan(50);
    });

    it('each lens shows exactly its own leg: green / amber / red, blinking amber when degraded', async () => {
        const signals = await import('../src/world/signals.js');
        const { SIGNAL, LAMP } = signals;
        // NS green: a southbound/northbound lens is green, an eastbound/westbound lens is red
        expect(signals.stateForDir(SIGNAL.NS_GREEN, 1)).toBe(LAMP.GREEN);
        expect(signals.stateForDir(SIGNAL.NS_GREEN, 3)).toBe(LAMP.GREEN);
        expect(signals.stateForDir(SIGNAL.NS_GREEN, 0)).toBe(LAMP.RED);
        // EW green / amber mirror it
        expect(signals.stateForDir(SIGNAL.EW_GREEN, 0)).toBe(LAMP.GREEN);
        expect(signals.stateForDir(SIGNAL.EW_AMBER, 2)).toBe(LAMP.AMBER);
        expect(signals.stateForDir(SIGNAL.NS_AMBER, 1)).toBe(LAMP.AMBER);
        expect(signals.stateForDir(SIGNAL.NS_CLEAR, 1)).toBe(LAMP.RED);
        // colour: green / amber / red exactly as specified, caution amber
        const GREEN = 0x36e07a;
        const AMBER = 0xffb000;
        const RED = 0xff3b2f;
        expect(signals.beaconColor(SIGNAL.NS_GREEN, 3)).toBe(GREEN);
        expect(signals.beaconColor(SIGNAL.NS_AMBER, 1)).toBe(AMBER);
        expect(signals.beaconColor(SIGNAL.NS_GREEN, 0)).toBe(RED);
        expect(signals.beaconColor(SIGNAL.EW_GREEN, 2)).toBe(GREEN);
        expect(signals.beaconColor(SIGNAL.EW_CLEAR, 2)).toBe(RED);
        // degraded: every lens blinks the same amber, at 1 Hz (0.5 s on / 0.5 s off)
        expect(signals.stateForDir(SIGNAL.CAUTION, 0)).toBe(LAMP.CAUTION);
        expect(signals.beaconColor(SIGNAL.CAUTION, 2)).toBe(AMBER);
        expect(signals.isBeaconLit(LAMP.CAUTION, 0.1)).toBe(true);
        expect(signals.isBeaconLit(LAMP.CAUTION, 0.6)).toBe(false);
        expect(signals.isBeaconLit(LAMP.CAUTION, 1.1)).toBe(true);
        expect(signals.isBeaconLit(LAMP.GREEN, 0.6)).toBe(true); // a healthy beacon never blinks
    });

    it('paints one glyph per controlled 4-way approach, inside its own lane and behind the stop line', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const m = await import('../src/world/markings.js');
        const { mapGrid } = sim.state;
        const { TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } = sim.config;
        const road = new Set([T_ROAD_H, T_ROAD_V, T_ROAD_X]);
        const onRoad = (p) => road.has(mapGrid[Math.floor(p.y / TILE)]?.[Math.floor(p.x / TILE)]);
        const points = (o) => o.parts.flatMap((p) => [...(p.strokes ?? []).flat(), ...(p.heads ?? []).flat()]);
        let painted = 0;
        let skipped = 0;
        const kinds = new Set();
        for (const rec of signals.getSignals()) {
            for (let dir = 0; dir < 4; dir++) {
                if (!(rec.dirs & (1 << dir))) continue; // only a controlled approach is painted
                if (!m.markable(rec.tx, rec.ty, dir)) {
                    skipped++; // PR 22.6: 3-way / park / mall / yard / map-edge approaches get no paint
                    continue;
                }
                painted++;
                const shape = m.markShape(rec.tx, rec.ty, dir);
                kinds.add(shape.kind);
                // one clean arrow: a single shaft, a single head, no side stubs and no second chevron
                expect(shape.parts).toHaveLength(1);
                expect(shape.parts[0].strokes).toHaveLength(1);
                expect(shape.parts[0].heads).toHaveLength(1);
                for (const p of points(shape)) {
                    const l = m.markLocal(shape.frame, p);
                    expect(l.u).toBeLessThanOrEqual(-18); // never crosses its own stop line
                    expect(l.u).toBeGreaterThanOrEqual(-100); // and stays on the approach tile
                    expect(Math.abs(l.v)).toBeLessThanOrEqual(26); // inside the 62 px lane, clear of the dashes
                    const ptx = Math.floor(p.x / TILE);
                    const pty = Math.floor(p.y / TILE);
                    expect(ptx === rec.tx && pty === rec.ty).toBe(false); // never inside the junction box
                    expect(onRoad(p)).toBe(true); // every vertex is pure asphalt
                }
                const cross = m.markCross(rec.tx, rec.ty, dir);
                for (const p of points(cross)) {
                    const l = m.markLocal(cross.frame, p);
                    expect(l.u).toBeLessThanOrEqual(-18);
                    expect(l.u).toBeGreaterThanOrEqual(-100);
                    expect(Math.abs(l.v)).toBeLessThanOrEqual(26);
                    expect(onRoad(p)).toBe(true);
                }
                // the hold/stop bar hugs the line but still stops short of the zebra band
                const bar = m.markBar(rec.tx, rec.ty, dir);
                const b0 = m.markLocal(cross.frame, { x: bar.x, y: bar.y });
                const b1 = m.markLocal(cross.frame, { x: bar.x + bar.w, y: bar.y + bar.h });
                expect(Math.max(b0.u, b1.u)).toBeLessThanOrEqual(-10);
                expect(Math.max(Math.abs(b0.v), Math.abs(b1.v))).toBeLessThanOrEqual(26);
            }
        }
        expect(painted).toBeGreaterThan(480);
        expect(skipped).toBeGreaterThan(100);
        expect(painted + skipped).toBeGreaterThan(600);
        // every approach of this city continues straight, so every arrow is one clean single-head straight arrow
        expect([...kinds]).toEqual([m.MARK.STRAIGHT]);
    });

    it('paints only 4-way crossroads, and only where the whole glyph is on asphalt', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const m = await import('../src/world/markings.js');
        const { isRoadCell, DIR_VECS } = await import('../src/world/lanes.js');
        const { mapGrid } = sim.state;
        const { TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } = sim.config;
        const road = new Set([T_ROAD_H, T_ROAD_V, T_ROAD_X]);
        const tileAt = (x, y) => mapGrid[Math.floor(y / TILE)]?.[Math.floor(x / TILE)];
        const allRoad = (tx, ty) => DIR_VECS.every((v) => isRoadCell(tx + v.dx, ty + v.dy));
        const points = (o) => o.parts.flatMap((p) => [...(p.strokes ?? []).flat(), ...(p.heads ?? []).flat()]);
        const ink = m.MARK_SIZE.INK;
        let painted = 0;
        let skipped = 0;
        for (const rec of signals.getSignals()) {
            const four = allRoad(rec.tx, rec.ty);
            expect(m.onCrossroad(rec.tx, rec.ty)).toBe(four);
            for (let dir = 0; dir < 4; dir++) {
                if (!(rec.dirs & (1 << dir))) continue;
                expect(m.markable(rec.tx, rec.ty, dir)).toBe(four); // every 4-way footprint here is clean asphalt
                if (!four) {
                    skipped++;
                    continue;
                }
                painted++;
                // parity: a painted approach is exactly a lensed approach on a 4-way crossroad
                expect(rec.beacons.some((b) => b.dir === dir)).toBe(true);
                // every vertex of both glyphs (arrow and cross), inflated by the seam stroke, is on a road tile
                for (const shape of [m.markShape(rec.tx, rec.ty, dir), m.markCross(rec.tx, rec.ty, dir)])
                    for (const p of points(shape))
                        for (const [dx, dy] of [
                            [0, 0],
                            [ink, 0],
                            [-ink, 0],
                            [0, ink],
                            [0, -ink]
                        ])
                            expect(road.has(tileAt(p.x + dx, p.y + dy))).toBe(true);
                // and the conservative footprint box used by the gate is asphalt too
                const f = m.MARK_FOOTPRINT;
                const frame = m.markFrame(rec.tx, rec.ty, dir);
                for (const u of [-f.LEN, -f.BACK])
                    for (const v of [-f.HALF_W, f.HALF_W]) {
                        const p = m.markPoint(frame, u, v);
                        expect(road.has(tileAt(p.x, p.y))).toBe(true);
                    }
            }
        }
        expect(painted).toBeGreaterThan(480);
        expect(skipped).toBeGreaterThan(100);
        // Bleed sites are data-driven rather than pinned to seed-specific tiles: any approach of a non-4-way junction
        // whose glyph would land on kerb / park / slab (the border ring, Central Park, the plaza ring, the container yard,
        // the Crosstown Parkway band) must be skipped, and at least one such site must exist in this city.
        let bleedSites = 0;
        let threeWayOnAsphalt = 0;
        for (const rec of signals.getSignals()) {
            if (allRoad(rec.tx, rec.ty)) continue;
            for (let dir = 0; dir < 4; dir++) {
                if (!(rec.dirs & (1 << dir))) continue;
                const v = DIR_VECS[dir];
                const approach = road.has(tileAt((rec.tx - v.dx + 0.5) * TILE, (rec.ty - v.dy + 0.5) * TILE));
                expect(m.markable(rec.tx, rec.ty, dir)).toBe(false); // the 4-way rule alone filters every one of these
                if (!approach) bleedSites++;
                else if (m.markFitsRoad(rec.tx, rec.ty, dir)) threeWayOnAsphalt++;
            }
        }
        expect(bleedSites).toBeGreaterThan(0);
        expect(threeWayOnAsphalt).toBeGreaterThan(0);
    });

    it('keeps the road paint subdued: embedded inlay colours, never lamp-bright', async () => {
        const signals = await import('../src/world/signals.js');
        const m = await import('../src/world/markings.js');
        const lum = (c) => 0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255);
        expect(m.MARK_PAINT).toHaveLength(4);
        for (let lamp = 0; lamp < 4; lamp++) {
            expect(lum(m.MARK_PAINT[lamp])).toBeLessThan(lum(signals.lampColor(lamp)) * 0.85); // not a sticker
            expect(lum(m.MARK_CORE[lamp])).toBeGreaterThan(lum(m.MARK_PAINT[lamp])); // a thin lit inlay, not a slab
        }
        expect(m.MARK_ALPHA.PAINT).toBeLessThanOrEqual(0.6);
        expect(m.MARK_ALPHA.SEAM).toBeLessThanOrEqual(0.6);
        expect(m.MARK_ALPHA.GHOST).toBeLessThan(m.MARK_ALPHA.PAINT);
    });

    it('turns the arrow when the avenue itself stops: fork, then left or right', async () => {
        const sim = await boot(1997, { populate: false });
        const m = await import('../src/world/markings.js');
        const { mapGrid } = sim.state;
        const { T_PAVEMENT } = sim.config;
        const tx = 34;
        const ty = 14;
        expect(m.markKind(tx, ty, 0)).toBe(m.MARK.STRAIGHT); // a full crossroads keeps the straight arrow
        const east = mapGrid[ty][tx + 1];
        const north = mapGrid[ty - 1][tx];
        const south = mapGrid[ty + 1][tx];
        try {
            mapGrid[ty][tx + 1] = T_PAVEMENT; // the through lane is gone
            const fork = m.markShape(tx, ty, 0);
            expect(fork.kind).toBe(m.MARK.FORK); // both side legs remain: a two-headed fork
            expect(fork.parts[0].heads).toHaveLength(2);
            mapGrid[ty + 1][tx] = T_PAVEMENT; // and no right turn: only the left one is left
            const left = m.markShape(tx, ty, 0);
            expect(left.kind).toBe(m.MARK.LEFT);
            expect(m.markLocal(left.frame, left.parts[0].heads[0][0]).v).toBeLessThan(-15); // head points left of travel
            mapGrid[ty + 1][tx] = south;
            mapGrid[ty - 1][tx] = T_PAVEMENT; // mirrored: only the right turn
            const right = m.markShape(tx, ty, 0);
            expect(right.kind).toBe(m.MARK.RIGHT);
            expect(m.markLocal(right.frame, right.parts[0].heads[0][0]).v).toBeGreaterThan(15);
            // and every turn glyph still lives inside the lane, behind the line
            for (const p of [...fork.parts[0].strokes.flat(), ...fork.parts[0].heads.flat()]) {
                const l = m.markLocal(fork.frame, p);
                expect(l.u).toBeLessThanOrEqual(-18);
                expect(Math.abs(l.v)).toBeLessThanOrEqual(26);
            }
        } finally {
            mapGrid[ty][tx + 1] = east;
            mapGrid[ty - 1][tx] = north;
            mapGrid[ty + 1][tx] = south;
        }
        expect(m.markKind(tx, ty, 0)).toBe(m.MARK.STRAIGHT); // geometry-only: nothing leaked out of the test
    });

    it('arms the green-hold cue on one approach only, in sim time', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const rec = signals.getSignals()[0];
        const now = sim.clock.simClock.now;
        expect(rec.held).toEqual([0, 0, 0, 0]);
        signals.signalHold(rec.tx, rec.ty, 0, 0.15); // a civilian held at the line on its green
        expect(rec.held[0]).toBeCloseTo(now + 0.15, 6);
        expect(rec.held[1] + rec.held[2] + rec.held[3]).toBe(0); // the other approaches are untouched
        signals.signalHold(999, 999, 0); // an uncontrolled junction is a no-op, never a throw
        // the renderer compares against sim time, so the cue fades on its own
        expect(rec.held[0]).toBeLessThanOrEqual(sim.clock.simClock.now + 0.15 + 1e-9);
    });
});

describe('PR 22 district surface lots and park/walk A-Life', () => {
    it('stamps four clean lots (no shop / payphone / stash / landmark overlap)', async () => {
        const sim = await boot(1997, { populate: false });
        const { APRON, apron } = await import('../src/world/grid.js');
        const { INTERIORS } = await import('../src/interiors.js');
        const { LANDMARKS } = sim.city;
        expect(LANDMARKS.parkingLots).toHaveLength(4);
        for (const lot of LANDMARKS.parkingLots) {
            const r = lot.rect;
            expect(lot.stalls).toHaveLength(6);
            expect(lot.cars).toHaveLength(6);
            for (let ty = r.y0; ty <= r.y1; ty++)
                for (let tx = r.x0; tx <= r.x1; tx++) {
                    expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_PAVEMENT);
                    expect(apron[ty * MAP_SIZE + tx]).toBe(lot.apron);
                }
            const wx0 = r.x0 * T;
            const wy0 = r.y0 * T;
            const wx1 = (r.x1 + 1) * T;
            const wy1 = (r.y1 + 1) * T;
            const inside = (x, y) => x >= wx0 && x < wx1 && y >= wy0 && y < wy1;
            expect(
                INTERIORS.some(
                    (s) => s.rect && s.rect.x1 >= wx0 && s.rect.x0 <= wx1 && s.rect.y1 >= wy0 && s.rect.y0 <= wy1
                )
            ).toBe(false);
            for (const ph of sim.state.payphones) expect(inside(ph.x, ph.y)).toBe(false);
            for (const pk of LANDMARKS.pickups) expect(inside(pk.x, pk.y)).toBe(false);
            for (const ph of LANDMARKS.hospitals) expect(inside(ph.x, ph.y)).toBe(false);
            expect(lot.apron).toBeGreaterThanOrEqual(APRON.LOT_DOWNTOWN);
        }
    }, 30000);

    it('parks a car, spawns its driver, and never lets a pedestrian steal a player-owned car', async () => {
        const sim = await boot(1997, { populate: false });
        const parking = await import('../src/sim/parking.js');
        const { player, peds, camera } = sim.state;
        player.x = camera.x = 36.5 * T;
        player.y = camera.y = 24.5 * T;
        const lot = sim.city.LANDMARKS.parkingLots.find((l) => l.id === 'parkside-park');
        const car = sim.entities.createCar('bumbler', lot.stalls[0].x, lot.stalls[0].y, lot.stalls[0].angle, 'parked');
        sim.entities.addCar(car);
        const rng0 = sim.rng.getState();
        const driver = parking.parkAndSpawnDriver(car, lot.stalls[0]);
        expect(car.aiMode).toBe('parked');
        expect(car.driver).toBe(false);
        expect(car.parkCooldown).toBe(20);
        expect(driver).toBeTruthy();
        expect(peds).toHaveLength(1);
        expect(sim.rng.getState()).toBe(rng0); // zero simRand() drift

        player.lastDrivenCar = car;
        expect(parking.canPedClaimCar(car)).toBe(false);
        player.lastDrivenCar = null;
        player.lastVehicle = car;
        expect(parking.canPedClaimCar(car)).toBe(false);
        player.lastVehicle = null;
        player.inCar = car;
        expect(parking.canPedClaimCar(car)).toBe(false);
        player.inCar = null;

        car.parkCooldown = 0;
        expect(parking.claimCarForPed(driver, car)).toBe(true);
        expect(car.aiMode).toBe('unparking');
        expect(car.driver).toBe(true);
        expect(peds).toHaveLength(0);
        expect(sim.rng.getState()).toBe(rng0);
    }, 30000);

    it('a claimed bottom-centre lot car drives out through the mouth instead of wedging on a wheel stop', async () => {
        const sim = await boot(1997);
        const parking = await import('../src/sim/parking.js');
        const { player, camera, cars } = sim.state;
        const lot = sim.city.LANDMARKS.parkingLots.find((l) => l.id === 'parkside-park');
        player.x = camera.x = lot.mouth.x;
        player.y = camera.y = lot.mouth.y - 200;
        // keep the A-Life from claiming any other car while this one exits
        for (const c of cars) if (c.aiMode === 'parked') c.parkCooldown = 999;
        const car = cars.find(
            (c) => c.aiMode === 'parked' && Math.hypot(c.x - lot.stalls[3].x, c.y - lot.stalls[3].y) < 8
        );
        expect(car).toBeTruthy();
        car.parkCooldown = 0;
        const ped = sim.entities.spawnRandomPed('civilian');
        ped.x = car.x;
        ped.y = car.y;
        expect(parking.claimCarForPed(ped, car)).toBe(true);
        sim.tick(660);
        expect(car.aiMode).toBe('traffic');
        expect(Math.hypot(car.x - lot.mouth.x, car.y - lot.mouth.y)).toBeGreaterThan(80);
    }, 30000);
});

describe('PR 22 red lights never add wanted stars', () => {
    it('drives through a red junction without a wanted level', async () => {
        const sim = await boot(1997, { populate: false });
        const signals = await import('../src/world/signals.js');
        const { player, camera, keys } = sim.state;
        const jx = 34;
        const jy = 14;
        sim.clock.simClock.now = timeForPhase(jx, jy, 0); // NS green -> eastbound is red
        expect(signals.isGreenFor(signals.signalState(jx, jy), 0)).toBe(false);
        const y = 14.5 * T + 31;
        player.x = camera.x = jx * T - 120;
        player.y = camera.y = jy * T + 400;
        const car = sim.entities.createCar('hellcrab', jx * T - 100, y, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        keys.KeyW = true;
        sim.tick(60);
        expect(car.x).toBeGreaterThan(jx * T + T * 0.5); // actually crossed
        expect(player.wanted).toBe(0);
    }, 30000);
});
