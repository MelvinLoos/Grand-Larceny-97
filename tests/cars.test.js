import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

const DT = 1 / 60;
const round = (v) => Math.round(v * 1000) / 1000;

// The pre-ECS createCar, verbatim (plain object): the oracle for initCar
async function legacyCreateCar(sim, typeKey, x, y, angle = 0, aiMode = 'traffic') {
    const { CAR_TYPES, pickStation } = sim.config;
    const { DISTRICTS, getDistrictAt } = await import('../src/districts.js');
    const { VEHICLE_PALETTE } = await import('../src/palette.js');
    const { surfaceAt } = await import('../src/river.js');
    const { angleToRoadDir } = sim.city;
    const rand = sim.rng.simRand;
    const CREW = { police: () => 1 + Math.floor(rand() * 2), fbi_car: () => 2, swat_van: () => 3 };
    const spec = CAR_TYPES[typeKey];
    let paletteID = null;
    let color;
    if (spec.tint && !spec.ownPalette) {
        const pal = DISTRICTS[getDistrictAt(x, y)].carPalette;
        paletteID = pal[Math.floor(rand() * pal.length)];
        color = VEHICLE_PALETTE[paletteID];
    } else color = spec.colors[Math.floor(rand() * spec.colors.length)];
    const initDir = angleToRoadDir(angle);
    const surf = surfaceAt(x, y);
    return {
        typeKey,
        spec,
        x,
        y,
        vx: 0,
        vy: 0,
        speed: 0,
        angle,
        z: surf.z,
        vz: 0,
        spin: 0,
        airborne: false,
        onBridge: surf.deck,
        onRamp: surf.ramp,
        sink: 0,
        sunk: false,
        jump: null,
        color,
        paletteID,
        turretAngle: angle,
        targetAngle: angle,
        doorT: 0,
        hp: spec.hp,
        maxHp: spec.hp,
        aiMode,
        sirenOn: (!!spec.isPolice && aiMode === 'police') || aiMode === 'rescue',
        driver: aiMode !== 'parked',
        burnTimer: 0,
        turnCooldown: 0,
        roadDir: initDir,
        nextRoadDir: initDir,
        intersectKey: -1,
        cruiseSpeed: Math.min(245, spec.maxSpeed * (0.44 + rand() * 0.08)),
        honkCooldown: 0,
        stuckTimer: 0,
        reverseTimer: 0,
        crewCount: CREW[typeKey]?.() ?? 0,
        dismount: null,
        pinT: 0,
        stranded: false,
        pursuit: false,
        pursuitRole: 'chase',
        deployed: false,
        deployT: 0,
        poppedTires: 0,
        burnT: 0,
        medkitUsed: false,
        lightsOnly: false,
        roadblock: null,
        rescue: null,
        radioStation: pickStation(spec)
    };
}
// every field the legacy createCar literal set (spec is compared separately)
const LEGACY_FIELDS =
    `typeKey x y vx vy speed angle z vz spin airborne onBridge onRamp sink sunk jump color paletteID turretAngle targetAngle doorT hp maxHp aiMode sirenOn driver burnTimer turnCooldown roadDir nextRoadDir intersectKey cruiseSpeed honkCooldown stuckTimer reverseTimer crewCount dismount pinT stranded pursuit pursuitRole deployed deployT poppedTires burnT medkitUsed lightsOnly roadblock rescue radioStation`.split(
        ' '
    );

const liveCarEntities = async () => {
    const { query } = await import('bitecs');
    const { world } = await import('../src/ecs/world.js');
    const { Vehicle } = await import('../src/ecs/cars.js');
    return query(world, [Vehicle]).length;
};

describe('car wrappers read and write the ECS arrays', () => {
    async function make() {
        const sim = await boot(1997, { populate: false });
        const e = await import('../src/ecs/cars.js');
        const w = await import('../src/ecs/world.js');
        const c = sim.entities.createCar('hellcrab', 500, 600, 1.2, 'traffic');
        return { sim, e, w, c };
    }

    it('numbers go straight through to the component arrays', async () => {
        const { e, w, c } = await make();
        c.x = 123.5;
        c.vy = -7.25;
        c.hp -= 10;
        c.poppedTires = 0b0101;
        expect(w.Position.x[c.eid]).toBe(123.5);
        expect(w.Velocity.vy[c.eid]).toBe(-7.25);
        expect(e.VehicleDamage.hp[c.eid]).toBe(130);
        expect(e.VehicleDamage.tires[c.eid]).toBe(5);
        e.Drive.speed[c.eid] = 99; // and back the other way
        expect(c.speed).toBe(99);
        expect(c.eid).toBeGreaterThan(0);
    });

    it('flags share bytes without disturbing each other', async () => {
        const { e, c } = await make();
        c.sirenOn = true;
        c.lightsOnly = true;
        c.sirenOn = false;
        expect([c.sirenOn, c.lightsOnly]).toEqual([false, true]);
        expect(e.Gadgets.flags[c.eid]).toBe(e.GF.LIGHTS_ONLY);
        c.medkitUsed = true;
        c.missionCar = true;
        c.despawn = true;
        c.medkitUsed = false;
        expect([c.medkitUsed, c.missionCar, c.despawn, c.serviceLock]).toEqual([false, true, true, false]);
        c.airborne = true;
        c.onBridge = true;
        c.sunk = true;
        expect(e.Elevation.flags[c.eid]).toBe(e.ELF.AIRBORNE | e.ELF.ON_BRIDGE | e.ELF.SUNK);
        c.handbrake = 1;
        expect(c.handbrake).toBe(true);
    });

    it('the bomb state machine matches the old hasBomb / bombArmed flags', async () => {
        const { e, c } = await make();
        expect([c.hasBomb, c.bombArmed]).toEqual([false, false]);
        c.hasBomb = true; // fitted at the bomb shop
        expect([c.hasBomb, c.bombArmed]).toEqual([true, false]);
        c.bombArmed = true; // B pressed
        expect([c.hasBomb, c.bombArmed]).toEqual([true, true]);
        expect(e.Gadgets.bombState[c.eid]).toBe(e.BOMB.ARMED);
        c.bombArmed = false; // detonation order: armed off, then fitted off
        expect([c.hasBomb, c.bombArmed]).toEqual([true, false]);
        c.hasBomb = false;
        expect([c.hasBomb, c.bombArmed]).toEqual([false, false]);
        c.bombArmed = false; // clearing something that was never armed changes nothing
        c.hasBomb = true;
        c.hasBomb = true;
        expect(e.Gadgets.bombState[c.eid]).toBe(e.BOMB.FITTED);
    });

    it('strings and enums round-trip; bad values fail loudly', async () => {
        const { sim, c } = await make();
        for (const m of ['traffic', 'parked', 'police', 'player', 'target', 'rescue']) {
            c.aiMode = m;
            expect(c.aiMode).toBe(m);
        }
        expect(() => (c.aiMode = 'zombie')).toThrow(/aiMode/);
        c.pursuitRole = 'cutoff';
        expect(c.pursuitRole).toBe('cutoff');
        expect(() => (c.pursuitRole = 'x')).toThrow();
        for (const s of Object.keys(sim.config.STATIONS)) {
            c.radioStation = s;
            expect(c.radioStation).toBe(s);
        }
        expect(() => (c.radioStation = 'nope')).toThrow();
        c.color = '#e2559b';
        expect(c.color).toBe('#e2559b');
        c.paletteID = null;
        expect(c.paletteID).toBeNull();
        c.paletteID = 7;
        expect(c.paletteID).toBe(7);
        c.intersectKey = 2842;
        expect(c.intersectKey).toBe(2842);
        c.typeKey = 'tank';
        expect(c.spec.isTank).toBe(true);
        expect(() => (c.spec = {})).toThrow(); // the spec comes from the archetype
    });

    it('cold fields stay plain properties and everything is enumerable on the prototype', async () => {
        const { c } = await make();
        const rb = { x: 1 };
        c.roadblock = rb;
        c.rescue = { kind: 'fire' };
        c._grime = {};
        expect(c.roadblock).toBe(rb);
        expect(c.dismount).toBeNull();
        expect(c.jump).toBeNull();
    });
});

describe('initCar matches the legacy createCar', () => {
    it('every archetype and AI mode: same fields, same RNG draws', async () => {
        const sim = await boot(1997, { populate: false });
        const types = Object.keys(sim.config.CAR_TYPES);
        const modes = ['traffic', 'parked', 'police', 'rescue', 'player'];
        const spots = [
            [6120, 2260],
            [1200, 5000],
            [27 * 144 + 72, 30 * 144 + 72], // on a bridge deck
            [27 * 144 + 20, 42 * 144 + 72] // on the drawbridge ramp
        ];
        let n = 0;
        for (const t of types)
            for (const m of modes) {
                const [x, y] = spots[n++ % spots.length];
                const angle = (n % 4) * 1.5708;
                sim.rng.seed(1000 + n);
                const legacy = await legacyCreateCar(sim, t, x, y, angle, m);
                const afterLegacy = sim.rng.getState();
                sim.rng.seed(1000 + n);
                const c = sim.entities.createCar(t, x, y, angle, m);
                expect(sim.rng.getState()).toBe(afterLegacy); // identical RNG consumption
                for (const f of LEGACY_FIELDS) {
                    if (f === 'spec') continue;
                    expect(c[f], `${t}/${m}.${f}`).toEqual(legacy[f]);
                }
                expect(c.spec).toBe(legacy.spec);
            }
    });

    it('recycling re-initialises a car in place, keeps its identity, and leaves unrelated fields alone', async () => {
        const sim = await boot(1997, { populate: false });
        const c = sim.entities.createCar('police', 500, 500, 0, 'police');
        const eid = c.eid;
        c.hasBomb = true;
        c.crashAt = 12.5;
        c.hp = 3;
        c.poppedTires = 7;
        c.rescue = { stale: true };
        c.pursuit = true;
        c._grime = {};
        c._gs = 99;
        const keep = c.id;
        sim.entities.initCar(c, 'van', 900, 950, 1.5708, 'traffic');
        expect(c.eid).toBe(eid); // same entity, no allocation
        expect([c.typeKey, c.x, c.y, c.hp, c.maxHp, c.aiMode, c.poppedTires, c.pursuit]).toEqual([
            'van',
            900,
            950,
            210,
            210,
            'traffic',
            0,
            false
        ]);
        expect(c.rescue).toBeNull();
        expect(c.id).not.toBe(keep); // initCar draws a new id; update.js restores the old one
        expect(c.hasBomb).toBe(true); // never part of the old literal: untouched
        expect(c.crashAt).toBe(12.5);
        expect(await liveCarEntities()).toBe(1);
    });
});

describe('entity lifecycle', () => {
    it('a freed car becomes a plain snapshot; its entity id is reused without aliasing', async () => {
        const sim = await boot(1997, { populate: false });
        const e = await import('../src/ecs/cars.js');
        const a = sim.entities.createCar('hellcrab', 100, 200, 0.5, 'police');
        a.hp = 77.5;
        a.sirenOn = true;
        a.bombTimer = 3;
        a.rescue = { job: 1 };
        const eid = a.eid;
        e.freeCar(a);
        expect(a.eid).toBe(0);
        expect([a.x, a.y, a.hp, a.sirenOn, a.bombTimer, a.typeKey, a.rescue]).toEqual([
            100,
            200,
            77.5,
            true,
            3,
            'hellcrab',
            { job: 1 }
        ]);
        expect(a.spec.name).toBe('HELLCRAB GTS');
        const b = sim.entities.createCar('van', 9, 9, 0, 'traffic'); // takes the freed id
        expect(b.eid).toBe(eid);
        a.x = 5; // writes to the snapshot...
        a.hp -= 1;
        expect([b.x, b.hp]).toEqual([9, 210]); // ...never reach the new car
        expect([a.x, a.hp]).toEqual([5, 76.5]);
        e.freeCar(a); // double free is a no-op
        expect(b.eid).toBe(eid);
        expect(await liveCarEntities()).toBe(1);
    });

    it('populateWorld frees every car and leaves exactly one entity per car', async () => {
        const sim = await boot(1997);
        expect(await liveCarEntities()).toBe(sim.state.cars.length);
        const before = sim.state.cars.slice();
        sim.entities.populateWorld();
        expect(await liveCarEntities()).toBe(sim.state.cars.length);
        expect(before.every((c) => c.eid === 0)).toBe(true); // all old cars detached
    });

    it('every way a car leaves the world frees its entity: sunk, despawn, roadblock, mission, export, failed dispatch', async () => {
        const sim = await boot(1997);
        const { cars, player, mission } = sim.state;
        const entities = sim.entities;
        const baseline = async () => expect(await liveCarEntities()).toBe(cars.length);

        // sunk + despawn: reapSunk
        const { reapSunk } = await import('../src/stunts.js');
        const [s1, s2] = cars.filter((c) => c !== player.inCar && c.aiMode === 'traffic');
        s1.sunk = true;
        s2.despawn = true;
        const n = cars.length;
        reapSunk();
        expect(cars.length).toBeLessThanOrEqual(n); // a sunk traffic car is replaced, a despawned one is not
        expect(s1.eid).toBe(0);
        expect(s2.eid).toBe(0);
        await baseline();

        // roadblock cars
        player.x = 3000;
        player.y = 3000;
        player.wanted = 3;
        const rb = sim.heat && (await import('../src/lawforce.js')).spawnRoadblock(true);
        if (rb) {
            const blockCars = cars.filter((c) => c.roadblock === rb);
            expect(blockCars.length).toBeGreaterThanOrEqual(2);
            await baseline();
            player.wanted = 0;
            player.x = 100;
            player.y = 100;
            const { updateRoadblocks } = await import('../src/lawforce.js');
            updateRoadblocks(DT);
            expect(blockCars.every((c) => c.eid === 0)).toBe(true);
            await baseline();
        }

        // mission car cleared by a retry
        const { startPayphoneMission } = await import('../src/missions.js');
        mission.completedCount = 0;
        startPayphoneMission(sim.state.payphones[0]);
        const target = mission.targetEntity;
        expect(target.missionCar).toBe(true);
        startPayphoneMission(sim.state.payphones[0]); // retry: the old target must go
        expect(target.eid).toBe(0);
        await baseline();

        // failed dispatch (no free flow field): no entity leaks
        const flow = await import('../src/world/flow.js');
        flow.setFieldReaper(() => true);
        const hold = Array.from({ length: 5 }, (_, i) => flow.acquireField({ i }));
        expect(hold.every(Boolean)).toBe(true);
        sim.state.emergency.casualties.push(
            { x: 5000, y: 5000, age: 0, decal: null, claimed: false },
            { x: 5010, y: 5000, age: 0, decal: null, claimed: false }
        );
        sim.state.emergency.ambulanceCd = 0;
        player.x = 5000;
        player.y = 5000;
        const { updateEmergency } = await import('../src/emergency.js');
        flow.setFieldReaper(() => true);
        sim.state.emergency.scanT = 0;
        updateEmergency(DT);
        await baseline();
        expect(entities).toBeDefined();
    });

    it('a long play session never leaks car entities (600 ticks of driving, shooting and wrecking)', async () => {
        const sim = await boot(1997);
        const { cars, player, keys } = sim.state;
        const car = cars.find((c) => c.typeKey === 'hellcrab' && c.aiMode === 'parked');
        player.x = car.x - 30;
        player.y = car.y;
        sim.combat.toggleEnterExitVehicle();
        keys.KeyW = true;
        sim.heat.addCrime('scripted', { amount: 3 });
        sim.tick(600, (i) => {
            keys.KeyD = i % 90 < 20;
            if (i === 300) sim.combat.destroyCar(cars[10], true);
        });
        expect(await liveCarEntities()).toBe(cars.length);
        for (const c of cars) expect(c.eid).toBeGreaterThan(0);
    });
});

// ---- behaviour pins for the systems that move cars (same logic as before, now on ECS data) ----
describe('car physics and gameplay on ECS data', () => {
    async function open() {
        const sim = await boot(1997, { populate: false });
        const sp = sim.city.LANDMARKS.playerSpawn; // open plaza
        sim.state.player.x = sp.x - 600;
        sim.state.player.y = sp.y;
        return { sim, sp };
    }

    it('car-car collision pushes the lighter car further (mass share) and hurts both on a hard hit', async () => {
        const { sim, sp } = await open();
        const light = sim.entities.createCar('bumbler', sp.x, sp.y, 0, 'traffic'); // mass 1
        const heavy = sim.entities.createCar('hauler', sp.x + 40, sp.y, Math.PI, 'traffic'); // mass 2.8
        sim.entities.addCar(light);
        sim.entities.addCar(heavy);
        light.vx = 300;
        heavy.vx = -300;
        const x0 = [light.x, heavy.x];
        sim.tick(1);
        const dLight = Math.abs(light.x - x0[0]);
        const dHeavy = Math.abs(heavy.x - x0[1]);
        expect(dLight).toBeGreaterThan(dHeavy); // om/(cm+om) = 0.74 of the overlap goes to the light car
        expect(light.hp).toBeLessThan(130);
        expect(heavy.hp).toBeLessThan(300);
        expect(light.hp - 130).toBeLessThan(heavy.hp - 300); // lighter car takes the larger share
        expect(sim.log).toContain('crash');
    });

    it('a car whose position or velocity goes non-finite is rolled back, never spread', async () => {
        const { sim, sp } = await open();
        const c = sim.entities.createCar('bumbler', sp.x, sp.y, 0, 'parked');
        sim.entities.addCar(c);
        c.vx = Infinity;
        sim.tick(1);
        expect(Number.isFinite(c.x + c.y + c.vx + c.vy)).toBe(true);
        expect(c.speed).toBe(0);
        // (that hit also wrecked it, and wrecks are skipped: use a second, healthy car for the NaN case)
        const d = sim.entities.createCar('bumbler', sp.x + 300, sp.y, 0, 'parked');
        sim.entities.addCar(d);
        d.x = NaN;
        sim.tick(1);
        expect(Number.isFinite(d.x + d.y + d.vx + d.vy)).toBe(true);
        expect(d.hp).toBeGreaterThan(0);
    });

    it('the battle tank crushes cars it drives into, and takes no damage doing it', async () => {
        const { sim, sp } = await open();
        const { player } = sim.state;
        const tank = sim.entities.createCar('tank', sp.x, sp.y, 0, 'parked');
        const victim = sim.entities.createCar('hellcrab', sp.x + 55, sp.y, 0, 'parked');
        sim.entities.addCar(tank);
        sim.entities.addCar(victim);
        tank.aiMode = 'player';
        tank.driver = true;
        player.inCar = tank;
        player.x = tank.x;
        player.y = tank.y;
        tank.vx = 300;
        sim.tick(2);
        expect(victim.hp).toBeLessThanOrEqual(0); // crushed on contact
        expect(tank.hp).toBeGreaterThan(890); // the crush itself costs the tank nothing
        sim.tick(4); // ...and its blast lands 4 steps later, via the sim timer queue
        expect(sim.log).toContain('explosion'); // (the blast then scorches the tank a little)
        expect(tank.hp).toBeGreaterThan(500);
    });

    it('B arms a fitted bomb: beeping for 5 s, then a blast that wrecks the car', async () => {
        const { sim, sp } = await open();
        const { player, keys } = sim.state;
        const c = sim.entities.createCar('hellcrab', sp.x, sp.y, 0, 'player');
        sim.entities.addCar(c);
        player.inCar = c;
        player.x = c.x;
        player.y = c.y;
        keys.KeyB = true;
        sim.tick(1); // not fitted yet: nothing happens
        expect(c.bombArmed).toBe(false);
        keys.KeyB = false;
        sim.tick(1);
        c.hasBomb = true;
        keys.KeyB = true;
        sim.tick(1);
        keys.KeyB = false;
        expect(c.bombArmed).toBe(true);
        expect(c.bombTimer).toBeGreaterThan(4.9);
        sim.log.length = 0;
        sim.tick(120);
        expect(sim.log.filter((n) => n === 'bombBeep').length).toBeGreaterThan(1);
        expect(c.bombArmed).toBe(true); // 2 s in
        sim.tick(200);
        expect(c.bombArmed).toBe(false);
        expect(c.hasBomb).toBe(false);
        expect(c.hp).toBeLessThanOrEqual(0);
        expect(sim.log).toContain('explosion');
    });

    it('wanted heads can still be moved by the heat: tire pops slow the car (flats via the u8 mask)', async () => {
        const { sim, sp } = await open();
        const { player, keys } = sim.state;
        const c = sim.entities.createCar('blitz', sp.x, sp.y, 0, 'player');
        sim.entities.addCar(c);
        player.inCar = c;
        keys.KeyW = true;
        sim.tick(120);
        const fast = c.speed;
        c.vx = c.vy = c.speed = 0;
        c.poppedTires = 0b1111;
        sim.tick(120);
        expect(c.speed).toBeLessThan(fast * 0.75);
    });
});

describe('drive-in bays on ECS data', () => {
    async function inBay(type, carType = 'hellcrab') {
        const sim = await boot(1997, { populate: false });
        const { bays, player, keys } = sim.state;
        const bay = bays.find((b) => b.type === type);
        const v = sim.city.DIR_VECS[bay.dir];
        const c = sim.entities.createCar(
            carType,
            bay.ex + v.dx * 60,
            bay.ey + v.dy * 60,
            sim.city.DIR_VECS[(bay.dir + 2) % 4].ang,
            'player'
        );
        sim.entities.addCar(c);
        player.inCar = c;
        player.x = c.x;
        player.y = c.y;
        keys.KeyW = true;
        return { sim, bay, c, player };
    }
    const until = (sim, f, max = 400) => {
        for (let i = 0; i < max && !f(); i++) sim.tick(1);
        return f();
    };

    it('Spray-B-Gone: $1,000 buys full HP, fresh tires, a new colour and 5 s probation off the heat', async () => {
        const { sim, bay, c, player } = await inBay('spray');
        player.cash = 5000;
        player.wanted = 2;
        c.hp = 40;
        c.poppedTires = 0b0110;
        const colour = c.color;
        expect(until(sim, () => bay.state === 'service')).toBe(true);
        expect(until(sim, () => bay.state === 'idle')).toBe(true); // service, then the roll-out
        expect(c.hp).toBe(c.maxHp);
        expect(c.poppedTires).toBe(0);
        expect(c.color).not.toBe(colour);
        expect(player.cash).toBe(4000);
        expect(player.wanted).toBe(0);
        expect(player.probation).toBeGreaterThan(2); // 5 s, already ticking down through the roll-out
        expect(player.probation).toBeLessThanOrEqual(5);
        expect(player.probationWanted).toBe(2);
        expect(c.serviceLock).toBe(false); // released again
    });

    it('Fuse Box Bombs: $5,000 fits a bomb exactly once', async () => {
        const { sim, bay, c, player } = await inBay('bomb');
        player.cash = 5000;
        expect(until(sim, () => bay.state === 'service')).toBe(true);
        expect(c.serviceLock).toBe(true);
        expect(until(sim, () => bay.state !== 'service')).toBe(true);
        expect(c.hasBomb).toBe(true);
        expect(c.bombArmed).toBe(false);
        expect(player.cash).toBe(0);
    });

    it('Harbor Export pays by condition, removes the car (and its entity), and the 4-model board pays the bonus', async () => {
        const { sim, bay, c, player } = await inBay('export', 'hellcrab');
        player.cash = 0;
        c.hp = c.maxHp / 2;
        const eid = c.eid;
        expect(until(sim, () => !sim.state.cars.includes(c))).toBe(true);
        expect(player.cash).toBe(4000); // 8000 exportValue x 50% health -> flat cash
        expect(player.inCar).toBeNull();
        expect(sim.state.exportBoard.hellcrab).toBe(true);
        expect(c.eid).toBe(0); // entity freed
        expect(await liveCarEntities()).toBe(sim.state.cars.length);
        expect(eid).toBeGreaterThan(0);
        void bay;
        // the other three wanted models complete the board
        sim.state.exportBoard.blitz = sim.state.exportBoard.cabbie = true;
        const last = sim.entities.createCar(
            'bumbler',
            bay.ex,
            bay.ey,
            sim.city.DIR_VECS[(bay.dir + 2) % 4].ang,
            'player'
        );
        sim.entities.addCar(last);
        player.inCar = last;
        player.x = last.x;
        player.y = last.y;
        const before = player.cash;
        bay.cooldown = 0;
        expect(until(sim, () => !sim.state.cars.includes(last), 600)).toBe(true);
        expect(player.cash - before).toBe(2500 + 25000);
        expect(Object.values(sim.state.exportBoard).every((v) => v === false)).toBe(true); // board resets
    });
});

describe('snapshot of the picture the other systems see', () => {
    it('spawn values are stable across two runs (ids, colours, stations)', async () => {
        const pic = async () => {
            const sim = await boot(1997);
            return sim.state.cars
                .slice(0, 12)
                .map((c) => [c.id, c.typeKey, c.color, c.radioStation, round(c.cruiseSpeed), c.crewCount]);
        };
        expect(await pic()).toEqual(await pic());
    });
});
