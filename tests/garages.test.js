import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// Multi-story parking garages (world/garages.js): the Financial Garage over the downtown lot, the mirrored Harbor
// Garage, and the Plaza Skydeck its rooftop kicker jumps to. Geometry is read from the live tables, never hard-coded
// twice: the origin of each garage is its lot's world corner.

const DT = 1 / 60;

async function garageSim({ populate = false } = {}) {
    const sim = await boot(1997, { populate });
    const garages = await import('../src/world/garages.js');
    const levels = await import('../src/world/levels.js');
    const barriers = await import('../src/world/barriers.js');
    const stunts = await import('../src/stunts.js');
    const { weather } = await import('../src/sim/weather.js');
    weather.override = 0;
    const fin = garages.garageById('financial');
    const har = garages.garageById('harbor');
    const sky = garages.garageById('skydeck');
    // Park the player beside the Financial Garage: a car far from the player is shelved by the tier system and stops
    // being simulated, and the Skydeck and the garage are both well inside the ACTIVE ring from here.
    const { player, camera } = sim.state;
    player.x = camera.x = fin.x0 - 120;
    player.y = camera.y = fin.y0 + 216;
    return { sim, garages, levels, barriers, stunts, fin, har, sky, ...sim.state };
}

// A parked, driverless car placed on a floor (the scripted driver sets its velocity every step)
function putCar(sim, type, x, y, level = 0, z = 0, angle = 0) {
    const c = sim.entities.createCar(type, x, y, angle, 'parked');
    sim.entities.addCar(c);
    c.driver = false;
    c.level = level;
    c.z = z;
    return c;
}

// Runs `c` through a list of points at `speed`, steering straight at the next one, sampling its floor and height every tick
function trace(sim, c, pts, speed = 140, maxTicks = 900) {
    const out = { levels: new Set([c.level]), airborne: false, maxDz: 0, reached: 0 };
    let zPrev = c.z;
    let i = 0;
    for (let t = 0; t < maxTicks && i < pts.length; t++) {
        const dx = pts[i].x - c.x;
        const dy = pts[i].y - c.y;
        if (Math.hypot(dx, dy) < 14) {
            i++;
            continue;
        }
        const a = Math.atan2(dy, dx);
        c.angle = a;
        c.vx = Math.cos(a) * speed;
        c.vy = Math.sin(a) * speed;
        sim.tick(1);
        out.levels.add(c.level);
        out.airborne ||= c.airborne;
        out.maxDz = Math.max(out.maxDz, Math.abs(c.z - zPrev));
        zPrev = c.z;
    }
    out.reached = i;
    return out;
}

const overlap = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

describe('garage layout', () => {
    it('builds the three structures, outside LANDMARKS, over the right lots', async () => {
        const { fin, har, sky, sim, garages } = await garageSim();
        expect(garages.GARAGES.map((g) => g.id)).toEqual(['financial', 'harbor', 'skydeck']);
        const lot = (id) => sim.city.LANDMARKS.parkingLots.find((l) => l.id === id).world;
        expect(fin).toMatchObject({ x0: lot('downtown-financial').x0, y0: lot('downtown-financial').y0, top: 2 });
        expect(har).toMatchObject({ x0: lot('harbor-yard').x0, y0: lot('harbor-yard').y0, top: 2 });
        expect(sky.top).toBe(1);
        expect(JSON.stringify(sim.city.LANDMARKS)).not.toContain('financial-garage');
        expect(garages.isGarageLot('downtown-financial')).toBe(true);
        expect(garages.isGarageLot('parkside-park')).toBe(false);
        expect(garages.isGarageLot(null)).toBe(false);
    });

    it('never overlaps two decks on the same level', async () => {
        const { levels } = await garageSim();
        const box = (d) => ({ x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 });
        for (let i = 0; i < levels.decks.length; i++)
            for (let j = i + 1; j < levels.decks.length; j++) {
                const a = levels.decks[i];
                const b = levels.decks[j];
                if (a.level === b.level) expect(overlap(box(a), box(b)), `${i} x ${j}`).toBe(false);
            }
    });

    it('joins every ramp end to the floor it connects (within a step)', async () => {
        const { fin, levels } = await garageSim();
        const { x0: ox, y0: oy } = fin;
        const z = (x, y, lv) => levels.deckZAt(ox + x, oy + y, lv);
        // R0: L1 at its west (top) end, the street at its east (foot)
        expect(z(231, 135, 1)).toBe(40);
        expect(z(233, 135, 1)).toBeCloseTo(40, 0);
        expect(z(431, 135, 1)).toBeLessThan(1);
        // R1: L1 at its foot, the roof at its top
        expect(z(109, 382, 1)).toBe(40);
        expect(z(111, 382, 2)).toBeCloseTo(40.4, 0);
        expect(z(329, 382, 2)).toBeCloseTo(79.6, 0);
        expect(z(331, 382, 2)).toBe(80);
        // kicker: the roof at its back, 92 at the lip
        expect(z(360, 41, 2)).toBe(80);
        expect(z(360, 1, 2)).toBeGreaterThan(91);
    });

    it('keeps the ramps, their walls and the pillars clear of every lot stall, wheel stop, booth and the mouth lane', async () => {
        const { fin, sim, levels, barriers } = await garageSim();
        const lot = sim.city.LANDMARKS.parkingLots.find((l) => l.id === 'downtown-financial');
        // R0 is the only ramp that meets the street floor (R1 floats above the south stalls with 29+ px of headroom)
        const ramps = levels.decks.filter((d) => d.garage === 'financial' && d.kind === 'ramp' && d.level === 1);
        expect(ramps).toHaveLength(1);
        const solids = [];
        for (const s of lot.stalls) solids.push({ x0: s.x - 32, x1: s.x + 32, y0: s.y - 34, y1: s.y + 34 });
        for (const b of barriers.allBarriers)
            if (
                b.level === 0 &&
                (b.kind === 'wheelstop' || b.kind === 'counter') &&
                b.x0 >= lot.world.x0 &&
                b.x1 <= lot.world.x1
            )
                solids.push({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 });
        expect(solids.length).toBeGreaterThan(6);
        for (const s of solids) for (const r of ramps) expect(overlap(s, r), JSON.stringify([s, r])).toBe(false);
        // street-floor walls: only the two under-ramp walls of R0, nothing in the lot's drive lane to the mouth
        const walls = barriers.allBarriers.filter(
            (b) =>
                b.level === 0 &&
                b.kind === 'parapet' &&
                b.x0 >= fin.x0 &&
                b.x1 <= fin.x1 &&
                b.y0 >= fin.y0 &&
                b.y1 <= fin.y1
        );
        expect(walls.length).toBeGreaterThan(0);
        for (const w of walls) {
            expect(w.x0).toBeGreaterThanOrEqual(fin.x0 + 232);
            expect(w.y0 >= fin.y0 + 90 && w.y1 <= fin.y0 + 190).toBe(true);
            for (const s of solids) expect(overlap(s, w)).toBe(false);
        }
        const laneX = lot.mouth.x;
        for (let y = lot.world.y0 + 280; y < lot.world.y1; y += 6)
            for (let dx = -30; dx <= 30; dx += 10)
                if (!lot.stalls.some((s) => Math.hypot(s.x - (laneX + dx), s.y - y) < 40))
                    expect(sim.river.lowBarrierAt(laneX + dx, y, 0, false, 0)).toBeNull();
    });

    it('mirrors the harbor garage: its ramp foot is on the west edge', async () => {
        const { har, levels } = await garageSim();
        expect(levels.deckZAt(har.x0 + 1, har.y0 + 135, 1)).toBeLessThan(1); // foot at the street
        expect(levels.deckZAt(har.x0 + 199, har.y0 + 135, 1)).toBeGreaterThan(39); // top meets L1
        expect(levels.deckZAt(har.x0 + 400, har.y0 + 135, 1)).toBe(40); // the L1 floor east of it
        expect(levels.decks.some((d) => d.garage === 'harbor' && d.kind === 'kicker')).toBe(false);
    });

    it('draws no random numbers and adds exactly four deck cars + five pickups, all on their own floor', async () => {
        const run = async (withGarages) => {
            const { sim, garages } = await garageSim();
            if (!withGarages)
                for (const g of garages.GARAGES) {
                    g.cars.length = 0;
                    g.pickups.length = 0;
                }
            sim.entities.populateWorld();
            return { sim, garages, rng: sim.rng.getState(), cars: sim.state.cars.length, pk: sim.state.pickups.length };
        };
        const bare = await run(false);
        const full = await run(true);
        expect(full.rng).toBe(bare.rng); // saved / restored around the deck cars; pickups carry fixed seeds
        expect(full.cars - bare.cars).toBe(4); // 2 per garage x 2 garages
        expect(full.pk - bare.pk).toBe(4); // roof armor + grenade stash, harbor roof health, the Skydeck bribe
        const { sim, garages } = full;
        const deckCars = sim.state.cars.filter((c) => c.level > 0);
        expect(deckCars).toHaveLength(4);
        expect(deckCars.map((c) => c.level).sort()).toEqual([1, 1, 2, 2]);
        for (const c of deckCars) {
            const s = sim.river.surfaceAt(c.x, c.y, c.level);
            expect(s.level).toBe(c.level);
            expect(s.z).toBe(c.z);
            expect(c.aiMode).toBe('parked');
        }
        for (const g of garages.GARAGES)
            for (const p of g.pickups) expect(sim.river.surfaceAt(p.x, p.y, p.level).z).toBe(p.z);
    });
});

describe('driving the garages', () => {
    it('drives mouth -> R0 -> L1 -> R1 -> roof, level by level, with no airborne frame and smooth heights', async () => {
        const { sim, fin } = await garageSim();
        const c = putCar(sim, 'hellcrab', fin.nav[0].x, fin.nav[0].y, 0, 0, Math.PI);
        const r = trace(sim, c, fin.nav, 150, 1400);
        expect(r.reached).toBe(fin.nav.length);
        expect([...r.levels].sort()).toEqual([0, 1, 2]);
        expect(r.airborne).toBe(false);
        expect(r.maxDz).toBeLessThan(4);
        expect(c.level).toBe(2);
        expect(c.z).toBeGreaterThan(79);
    });

    it('stops a car at a deck-edge parapet instead of letting it fall, and a street car at the ramp wall', async () => {
        const { sim, fin } = await garageSim();
        const up = putCar(sim, 'hellcrab', fin.x0 + 216, fin.y0 + 70, 1, 40);
        sim.tick(40, () => {
            up.vx = 0;
            up.vy = -300;
        });
        expect(up.airborne).toBe(false);
        expect(up.level).toBe(1);
        expect(up.y).toBeGreaterThan(fin.y0 + 5); // the north parapet held it

        const street = putCar(sim, 'hellcrab', fin.x0 + 330, fin.y0 + 220, 0, 0);
        sim.tick(60, () => {
            street.vx = 0;
            street.vy = -200;
        });
        expect(street.level).toBe(0);
        expect(street.y).toBeGreaterThan(fin.y0 + 175); // the under-ramp wall (R0's south side) stopped it
    });

    it('lets a street car into the R0 foot between the walls and takes it up', async () => {
        const { sim, fin } = await garageSim();
        const c = putCar(sim, 'hauler', fin.x0 + 470, fin.y0 + 140, 0, 0, Math.PI); // the widest rig in the fleet
        const r = trace(sim, c, [{ x: fin.x0 + 300, y: fin.y0 + 140 }], 140, 400);
        expect(r.reached).toBe(1);
        expect(c.level).toBe(1);
        expect(c.z).toBeGreaterThan(20);
    });

    it('keeps a walker on a deck off the ramp mid-slope and off the edge', async () => {
        const { sim, fin } = await garageSim();
        const { walkBlockedAt } = sim.city;
        expect(walkBlockedAt(fin.x0 + 300, fin.y0 + 60, 11, 1, 40)).toBe(false); // open L1 floor
        expect(walkBlockedAt(fin.x0 + 300, fin.y0 + 84, 11, 1, 40)).toBe(true); // R0's north rail
        expect(walkBlockedAt(fin.x0 + 216, fin.y0 + 4, 11, 1, 40)).toBe(true); // the L1 parapet
        expect(walkBlockedAt(fin.x0 + 300, fin.y0 + 135, 11, 1, 20)).toBe(false); // up the ramp
    });

    it('never lets ambient traffic or lot cars climb a ramp, but lets the law and the player', async () => {
        const { sim, fin, stunts } = await garageSim();
        const foot = (aiMode) => {
            const c = putCar(sim, 'hellcrab', fin.x0 + 425, fin.y0 + 140, 0, 0, Math.PI);
            c.aiMode = aiMode;
            stunts.updateCarVertical(c, DT);
            return c.level;
        };
        for (const m of ['traffic', 'parking', 'unparking']) expect(foot(m)).toBe(0);
        for (const m of ['police', 'parked']) expect(foot(m)).toBe(1);
    });

    it('keeps the garages out of the ambient park / unpark life', async () => {
        const { sim } = await garageSim({ populate: true });
        const parking = await import('../src/sim/parking.js');
        const lotCar = sim.state.cars.find((c) => c.parkLotId === 'downtown-financial');
        const deckCar = sim.state.cars.find((c) => c.level === 2);
        const other = sim.state.cars.find((c) => c.parkLotId === 'parkside-park');
        for (const c of [lotCar, deckCar, other]) {
            c.parkCooldown = 0;
            c.burnT = 0;
        }
        expect(parking.canPedClaimCar(lotCar)).toBe(false);
        expect(parking.canPedClaimCar(deckCar)).toBe(false);
        expect(parking.canPedClaimCar(other)).toBe(true);
    });

    it('collects a deck pickup only from its own floor', async () => {
        const { sim, player, pickups } = await garageSim({ populate: true });
        const pk = pickups.find((p) => p.level === 2 && p.kind === 'armor');
        expect(pk).toBeTruthy();
        player.armor = 25;
        player.x = pk.x;
        player.y = pk.y;
        player.level = 0;
        player.z = 0;
        sim.tick(4);
        expect(player.armor).toBe(25); // standing on the street under the roof
        player.level = 2;
        player.z = 80;
        sim.tick(4);
        expect(player.armor).toBe(100);
    });

    it('brings a shelved roof car back up on the roof', async () => {
        const { sim, garages, player, camera, cars } = await garageSim({ populate: true });
        const har = garages.garageById('harbor');
        const gc = har.cars.find((c) => c.level === 2);
        player.x = camera.x = 600;
        player.y = camera.y = 600;
        sim.tick(60);
        expect(cars.some((c) => c.level === 2 && Math.hypot(c.x - gc.x, c.y - gc.y) < 2)).toBe(false); // shelved
        player.x = camera.x = gc.x - 1000; // inside the active ring, but the car itself is off screen (it never wakes in view)
        player.y = camera.y = gc.y;
        let back;
        for (let i = 0; i < 40 && !back; i++) {
            sim.tick(30); // rehydration is metered: a handful of cars per scan
            back = cars.find((c) => c.level === 2 && Math.hypot(c.x - gc.x, c.y - gc.y) < 2);
        }
        expect(back).toBeTruthy();
        expect(back.z).toBe(80);
    });
});

describe('finding the entrance', () => {
    it('gives each garage an entrance on its R0 foot and avenue signs that point at it, standing on open ground', async () => {
        const { sim, garages, fin, har, sky } = await garageSim();
        for (const g of [fin, har]) {
            expect(g.entry).toBeTruthy();
            expect(g.entry.dx).toBe(g === fin ? -1 : 1); // downtown opens east, the mirrored harbor garage west
            expect(g.entry.y1 - g.entry.y0).toBe(100);
            const mine = garages.GARAGE_SIGNS.filter((sg) => sg.garage === g.id);
            expect(mine).toHaveLength(5);
            for (const sg of mine) {
                expect(sim.city.isSolidAt(sg.x, sg.y, 10), `${sg.x},${sg.y}`).toBe(false);
                if (Math.abs(Math.cos(sg.angle)) < 0.01) {
                    // an avenue sign: stepping the way its arrow points closes the gap to the entrance
                    const here = Math.hypot(g.entry.x - sg.x, g.entry.y - sg.y);
                    const step = 40;
                    const ahead = Math.hypot(
                        g.entry.x - (sg.x + Math.cos(sg.angle) * step),
                        g.entry.y - (sg.y + Math.sin(sg.angle) * step)
                    );
                    expect(ahead).toBeLessThan(here);
                } else expect(Math.sign(Math.cos(sg.angle))).toBe(g.entry.dx); // the one beside the opening points in
            }
        }
        const skySign = garages.GARAGE_SIGNS.find((sg) => sg.garage === 'skydeck');
        expect(sim.city.isSolidAt(skySign.x, skySign.y, 10)).toBe(false);
        expect(skySign.x).toBeLessThan(sky.x1);
    });
});

describe('getting back down', () => {
    for (const id of ['financial', 'harbor']) {
        it(`drives ${id}: roof -> R1 -> L1 -> R0 -> street, level by level, never stuck`, async () => {
            const t = await garageSim({ populate: true });
            const g = t.garages.garageById(id);
            const route = [...g.nav].reverse();
            const c = putCar(t.sim, 'hellcrab', route[0].x, route[0].y, 2, 80, Math.PI);
            t.player.x = t.camera.x = g.x0 - 120;
            t.player.y = t.camera.y = g.y0 + 216;
            const r = trace(t.sim, c, route, 150, 1600);
            expect(r.reached).toBe(route.length);
            expect([...r.levels].sort()).toEqual([0, 1, 2]);
            expect(r.airborne).toBe(false);
            expect(c.level).toBe(0);
            expect(c.z).toBeLessThan(2);
        });

        it(`${id}: every open cell of L1 and the roof can reach the street (and back), at car size`, async () => {
            const { sim, garages, levels } = await garageSim();
            const g = garages.garageById(id);
            const { blockerAt } = sim.city;
            const STEP = 12;
            const R = 16;
            const key = (cx, cy, lv) => (lv * 4096 + cy) * 4096 + cx;
            const cells = new Map(); // key -> { x, y, lv, z }
            const open = []; // every drivable cell on a stacked level
            for (let y = g.y0; y < g.y1; y += STEP)
                for (let x = g.x0; x < g.x1; x += STEP) {
                    for (const lv of [1, 2]) {
                        const s = sim.river.surfaceAt(x, y, lv);
                        if (s.level !== lv) continue;
                        // fully on the deck (every hull corner), not hanging over its edge
                        const on = [-R, R].every((dx) =>
                            [-R, R].every((dy) => levels.deckZAt(x + dx, y + dy, lv) >= 0)
                        );
                        // and not inside a rail: a barrier thinner than the hull slips between the four corner probes
                        const clear = [
                            [0, 0],
                            [R, 0],
                            [-R, 0],
                            [0, R],
                            [0, -R]
                        ].every(([dx, dy]) => !sim.river.lowBarrierAt(x + dx, y + dy, s.z, false, lv));
                        // and a spot a car would actually stand on at that level (the first metres of a ramp over L1 are the ramp)
                        const stands = sim.river.groundSurfaceAt(x, y, lv, s.z).level === lv;
                        if (on && clear && stands && !blockerAt(x, y, R, s.z, lv)) open.push({ x, y, lv });
                    }
                }
            expect(open.length).toBeGreaterThan(100);
            // breadth-first drive from `start` over the real surface / collision rules
            const reach = (start) => {
                const seen = new Set([key(Math.round(start.x / STEP), Math.round(start.y / STEP), start.lv)]);
                const q = [{ ...start, z: sim.river.groundSurfaceAt(start.x, start.y, start.lv, start.z).z }];
                while (q.length) {
                    const c = q.pop();
                    for (const [dx, dy] of [
                        [STEP, 0],
                        [-STEP, 0],
                        [0, STEP],
                        [0, -STEP]
                    ]) {
                        const x = c.x + dx;
                        const y = c.y + dy;
                        if (x < g.x0 - 160 || x > g.x1 + 160 || y < g.y0 - 160 || y > g.y1 + 160) continue;
                        const s = sim.river.groundSurfaceAt(x, y, c.lv, c.z);
                        if (s.water || Math.abs(s.z - c.z) > 8) continue; // a drop is a fall, not a drive
                        const lv = s.level;
                        const z = s.z;
                        if (blockerAt(x, y, R, z, lv)) continue;
                        const k = key(Math.round(x / STEP), Math.round(y / STEP), lv);
                        if (seen.has(k)) continue;
                        seen.add(k);
                        q.push({ x, y, lv, z });
                    }
                }
                return seen;
            };
            const at = (n) => ({
                x: Math.round(n.x / STEP) * STEP,
                y: Math.round(n.y / STEP) * STEP,
                lv: n.level,
                z: n.level === 2 ? 80 : n.level === 1 ? 40 : 0
            });
            const fromStreet = reach(at(g.nav[0]));
            const fromRoof = reach(at(g.nav[g.nav.length - 1]));
            const k = (c) => key(Math.round(c.x / STEP), Math.round(c.y / STEP), c.lv);
            // up: the street reaches every L1 / roof cell; down: from the roof the street is reachable again
            const lost = open.filter((c) => !fromStreet.has(k(c)));
            expect(lost.slice(0, 5), `${lost.length} cells not reachable from the street`).toEqual([]);
            expect(fromRoof.has(k(at(g.nav[0])))).toBe(true);
            const stuck = open.filter((c) => !fromRoof.has(k(c)));
            expect(stuck.slice(0, 5), `${stuck.length} cells you could not drive back down from`).toEqual([]);
            cells.clear();
        });
    }
});

describe('cutaway: slab fade per viewer level', () => {
    it('fades only the slabs above the viewer, and only from inside the garage', async () => {
        const { garages } = await garageSim();
        const { slabAlpha } = garages;
        // viewer under the decks (level 0): L1 and L2 both see-through
        expect([slabAlpha(1, 0, true), slabAlpha(2, 0, true)]).toEqual([0.25, 0.25]);
        // viewer on L1: the roof is see-through, L1 itself solid
        expect([slabAlpha(1, 1, true), slabAlpha(2, 1, true)]).toEqual([1, 0.25]);
        // viewer on the roof: everything solid
        expect([slabAlpha(1, 2, true), slabAlpha(2, 2, true)]).toEqual([1, 1]);
        // outside the footprint nothing fades, whatever the level
        for (const lv of [0, 1, 2]) expect([slabAlpha(1, lv, false), slabAlpha(2, lv, false)]).toEqual([1, 1]);
    });
});

describe('waypoint navigation for the law', () => {
    // Walks a point body along whatever the chain asks for, teleporting between waypoints
    function walk(garages, body, tlevel, px, py, max = 40) {
        const visited = [];
        for (let t = 0; t < max; t++) {
            const n = garages.garageNav(body, tlevel, px, py, t);
            if (!n) break;
            visited.push(n);
            body.x = n.x;
            body.y = n.y;
            body.level = n.level;
        }
        return visited;
    }

    it('climbs the whole chain in order, then hands over to direct pursuit', async () => {
        const { garages, fin } = await garageSim();
        const body = { x: fin.nav[0].x + 200, y: fin.nav[0].y, level: 0 };
        const v = walk(garages, body, 2, fin.x0 + 216, fin.y0 + 200);
        expect(v.map((n) => fin.nav.indexOf(n))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(garages.garageNav(body, 2, fin.x0 + 216, fin.y0 + 200, 99)).toBeNull();
    });

    it('stops the chain early for a target on L1: past R0, never via R1', async () => {
        const { garages, fin } = await garageSim();
        const body = { x: fin.nav[0].x + 200, y: fin.nav[0].y, level: 0 };
        const v = walk(garages, body, 1, fin.x0 + 100, fin.y0 + 150);
        expect(v.map((n) => fin.nav.indexOf(n))).toEqual([0, 1, 2]);
    });

    it('comes down by the reverse chain, handing over once on the target floor', async () => {
        const { garages, fin } = await garageSim();
        const last = fin.nav.length - 1;
        const body = { x: fin.nav[last].x, y: fin.nav[last].y, level: 2 };
        const v = walk(garages, body, 0, fin.nav[0].x + 100, fin.nav[0].y);
        expect(v.map((n) => fin.nav.indexOf(n))).toEqual([6, 5, 4, 3, 2, 1, 0]);
        const onL1 = { x: fin.nav[3].x, y: fin.nav[3].y, level: 1 };
        const v1 = walk(garages, onL1, 0, fin.nav[0].x + 100, fin.nav[0].y);
        expect(v1.map((n) => fin.nav.indexOf(n))).toEqual([2, 1, 0]);
    });

    it('skips a waypoint a wedged body cannot reach instead of circling it', async () => {
        const { garages, fin } = await garageSim();
        const body = { x: fin.nav[0].x + 200, y: fin.nav[0].y, level: 0 };
        const ask = (t) => garages.garageNav(body, 2, fin.x0 + 216, fin.y0 + 200, t);
        for (let t = 0; t <= 5; t++) expect(ask(t)).toBe(fin.nav[0]); // asked every second, never reaching it
        expect(ask(6)).toBe(fin.nav[1]); // 6 s on one waypoint: skipped, not circled
    });

    it('is a no-op away from the garages, on the same floor, and for targets above the structure', async () => {
        const { garages, fin, sky } = await garageSim();
        const far = { x: 600, y: 600, level: 0 };
        expect(garages.garageNav(far, 2, 600, 700, 0)).toBeNull();
        const same = { x: fin.x0 + 100, y: fin.y0 + 100, level: 1 };
        expect(garages.garageNav(same, 1, same.x, same.y, 0)).toBeNull();
        const body = { x: sky.x0, y: sky.y0 - 200, level: 0 };
        expect(garages.garageNav(body, 2, sky.x0 + 100, sky.y0 + 100, 0)).toBeNull(); // the skydeck has no floor 2
    });

    it('a police cruiser climbs both ramps to a player on the roof and never wedges', async () => {
        const { sim, fin, player, heat } = await garageSim({ populate: false });
        player.wanted = 2;
        player.x = fin.x0 + 216;
        player.y = fin.y0 + 220;
        player.level = 2;
        player.z = 80;
        const c = putCar(sim, 'blitz', fin.nav[0].x + 100, fin.nav[0].y, 0, 0, Math.PI);
        c.aiMode = 'police';
        c.pursuit = true;
        c.driver = true;
        let top = 0;
        let closest = Infinity;
        const seen = new Set();
        sim.tick(1500, () => {
            player.wanted = 2;
            top = Math.max(top, c.level);
            seen.add(c.level);
            if (c.level === 2) closest = Math.min(closest, Math.hypot(c.x - player.x, c.y - player.y));
        });
        expect(top).toBe(2);
        expect([...seen].sort()).toEqual([0, 1, 2]); // up R0, then R1, never skipping a floor
        expect(closest).toBeLessThan(120); // and it reached the player on the roof
        expect(heat).toBeTruthy();
    });

    it('a beat cop climbs to a player on the roof on foot, and holds fire until he is on the same floor', async () => {
        const { sim, fin, player, peds } = await garageSim({ populate: false });
        player.x = fin.x0 + 216;
        player.y = fin.y0 + 220;
        player.level = 2;
        player.z = 80;
        player.wanted = 3;
        const cop = sim.entities.spawnLawPed('cop', fin.nav[0].x + 60, fin.nav[0].y, 0);
        let top = 0;
        let shotsBelow = 0;
        const bullets = sim.state.bullets;
        sim.tick(1500, () => {
            player.wanted = 3;
            player.hp = 100;
            cop.provoked = true;
            if (cop.level < 2) shotsBelow += bullets.length;
            top = Math.max(top, cop.level);
        });
        expect(peds).toContain(cop);
        expect(top).toBe(2);
        expect(shotsBelow).toBe(0);
    });
});

describe('rooftop kicker and the Plaza Skydeck', () => {
    // A car on the roof run-up, aimed at the kicker at `speed` px/s, flown until it lands; the player is at the wheel
    async function fly(speed) {
        const t = await garageSim();
        const { sim, fin, player } = t;
        const c = putCar(sim, 'hellcrab', fin.x0 + 360, fin.y0 + 110, 2, 80, -Math.PI / 2);
        c.driver = true;
        player.inCar = c;
        player.x = c.x;
        player.y = c.y;
        player.level = 2;
        const score0 = player.score;
        let launched = null;
        let landing = null;
        sim.tick(300, () => {
            if (landing) return; // after the landing the car is left to roll
            if (!c.airborne && !launched) {
                c.vx = 0;
                c.vy = -speed;
                c.angle = -Math.PI / 2;
            }
            if (c.airborne && !launched) launched = { vz: c.vz, jump: { ...c.jump }, level: c.level };
            else if (launched && !c.airborne) landing = { x: c.x, y: c.y, z: c.z, level: c.level };
        });
        return { ...t, c, launched, landing, gained: player.score - score0 };
    }

    it('launches off the kicker lip with an upward kick and the deck-jump record', async () => {
        const { launched } = await fly(300);
        expect(launched).toBeTruthy();
        expect(launched.vz).toBeGreaterThan(100);
        expect(launched.level).toBe(2); // held through the flight
        expect(launched.jump.fromDeck).toBe(true);
        expect(launched.jump.fromRamp).toBe(true);
        expect(launched.jump.garage).toBe('financial');
        expect(launched.jump.sz).toBeGreaterThan(90);
    });

    it('a mid-speed run lands on the Skydeck and pays ROOF-TO-ROOF!', async () => {
        const { landing, sky, gained } = await fly(300);
        expect(landing.level).toBe(1);
        expect(landing.z).toBe(48);
        expect(landing.x).toBeGreaterThan(sky.x0);
        expect(landing.y).toBeGreaterThan(sky.y0);
        expect(landing.y).toBeLessThan(sky.y1);
        expect(gained).toBeGreaterThanOrEqual(6000);
    });

    it('a slow run drops into the avenue short of the Skydeck, and a flat-out run clears it onto the plaza', async () => {
        const slow = await fly(200); // under the 220 px/s launch gate: rolls off the lip with no kick
        expect(slow.landing.level).toBe(0);
        expect(slow.landing.y).toBeGreaterThan(slow.sky.y1 - 5); // still south of the skydeck
        expect(slow.gained).toBeLessThan(6000);
        const fast = await fly(520);
        expect(fast.landing.level).toBe(0);
        expect(fast.landing.y).toBeLessThan(fast.sky.y0); // sailed over it
        expect(fast.sim.city.isSolidAt(fast.landing.x, fast.landing.y, 12)).toBe(false);
        // a ROOFTOP JUMP!: paid in 100s, between 500 and 4000, never the river's 5000
        expect(fast.gained).toBeGreaterThanOrEqual(500);
        expect(fast.gained).toBeLessThanOrEqual(4000);
        expect(fast.gained % 100).toBe(0);
    });

    it('a car flying low into the Skydeck meets its south parapet or slab face, not its floor', async () => {
        const { sim, sky } = await garageSim();
        const x = sky.x0 + 216;
        const parapet = putCar(sim, 'hellcrab', x, sky.y1 + 22, 2, 56);
        parapet.airborne = true;
        parapet.vz = 0;
        sim.tick(8, () => {
            parapet.vx = 0;
            parapet.vy = -200;
        });
        expect(parapet.y).toBeGreaterThan(sky.y1 + 6); // bounced off the rail at z 56 < 60, still above the deck
        const face = putCar(sim, 'hellcrab', x + 60, sky.y1 + 30, 2, 20);
        face.airborne = true;
        face.vz = 0;
        const hp0 = face.hp;
        sim.tick(14, () => {
            face.vx = 0;
            face.vy = -300;
        });
        expect(face.y).toBeGreaterThan(sky.y1 - 4); // the slab face turned it round
        expect(face.hp).toBeLessThan(hp0);
    });

    it('rolls a deck landing that ends inside a building back out onto open ground', async () => {
        const { sim, stunts } = await garageSim();
        const T = sim.config.TILE;
        let solid = null;
        for (let ty = 4; ty < 56 && !solid; ty++)
            for (let tx = 4; tx < 56 && !solid; tx++) {
                const wx = (tx + 0.5) * T;
                const wy = (ty + 0.5) * T;
                if (
                    sim.city.isSolidAt(wx, wy, 10) &&
                    sim.city.isSolidAt(wx + 60, wy, 10) &&
                    !sim.city.isSolidAt(wx - 130, wy, 10)
                )
                    solid = { wx, wy };
            }
        expect(solid).not.toBeNull();
        const c = putCar(sim, 'hellcrab', solid.wx + 20, solid.wy, 2, 0.4);
        c.airborne = true;
        c.vz = -200;
        c.vx = 200;
        c.vy = 0;
        c.jump = {
            sx: c.x - 300,
            sy: c.y,
            maxH: 90,
            rot: 0,
            fromRamp: true,
            fromDeck: true,
            sz: 92,
            garage: 'financial'
        };
        const hp0 = c.hp;
        stunts.updateCarVertical(c, DT);
        expect(c.airborne).toBe(false);
        expect(sim.city.isSolidAt(c.x, c.y, Math.min(c.spec.w, c.spec.l) * 0.5)).toBe(false);
        expect(c.hp).toBeLessThan(hp0);
    });

    it('keeps the Skydeck ramp and its foot clear of walls, buildings, fixtures and anchors', async () => {
        const { sim, sky, levels, barriers } = await garageSim({ populate: true });
        const ramp = levels.decks.find((d) => d.garage === 'skydeck' && d.kind === 'ramp');
        expect([ramp.x0, ramp.y0, ramp.x1, ramp.y1]).toEqual([2395, 2160, 2485, 2304]);
        expect([ramp.z0, ramp.z1]).toEqual([0, 48]);
        // open pavement from 40 px north of the foot to the deck, wall to wall of the corridor
        for (let y = ramp.y0 - 40; y <= ramp.y1; y += 12)
            for (let x = ramp.x0 + 12; x <= ramp.x1 - 12; x += 12) {
                expect(sim.city.isSolidAt(x, y, 12), `${x},${y}`).toBe(false);
                expect(sim.river.lowBarrierAt(x, y, 0, false, 0), `${x},${y}`).toBeNull();
            }
        // the only street-floor barriers around it are its own two under-ramp walls
        const near = barriers.allBarriers.filter(
            (b) => b.level === 0 && b.x1 > ramp.x0 - 60 && b.x0 < ramp.x1 + 60 && b.y1 > ramp.y0 - 80 && b.y0 < sky.y1
        );
        expect(near.map((b) => b.kind)).toEqual(['parapet', 'parapet']);
        // no payphone, pickup, anchor or stash lies on the ramp, the deck or the walls
        const zone = { x0: sky.x0 - 20, y0: ramp.y0 - 60, x1: sky.x1 + 20, y1: sky.y1 + 20 };
        const pts = [
            ...sim.state.payphones,
            ...sim.city.LANDMARKS.pickups,
            ...sim.city.LANDMARKS.keepClear,
            sim.city.LANDMARKS.missions.boss
        ];
        for (const p of pts)
            expect(p.x >= zone.x0 && p.x < zone.x1 && p.y >= zone.y0 && p.y < zone.y1, JSON.stringify(p)).toBe(false);
        expect(
            sim.state.foliage.filter((f) => f.x >= zone.x0 && f.x < zone.x1 && f.y >= zone.y0 && f.y < zone.y1)
        ).toHaveLength(0);
    });

    it('drives a street car up the Skydeck ramp, and walls it off from the side', async () => {
        const { sim, sky } = await garageSim();
        const cx = 2440;
        const c = putCar(sim, 'hauler', cx, sky.y0 - 200, 0, 0, Math.PI / 2);
        const r = trace(sim, c, [{ x: cx, y: sky.y0 + 100 }], 140, 500);
        expect(r.reached).toBe(1);
        expect(c.level).toBe(1);
        expect(c.z).toBe(48);
        expect(r.airborne).toBe(false);
        const side = putCar(sim, 'hellcrab', 2340, sky.y0 - 80, 0, 0);
        sim.tick(60, () => {
            side.vx = 160;
            side.vy = 0;
        });
        expect(side.x).toBeLessThan(2395); // stopped by the under-ramp wall
        expect(side.level).toBe(0);
    });
});
