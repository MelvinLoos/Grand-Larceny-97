import { describe, expect, it } from 'vitest';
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

    it('stamps all four tiles as registry rows of the right kind', async () => {
        const sim = await open();
        const { buildings, BK, BF } = await import('../src/world/buildings.js');
        for (const place of [...sim.city.LANDMARKS.hospitals, ...sim.city.LANDMARKS.precincts]) {
            const want = place.kind === 'hospital' ? BK.HOSPITAL : BK.PRECINCT;
            for (let j = 0; j < 2; j++)
                for (let i = 0; i < 2; i++) {
                    const tx = place.rect.x0 + i;
                    const ty = place.rect.y0 + j;
                    expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BLDG);
                    const meta = sim.state.bldgMeta[ty][tx];
                    expect(meta.kind).toBe(place.kind);
                    expect(meta.compound).toEqual({ tx: place.tx, ty: place.ty });
                }
            expect(buildings.kind[place.row]).toBe(want);
            const respawnFlag = place.kind === 'hospital' ? BF.RESPAWN_WASTED : BF.RESPAWN_BUSTED;
            expect(buildings.flags[place.row] & respawnFlag).toBe(respawnFlag);
            expect(buildings.anchorCount[place.row]).toBeGreaterThan(0);
        }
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
    it('WASTED!: patches you up at a hospital for $500, weapons kept, camera snapped, no streak', async () => {
        const sim = await open();
        const { player, camera } = sim.state;
        player.score = 1200;
        player.x = 4321;
        player.y = 4321;
        sim.combat.triggerWastedOrBusted('WASTED!');
        sim.tick(200);
        expect(hospitalAt(sim, player.x, player.y)).toBeTruthy();
        expect(player.score).toBe(700);
        expect(player.hp).toBe(100);
        expect(player.armor).toBe(25);
        expect(Array.from(player.ammo)).toEqual([Infinity, 99, 150, 8]);
        expect(player.deadTimer).toBeLessThanOrEqual(0);
        expect(player.px0).toBeUndefined(); // nothing for the interpolator to streak from
        expect(camera.x).toBeCloseTo(player.x, 5);
        expect(sim.log).toContain('pager'); // a pager line, not a second big banner
        expect(sim.log.filter((n) => n === 'banner')).toHaveLength(1); // only the WASTED! banner from death
    });

    it('WASTED! with no cash is free', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.score = 0;
        sim.combat.triggerWastedOrBusted('WASTED!');
        sim.tick(200);
        expect(player.score).toBe(0);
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

    it('BUSTED!: $1,000 fee, weapons stripped to fists, respawn at a precinct', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.score = 4000;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(precinctAt(sim, player.x, player.y)).toBeTruthy();
        expect(player.score).toBe(3000);
        expect(player.weaponIdx).toBe(0);
        expect(Array.from(player.ammo)).toEqual([Infinity, 0, 0, 0]);
    });

    it('BUSTED! with a bail card keeps the guns and spends the card', async () => {
        const sim = await open();
        const { player } = sim.state;
        player.score = 4000;
        player.jailCards = 2;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(player.score).toBe(3000);
        expect(player.jailCards).toBe(1);
        expect(player.weaponIdx).toBe(1);
        expect(Array.from(player.ammo)).toEqual([Infinity, 99, 150, 8]);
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
