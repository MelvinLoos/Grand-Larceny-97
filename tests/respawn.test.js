import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

// Hospitals and police precincts (PR 13a): anchors, nearest-anchor respawn, fees, weapons, impound.
const near = (a, b, eps = 0.5) => Math.abs(a - b) < eps;

async function open() {
    return boot(1997);
}

const hospitalAt = (sim, x, y) => sim.city.LANDMARKS.hospitals.find((h) => near(h.x, x) && near(h.y, y));
const precinctAt = (sim, x, y) => sim.city.LANDMARKS.precincts.find((p) => near(p.x, x) && near(p.y, y));

describe('hospital & precinct compounds', () => {
    it('has one of each on every river bank, with standable anchors', async () => {
        const sim = await open();
        const { LANDMARKS } = sim.city;
        const anchors = await import('../src/world/anchors.js');
        const { BF, buildings } = await import('../src/world/buildings.js');
        const { RIVER } = sim.river;
        expect(LANDMARKS.hospitals).toHaveLength(2);
        expect(LANDMARKS.precincts).toHaveLength(2);
        const west = (p) => p.x < RIVER.x0 * 144;
        const east = (p) => p.x > (RIVER.x1 + 1) * 144;
        for (const list of [LANDMARKS.hospitals, LANDMARKS.precincts]) {
            expect(list.filter(west)).toHaveLength(1);
            expect(list.filter(east)).toHaveLength(1);
        }
        const counts = { wasted: 0, busted: 0, slots: 0 };
        for (let i = 0; i < anchors.anchors.count; i++) {
            const kind = anchors.anchors.kind[i];
            if (kind === anchors.AK.RESPAWN) {
                expect(sim.city.isSolidAt(anchors.anchors.x[i], anchors.anchors.y[i], 11)).toBe(false);
                const flag = anchors.anchors.arg[i];
                expect(buildings.flags[anchors.anchors.owner[i]] & flag).toBe(flag);
                if (flag === BF.RESPAWN_WASTED) counts.wasted++;
                else if (flag === BF.RESPAWN_BUSTED) counts.busted++;
            } else if (kind === anchors.AK.IMPOUND_SLOT) counts.slots++;
        }
        expect(counts).toEqual({ wasted: 2, busted: 2, slots: 2 });
        expect(LANDMARKS.lotCars.filter((c) => c.type === 'police')).toHaveLength(2);
        expect(LANDMARKS.lotCars.filter((c) => c.type === 'ambulance')).toHaveLength(2);
        expect(LANDMARKS.pickups.filter((p) => p.kind === 'health').length).toBeGreaterThanOrEqual(2);
    });

    it('stamps each wing as its own registry row and opens the rest of the block', async () => {
        const sim = await open();
        const { buildings, BK, BF } = await import('../src/world/buildings.js');
        const heights = { hospital: [0.42, 0.16], precinct: [0.34, 0.18] };
        for (const place of [...sim.city.LANDMARKS.hospitals, ...sim.city.LANDMARKS.precincts]) {
            const want = place.kind === 'hospital' ? BK.HOSPITAL : BK.PRECINCT;
            expect(place.wings).toHaveLength(2);
            // wing 0 is the tall 1x2 slab, wing 1 the low 1x1 wing tucked into its north-east corner
            expect(place.wings.map((w) => w.tw * w.th)).toEqual([2, 1]);
            place.wings.forEach((w, i) => {
                for (let j = 0; j < w.th; j++)
                    for (let k = 0; k < w.tw; k++) {
                        const tx = w.tx + k;
                        const ty = w.ty + j;
                        expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BLDG);
                        const meta = sim.state.bldgMeta[ty][tx];
                        expect(meta.kind).toBe(place.kind);
                        expect(meta.compound).toEqual({ tx: w.tx, ty: w.ty }); // its own wing origin
                        expect(meta.h).toBe(heights[place.kind][i]);
                        expect(meta.rect).toEqual(w.rect);
                        // render-only plate: no fp, so the tile stays solid and the walk graph never grows here
                        expect(meta.fp).toBeUndefined();
                    }
            });
            // the one tile the L leaves out is a drive-in slab, never a building
            expect(sim.state.mapGrid[place.open.ty][place.open.tx]).toBe(sim.config.T_BAY);
            for (const a of place.apron) expect(sim.state.mapGrid[a.ty][a.tx]).not.toBe(sim.config.T_BLDG);
            expect(buildings.kind[place.row]).toBe(want);
            const respawnFlag = place.kind === 'hospital' ? BF.RESPAWN_WASTED : BF.RESPAWN_BUSTED;
            expect(buildings.flags[place.row] & respawnFlag).toBe(respawnFlag);
            expect(buildings.anchorCount[place.row]).toBeGreaterThan(0);
        }
    });
});

describe('impound yard, fences and the pedestrian wicket', () => {
    const T = 144;
    // The widest / longest car the impound accepts (impoundableVehicle rejects police, emergency and tanks)
    const widest = (sim) => sim.config.CAR_TYPES.hauler;
    const boxOf = (x, y, spec) => ({ x0: x - spec.w / 2, y0: y - spec.l / 2, x1: x + spec.w / 2, y1: y + spec.l / 2 });
    const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

    it('parks the impounded car clear of every fence, facing a gate it can smash out of', async () => {
        const sim = await open();
        const anchors = await import('../src/world/anchors.js');
        const { allBarriers } = await import('../src/world/barriers.js');
        const spec = widest(sim);
        for (const precinct of sim.city.LANDMARKS.precincts) {
            const slot = anchors.anchorOfOwner(anchors.AK.IMPOUND_SLOT, precinct.row);
            expect(slot).toBeTruthy();
            const box = boxOf(slot.x, slot.y, spec);
            const rad = spec.w * 0.52; // the collision square the car physics samples
            for (const b of allBarriers) {
                expect([precinct.name, b.kind, overlaps(box, b)]).toEqual([precinct.name, b.kind, false]);
                expect(overlaps(box, { x0: b.x0 - rad, y0: b.y0 - rad, x1: b.x1 + rad, y1: b.y1 + rad })).toBe(false);
            }
            const x0 = precinct.rect.x0 * T;
            const y0 = precinct.rect.y0 * T;
            const gates = allBarriers.filter(
                (b) => b.kind === 'gate' && b.x0 >= x0 && b.x1 <= x0 + 3 * T && b.y0 >= y0 && b.y1 <= y0 + 3 * T
            );
            expect(gates).toHaveLength(2);
            for (const g of gates) {
                expect(g.breakable).toBe(true);
                expect(g.broken).toBe(false);
            }
            // the straight-line run-up from the slot to the gate arm must beat the 140 px/s break threshold
            const runUp = Math.min(...gates.map((g) => g.y0)) - slot.y - rad;
            expect(runUp).toBeGreaterThan((140 * 140) / (2 * spec.accel));
        }
    });

    it('smashes and heals both gate halves together, marking both tiles for a re-bake', async () => {
        const sim = await open();
        const { allBarriers, barrierDirty } = await import('../src/world/barriers.js');
        // one precinct's drive-out mouth: two halves filed under two tiles (PR 16 adds berth + bascule arms too)
        const precinct = sim.city.LANDMARKS.precincts[0];
        const x0 = precinct.rect.x0 * T;
        const y0 = precinct.rect.y0 * T;
        const gates = allBarriers.filter(
            (b) => b.kind === 'gate' && b.x0 >= x0 && b.x1 <= x0 + 3 * T && b.y0 >= y0 && b.y1 <= y0 + 3 * T
        );
        expect(gates.length).toBe(2); // one mouth, two halves
        const [a, b] = gates;
        expect(a.tx === b.tx && a.ty === b.ty).toBe(false); // one half per tile
        const version = barrierDirty.version;
        a.broken = true;
        expect(a.broken).toBe(true);
        expect(b.broken).toBe(true);
        expect(barrierDirty.version).toBe(version + 2);
        expect(sim.river.lowBarrierAt((a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2, 0, false)).toBeNull();
        b.broken = false;
        expect(a.broken).toBe(false);
        expect(b.broken).toBe(false);
    });

    it('fences walkers out of the yard, but the wicket lets them in on foot', async () => {
        const sim = await open();
        const { allBarriers } = await import('../src/world/barriers.js');
        const fence = allBarriers.find((b) => b.kind === 'fence' && !b.climb);
        const fx = (fence.x0 + fence.x1) / 2;
        const fy = (fence.y0 + fence.y1) / 2;
        expect(sim.river.lowBarrierAt(fx, fy, 0, false)).toBe(fence); // a car is stopped
        expect(sim.river.lowBarrierAt(fx, fy, 0, true)).toBe(fence); // and so is a walker: no phasing through
        const wicket = allBarriers.find((b) => b.kind === 'fence' && b.climb);
        const wx = (wicket.x0 + wicket.x1) / 2;
        const wy = (wicket.y0 + wicket.y1) / 2;
        expect(wicket.breakable).toBe(false);
        expect(sim.river.lowBarrierAt(wx, wy, 0, true)).toBeNull(); // on foot: through the wicket
        expect(sim.river.lowBarrierAt(wx, wy, 0, false)).toBe(wicket); // cars: never
    });

    it('keeps the whole impound yard off the pedestrian grid', async () => {
        const sim = await open();
        const { walkNodeAt } = await import('../src/world/roadgraph.js');
        for (const precinct of sim.city.LANDMARKS.precincts)
            for (let ty = precinct.ty + 1; ty <= precinct.ty + 2; ty++)
                for (let tx = precinct.tx + 1; tx <= precinct.tx + 2; tx++) {
                    expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BAY);
                    expect(sim.city.isSidewalkAt((tx + 0.5) * T, (ty + 0.5) * T)).toBe(false);
                    expect(walkNodeAt[ty * MAP_SIZE + tx]).toBe(-1);
                }
    });

    it('lets the player walk from the precinct doorstep to the impounded car through the wicket', async () => {
        const sim = await open();
        const anchors = await import('../src/world/anchors.js');
        for (const precinct of sim.city.LANDMARKS.precincts) {
            const slot = anchors.anchorOfOwner(anchors.AK.IMPOUND_SLOT, precinct.row);
            const from = precinct.respawn;
            for (let k = 0; k <= 20; k++) {
                const x = from.x + ((slot.x - from.x) * k) / 20;
                const y = from.y + ((slot.y - from.y) * k) / 20;
                expect([precinct.name, sim.city.walkBlockedAt(x, y, 11)]).toEqual([precinct.name, false]);
            }
        }
    });

    it('leaves every compound anchor standable and clear of barriers', async () => {
        const sim = await open();
        const anchors = await import('../src/world/anchors.js');
        const { allBarriers } = await import('../src/world/barriers.js');
        const lots = sim.city.LANDMARKS.compoundLots;
        const onLot = (x, y) =>
            lots.some((r) => x >= r.x0 * T && x < (r.x1 + 1) * T && y >= r.y0 * T && y < (r.y1 + 1) * T);
        const disc = { x0: -11, y0: -11, x1: 11, y1: 11 };
        let seen = 0;
        for (let i = 0; i < anchors.anchors.count; i++) {
            const kind = anchors.anchors.kind[i];
            if (kind !== anchors.AK.PARKED_CAR && kind !== anchors.AK.IMPOUND_SLOT && kind !== anchors.AK.PICKUP_SPAWN)
                continue;
            const x = anchors.anchors.x[i];
            const y = anchors.anchors.y[i];
            if (!onLot(x, y)) continue;
            seen++;
            expect(sim.city.isSolidAt(x, y, 11)).toBe(false);
            const player = { x0: x + disc.x0, y0: y + disc.y0, x1: x + disc.x1, y1: y + disc.y1 };
            for (const b of allBarriers)
                expect([anchors.anchors.owner[i], b.kind, overlaps(player, b)]).toEqual([
                    anchors.anchors.owner[i],
                    b.kind,
                    false
                ]);
        }
        expect(seen).toBe(8); // per precinct: impound slot + cruiser; per hospital: ambulance + health pickup
    });

    it('drives an impounded hauler straight out through the gate onto the avenue', async () => {
        const sim = await open();
        const anchors = await import('../src/world/anchors.js');
        const { allBarriers } = await import('../src/world/barriers.js');
        const { player, keys, cars } = sim.state;
        const [precinct] = sim.city.LANDMARKS.precincts;
        const slot = anchors.anchorOfOwner(anchors.AK.IMPOUND_SLOT, precinct.row);
        const x0 = precinct.rect.x0 * T;
        const y0 = precinct.rect.y0 * T;
        const gates = allBarriers.filter(
            (b) => b.kind === 'gate' && b.x0 >= x0 && b.x1 <= x0 + 3 * T && b.y0 >= y0 && b.y1 <= y0 + 3 * T
        );
        const car = sim.entities.createCar('hauler', slot.x, slot.y, Math.PI * 0.5, 'parked');
        sim.entities.addCar(car);
        car.impounded = true;
        // enter it the way the game does, which releases the clamp
        player.x = slot.x + 40;
        player.y = slot.y;
        sim.combat.toggleEnterExitVehicle();
        expect(player.inCar).toBe(car);
        expect(car.impounded).toBe(false);
        keys.KeyW = true;
        sim.tick(110);
        keys.KeyW = false;
        expect(cars).toContain(car);
        expect(gates.every((g) => g.broken)).toBe(true); // both halves went down together
        expect(car.y).toBeGreaterThan(Math.max(...gates.map((g) => g.y1))); // out on the street
        expect(car.hp).toBeGreaterThan(0);
    });
});

describe('respawn targets', () => {
    it('sends WASTED! to the nearest hospital and BUSTED! to the nearest precinct', async () => {
        const sim = await open();
        const respawn = await import('../src/respawn.js');
        const [hWest, hEast] = sim.city.LANDMARKS.hospitals;
        const [pWest, pEast] = sim.city.LANDMARKS.precincts;
        expect(respawn.respawnAnchor(false, hWest.x + 40, hWest.y + 40)).toMatchObject({ x: hWest.x, y: hWest.y });
        expect(respawn.respawnAnchor(true, pWest.x + 40, pWest.y + 40)).toMatchObject({ x: pWest.x, y: pWest.y });
        expect(respawn.respawnAnchor(false, hEast.x - 300, hEast.y)).toMatchObject({ x: hEast.x, y: hEast.y });
        expect(respawn.respawnAnchor(true, pEast.x - 300, pEast.y)).toMatchObject({ x: pEast.x, y: pEast.y });
    });

    it('never picks a precinct for WASTED! or a hospital for BUSTED!', async () => {
        const sim = await open();
        const respawn = await import('../src/respawn.js');
        const [pWest] = sim.city.LANDMARKS.precincts;
        const [hWest] = sim.city.LANDMARKS.hospitals;
        // dying right on a precinct's doorstep still sends you to a hospital...
        const wasted = respawn.respawnAnchor(false, pWest.x, pWest.y);
        expect(wasted.kind).toBe('hospital');
        expect(hospitalAt(sim, wasted.x, wasted.y)).toBeTruthy();
        expect(precinctAt(sim, wasted.x, wasted.y)).toBeUndefined();
        // ...and getting busted on a hospital's doorstep still lands you in a precinct
        const busted = respawn.respawnAnchor(true, hWest.x, hWest.y);
        expect(busted.kind).toBe('precinct');
        expect(precinctAt(sim, busted.x, busted.y)).toBeTruthy();
        expect(hospitalAt(sim, busted.x, busted.y)).toBeUndefined();
    });

    it('falls back to the player spawn when the anchor table is empty', async () => {
        const sim = await open();
        const respawn = await import('../src/respawn.js');
        const anchors = await import('../src/world/anchors.js');
        anchors.resetAnchors();
        for (const busted of [false, true]) {
            const spot = respawn.respawnAnchor(busted, 4321, 4321);
            expect(spot.fallback).toBe(true);
            expect(spot.x).toBe(sim.city.LANDMARKS.playerSpawn.x);
            expect(spot.y).toBe(sim.city.LANDMARKS.playerSpawn.y);
        }
    });
});

describe('respawn consequences', () => {
    it('WASTED!: patches you up at a hospital for 10% cash, weapons kept, camera snapped, no streak', async () => {
        const sim = await open();
        const { player, camera } = sim.state;
        player.cash = 1200;
        player.x = 4321;
        player.y = 4321;
        sim.combat.triggerWastedOrBusted('WASTED!');
        sim.tick(200);
        expect(hospitalAt(sim, player.x, player.y)).toBeTruthy();
        expect(player.cash).toBe(1080); // 10% of $1,200 = $120 fee
        expect(player.hp).toBe(100);
        expect(player.armor).toBe(25);
        expect(Array.from(player.ammo)).toEqual([Infinity, 36, 0, 0, 0, 0, 0, 0]);
        expect(player.deadTimer).toBeLessThanOrEqual(0);
        expect(player.px0).toBeUndefined(); // nothing for the interpolator to streak from
        expect(camera.x).toBeCloseTo(player.x, 5);
        expect(sim.log).toContain('pager'); // a pager line, not a second big banner
        expect(sim.log.filter((n) => n === 'banner')).toHaveLength(1); // only the WASTED! banner from death
    });

    it('WASTED! with no cash is free', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.cash = 0;
        sim.combat.triggerWastedOrBusted('WASTED!');
        sim.tick(200);
        expect(player.cash).toBe(0);
        expect(hospitalAt(sim, player.x, player.y)).toBeTruthy();
    });

    it('SLEEPING WITH THE FISHES also goes to a hospital', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.swimming = true;
        player.breath = 0;
        sim.combat.triggerWastedOrBusted('WASTED!', 'SLEEPING WITH THE FISHES');
        sim.tick(200);
        expect(hospitalAt(sim, player.x, player.y)).toBeTruthy();
    });

    it('BUSTED!: 10% fee capped at $1,000, weapons stripped to fists, respawn at a precinct', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.cash = 20000;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(precinctAt(sim, player.x, player.y)).toBeTruthy();
        expect(player.cash).toBe(19000); // 10% = $2,000, capped at $1,000
        expect(player.weaponIdx).toBe(0);
        expect(Array.from(player.ammo)).toEqual([Infinity, 0, 0, 0, 0, 0, 0, 0]);
    });

    it('BUSTED! with a bail card keeps the guns, waives the fee and spends the card', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.cash = 20000;
        player.jailCards = 2;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(player.cash).toBe(20000); // bail card waives the fee
        expect(player.jailCards).toBe(1);
        expect(player.weaponIdx).toBe(1);
        expect(Array.from(player.ammo)).toEqual([Infinity, 36, 0, 0, 0, 0, 0, 0]);
    });
});

describe('impound', () => {
    const drive = (sim, typeKey) => {
        const { player } = sim.state;
        const car = sim.entities.createCar(typeKey, player.x, player.y, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        player.lastDrivenCar = car;
        return car;
    };

    it('parks the car the player was busted in on the precinct bay and pins it there', async () => {
        const sim = await open();
        const { player, cars } = sim.state;
        const car = drive(sim, 'blitz');
        sim.combat.triggerWastedOrBusted('BUSTED!');
        expect(player.lastVehicle).toBe(car);
        sim.tick(200);
        expect(cars).toContain(car);
        expect(car.impounded).toBe(true);
        const precinct = precinctAt(sim, player.x, player.y);
        expect(precinct).toBeTruthy();
        const anchors = await import('../src/world/anchors.js');
        const slot = anchors.anchorOfOwner(anchors.AK.IMPOUND_SLOT, precinct.row);
        expect(Math.hypot(car.x - slot.x, car.y - slot.y)).toBeLessThan(1);
        expect(car.speed).toBe(0);
        // tiers must never shelve an impounded car, however far the player drives off
        player.x = slot.x + 6000;
        sim.tick(60);
        expect(cars).toContain(car);
    });

    it('never impounds a cruiser, an ambulance or a wreck', async () => {
        for (const [typeKey, hp] of [
            ['police', 175],
            ['ambulance', 230],
            ['blitz', -1]
        ]) {
            const sim = await open();
            const car = drive(sim, typeKey);
            car.hp = hp;
            sim.combat.triggerWastedOrBusted('BUSTED!');
            expect(sim.state.player.lastVehicle).toBeNull();
            sim.tick(200);
            expect(car.impounded).toBe(false);
        }
    });

    it('clears the bay before parking a new car, so hulls never stack', async () => {
        const sim = await open();
        const { player, cars } = sim.state;
        const [precinct] = sim.city.LANDMARKS.precincts;
        const anchors = await import('../src/world/anchors.js');
        const slot = anchors.anchorOfOwner(anchors.AK.IMPOUND_SLOT, precinct.row);
        const old = sim.entities.createCar('bumbler', slot.x, slot.y, 0, 'parked');
        sim.entities.addCar(old);
        old.impounded = true;
        const car = drive(sim, 'blitz');
        player.x = precinct.x;
        player.y = precinct.y;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(cars).not.toContain(old); // the previous occupant was retired
        expect(cars).toContain(car);
        expect(car.impounded).toBe(true);
        expect(cars.filter((c) => Math.hypot(c.x - slot.x, c.y - slot.y) < 40)).toHaveLength(1);
    });

    it('releases the impound claim when the player takes the car', async () => {
        const sim = await open();
        const { player } = sim.state;
        const car = sim.entities.createCar('hellcrab', player.x + 30, player.y, 0, 'parked');
        sim.entities.addCar(car);
        car.impounded = true;
        sim.combat.toggleEnterExitVehicle();
        expect(player.inCar).toBe(car);
        expect(car.impounded).toBe(false);
    });
});
