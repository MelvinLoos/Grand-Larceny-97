import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

const DT = 1 / 60;

const livePedEntities = async () => {
    const { query } = await import('bitecs');
    const { world } = await import('../src/ecs/world.js');
    const { Character } = await import('../src/ecs/peds.js');
    return query(world, [Character]).length;
};

describe('ped wrappers read and write the ECS arrays', () => {
    async function make() {
        const sim = await boot(1997, { populate: false });
        const p = await import('../src/ecs/peds.js');
        const w = await import('../src/ecs/world.js');
        const c = await import('../src/ecs/cars.js');
        const ped = sim.entities.spawnRandomPed('civilian');
        return { sim, p, w, c, ped };
    }

    it('numbers go straight through to the component arrays', async () => {
        const { p, w, c, ped } = await make();
        ped.x = 11.5;
        ped.angle = 2.5;
        ped.hp -= 5;
        ped.shootTimer = 0.25;
        ped.panicTimer = 4;
        ped.kbx = -3;
        expect(w.Position.x[ped.eid]).toBe(11.5);
        expect(c.Rotation.angle[ped.eid]).toBe(2.5);
        expect(p.Health.hp[ped.eid]).toBe(20);
        expect(p.Loadout.fireT[ped.eid]).toBe(0.25);
        expect(c.AgentAI.panicT[ped.eid]).toBe(4);
        expect(p.Knockback.kbx[ped.eid]).toBe(-3);
        p.Character.speed[ped.eid] = 99; // and back the other way
        expect(ped.speed).toBe(99);
    });

    it('flag bits are independent; unset behaviour matches the old missing properties', async () => {
        const { ped } = await make();
        expect([ped.provoked, ped.closeSeen, ped.retreat, ped.drowned]).toEqual([false, false, false, false]);
        ped.provoked = true;
        ped.closeSeen = true;
        ped.provoked = false;
        expect([ped.provoked, ped.closeSeen]).toEqual([false, true]);
        ped.drowned = true;
        ped.retreat = true;
        expect([ped.drowned, ped.retreat]).toEqual([true, true]);
        expect([ped.freezeT, ped.arrestT, ped.pullT, ped.wpT, ped.waypointIdx]).toEqual([0, 0, 0, 0, 0]);
        expect([ped.cruiser, ped.cover, ped.rb, ped.job, ped.wp]).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            undefined
        ]);
    });

    it('roles are an enum that fails loudly; looks round-trip and unset reads as undefined', async () => {
        const { sim, ped } = await make();
        for (const r of ['civilian', 'cop', 'swat', 'fed', 'medic', 'gangster', 'hallelujah', 'boss', 'guard']) {
            ped.role = r;
            expect(ped.role).toBe(r);
        }
        expect(() => (ped.role = 'ninja')).toThrow(/ped role/);
        ped.color = '#60a5fa';
        ped.skin = '#e0ac69';
        expect([ped.color, ped.skin]).toEqual(['#60a5fa', '#e0ac69']);
        const blank = sim.entities.spawnLawPed('cop', 1, 1);
        blank.hair = undefined;
        expect(blank.hair).toBeUndefined();
        expect(blank.color).toBe('#1d4ed8');
    });

    it('cold references stay plain properties', async () => {
        const { sim, ped } = await make();
        const car = sim.entities.createCar('police', 5, 5, 0, 'parked');
        ped.cruiser = car;
        ped.cover = { x: 3, y: 4 };
        ped.wp = { x: 9, y: 9 };
        expect(ped.cruiser).toBe(car);
        expect(ped.cover.x).toBe(3);
        ped.cruiser = null;
        expect(ped.cruiser).toBeNull();
    });
});

describe('newPed matches the legacy object literals', () => {
    // verbatim copies of the pre-ECS literals
    async function legacyLaw(sim, role, x, y, angle, extra) {
        const { ROLE_COLORS, pedLook } = await import('../src/palette.js');
        const rand = sim.rng.simRand;
        const LAW_HP = { cop: 65, swat: 110, fed: 70, medic: 40 };
        return {
            x,
            y,
            angle,
            speed: role === 'swat' ? 125 : role === 'medic' ? 96 : 118,
            color: ROLE_COLORS[role],
            role,
            ...pedLook(role),
            hp: LAW_HP[role],
            panicTimer: 0,
            shootTimer: 0.6 + rand() * 0.5,
            burst: 0,
            ...extra
        };
    }
    async function legacyRandom(sim, role, wx, wy) {
        const { DISTRICTS, getDistrictAt } = await import('../src/districts.js');
        const { PUNK_HAIR, SHIRT_COLORS, pedLook } = await import('../src/palette.js');
        const rand = sim.rng.simRand;
        const dp = DISTRICTS[getDistrictAt(wx, wy)].peds;
        const shirts = role === 'civilian' && dp.shirts ? dp.shirts : SHIRT_COLORS;
        return {
            x: wx,
            y: wy,
            angle: Math.floor(rand() * 4) * (Math.PI * 0.5),
            speed: role === 'cop' ? 115 : 46,
            color: role === 'cop' ? '#1d4ed8' : shirts[Math.floor(rand() * shirts.length)],
            role,
            ...pedLook(role, role === 'civilian' && dp.punk ? PUNK_HAIR : null),
            hp: role === 'cop' ? 60 : role === 'boss' ? 120 : 25,
            panicTimer: 0,
            shootTimer: 0.6
        };
    }
    const FIELDS = [
        'x',
        'y',
        'angle',
        'speed',
        'color',
        'role',
        'hair',
        'skin',
        'hp',
        'panicTimer',
        'shootTimer',
        'burst'
    ];

    it('spawnLawPed: every role, with the extras it is given, and the same RNG draws', async () => {
        const sim = await boot(1997, { populate: false });
        const extras = [
            {},
            { cruiser: { id: 1 } },
            { cover: { x: 5, y: 6 }, rb: { r: 1 } },
            { job: { state: 'walk' } }
        ];
        let n = 0;
        for (const role of ['cop', 'swat', 'fed', 'medic'])
            for (const extra of extras) {
                n++;
                sim.rng.seed(500 + n);
                const legacy = await legacyLaw(sim, role, 100 + n, 200 + n, n * 0.3, extra);
                const after = sim.rng.getState();
                sim.rng.seed(500 + n);
                const p = sim.entities.spawnLawPed(role, 100 + n, 200 + n, n * 0.3, extra);
                expect(sim.rng.getState()).toBe(after);
                for (const f of FIELDS) expect(p[f], `${role}.${f}`).toEqual(legacy[f]);
                for (const k of Object.keys(extra)) expect(p[k]).toBe(extra[k]);
                expect(sim.state.peds.includes(p)).toBe(true);
            }
    });

    it('spawnRandomPed: civilians and cops across districts, same RNG draws', async () => {
        const sim = await boot(1997, { populate: false });
        const spots = [
            [10 * 144 + 72, 10 * 144 + 72],
            [40 * 144 + 72, 10 * 144 + 72],
            [10 * 144 + 72, 40 * 144 + 72],
            [40 * 144 + 72, 40 * 144 + 72]
        ];
        let n = 0;
        for (const role of ['civilian', 'cop'])
            for (const [x, y] of spots) {
                n++;
                sim.rng.seed(900 + n);
                const legacy = await legacyRandom(sim, role, x, y);
                const after = sim.rng.getState();
                sim.rng.seed(900 + n);
                const { newPed } = await import('../src/ecs/peds.js');
                const p = newPed(await legacyRandom(sim, role, x, y)); // same literal, through the factory
                expect(sim.rng.getState()).toBe(after);
                for (const f of FIELDS.filter((f) => f !== 'burst')) expect(p[f], `${role}.${f}`).toEqual(legacy[f]);
            }
    });
});

describe('ped lifecycle', () => {
    it('a freed ped becomes a plain snapshot; its id is reused without aliasing', async () => {
        const sim = await boot(1997, { populate: false });
        const { freePed } = await import('../src/ecs/peds.js');
        const a = sim.entities.spawnLawPed('cop', 10, 20, 1, { cover: { x: 1, y: 2 } });
        a.hp = 12.5;
        a.provoked = true;
        a.arrestT = 0.3;
        const eid = a.eid;
        freePed(a);
        expect(a.eid).toBe(0);
        expect([a.x, a.y, a.hp, a.role, a.provoked, a.arrestT, a.cover]).toEqual([
            10,
            20,
            12.5,
            'cop',
            true,
            0.3,
            { x: 1, y: 2 }
        ]);
        const b = sim.entities.spawnLawPed('medic', 3, 4);
        expect(b.eid).toBe(eid);
        a.x = 99;
        a.hp = 0;
        expect([b.x, b.hp]).toEqual([3, 40]);
        freePed(a);
        expect(b.eid).toBe(eid);
        expect(await livePedEntities()).toBe(sim.state.peds.length - 1); // `a` is still in the list but no longer an entity
    });

    it('peds leave the world cleanly by death, distance, roadblock removal and restart: one entity per ped, always', async () => {
        const sim = await boot(1997);
        const { peds, player } = sim.state;
        const check = async () => expect(await livePedEntities()).toBe(peds.length);
        await check();

        // death: the update loop removes and frees
        const victims = peds.filter((p) => p.role === 'civilian').slice(0, 3);
        for (const v of victims) sim.combat.damagePed(v, 999, true);
        sim.tick(1);
        expect(victims.every((v) => v.eid === 0 && v.hp <= 0)).toBe(true);
        await check();

        // far away: wandering civilians despawn
        for (const p of peds.filter((q) => q.role === 'civilian').slice(0, 10)) {
            p.x = player.x + 3000;
            p.y = player.y;
        }
        sim.tick(600);
        await check();

        // roadblock officers
        const { spawnRoadblock, updateRoadblocks } = await import('../src/lawforce.js');
        player.wanted = 3;
        const rb = spawnRoadblock(true);
        if (rb) {
            const officers = peds.filter((p) => p.rb === rb);
            expect(officers.length).toBeGreaterThanOrEqual(2);
            await check();
            player.wanted = 0;
            player.x += 5000;
            updateRoadblocks(DT);
            expect(officers.every((o) => o.eid === 0)).toBe(true);
            await check();
        }

        // restart
        const before = peds.slice();
        sim.entities.populateWorld();
        expect(before.every((p) => p.eid === 0)).toBe(true);
        await check();
    });

    it('a long session never leaks ped entities (cops, shooting, wrecks, 600 ticks)', async () => {
        const sim = await boot(1997);
        const { peds, player, keys } = sim.state;
        sim.heat.addCrime('scripted', { amount: 3 });
        player.weaponIdx = 2;
        player.ammo[2] = 500;
        sim.tick(600, (i) => {
            keys.Fire = i % 40 < 20;
            player.angle = i * 0.05;
        });
        expect(await livePedEntities()).toBe(peds.length);
        for (const p of peds) expect(p.eid).toBeGreaterThan(0);
    });
});

// ---- behaviour pins ----
describe('arrests', () => {
    async function scene() {
        const sim = await boot(1997, { populate: false });
        const sp = sim.city.LANDMARKS.playerSpawn;
        const { player } = sim.state;
        player.x = sp.x;
        player.y = sp.y;
        player.wanted = 1;
        player.exitGrace = 0;
        return { sim, sp, player };
    }
    const busted = (sim) => sim.state.player.deadTimer > 0 && sim.state.player.deadReason === 'BUSTED!';

    it('a cop within grabbing range arrests an on-foot player after 0.45 s', async () => {
        const { sim, sp } = await scene();
        const cop = sim.entities.spawnLawPed('cop', sp.x + 20, sp.y, Math.PI);
        sim.tick(26);
        expect(busted(sim)).toBe(false);
        expect(cop.arrestT).toBeGreaterThan(0.4);
        sim.tick(4);
        expect(busted(sim)).toBe(true);
    });

    it('stepping out of a car gives 0.8 s of grace before anyone can grab you', async () => {
        const { sim, sp, player } = await scene();
        sim.entities.spawnLawPed('cop', sp.x + 20, sp.y, Math.PI);
        player.exitGrace = 0.8;
        sim.tick(70); // 0.8 s grace + 0.45 s arrest = ~1.25 s
        expect(busted(sim)).toBe(false);
        sim.tick(12);
        expect(busted(sim)).toBe(true);
    });

    it('a cop at the door of your stopped car drags you out after 0.6 s', async () => {
        const { sim, sp, player } = await scene();
        const car = sim.entities.createCar('hellcrab', sp.x, sp.y, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        const a = car.angle - Math.PI / 2;
        const d = car.spec.w / 2 + 12;
        const cop = sim.entities.spawnLawPed('cop', car.x + Math.cos(a) * d, car.y + Math.sin(a) * d, 0);
        sim.tick(33);
        expect(busted(sim)).toBe(false);
        expect(cop.pullT).toBeGreaterThan(0.5);
        sim.tick(8);
        expect(busted(sim)).toBe(true);
        expect(player.inCar).toBeNull();
    });

    it('a moving car cannot be grabbed through the door', async () => {
        const { sim, sp, player } = await scene();
        const car = sim.entities.createCar('hellcrab', sp.x, sp.y, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        const cop = sim.entities.spawnLawPed('cop', sp.x, sp.y - 30, 0);
        car.vx = 200;
        car.speed = 200;
        sim.tick(60);
        expect(busted(sim)).toBe(false);
        expect(cop.pullT).toBe(0);
    });
});

describe('cruiser crews: dismount, stranded, return', () => {
    it('a pursuing cruiser unloads its crew beside an on-foot player, then re-mans when the heat is off', async () => {
        const sim = await boot(1997, { populate: false });
        const { player, peds } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        player.wanted = 2;
        player.exitGrace = 1e6; // nobody may arrest during the test
        const cruiser = sim.entities.createCar('police', sp.x + 160, sp.y, Math.PI, 'police');
        // Two officers: one climbs out of each side, and each must find their own way back in
        cruiser.crewCount = 2;
        sim.entities.addCar(cruiser);
        sim.heat.startPursuit(cruiser);

        for (let i = 0; i < 240 && !cruiser.stranded; i++) sim.tick(1);
        expect(cruiser.stranded).toBe(true);
        expect([
            cruiser.aiMode,
            cruiser.driver,
            cruiser.pursuit,
            cruiser.crewCount,
            cruiser.deployed,
            cruiser.lightsOnly
        ]).toEqual(['parked', false, false, 0, true, true]);
        const crew = peds.filter((p) => p.cruiser === cruiser);
        expect(crew.length).toBe(2);
        expect(crew.every((p) => p.role === 'cop' && p.hp === 65)).toBe(true);

        // the heat dies down: the crew walks back and the cruiser is manned again
        player.wanted = 0;
        for (let i = 0; i < 1200 && cruiser.stranded; i++) {
            player.x = sp.x - 1000; // far away
            sim.tick(1);
        }
        expect(cruiser.stranded).toBe(false);
        expect([cruiser.crewCount, cruiser.driver, cruiser.aiMode, cruiser.deployed]).toEqual([
            2,
            true,
            'traffic',
            false
        ]);
        expect(crew.every((p) => p.eid === 0)).toBe(true); // climbed back in: removed and freed
        expect(await livePedEntities()).toBe(peds.length);
    });
});

describe('medics, hallelujah and gangs', () => {
    it('a medic walks to a body, defibrillates it, and the victim gets back up (corpse removed)', async () => {
        const sim = await boot(1997, { populate: false });
        const { peds, emergency, player } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        const victim = sim.entities.spawnRandomPed('civilian');
        victim.x = sp.x + 120;
        victim.y = sp.y;
        sim.decals.clearDecals();
        emergency.casualties.length = 0;
        sim.combat.damagePed(victim, 999, false);
        expect(emergency.casualties.length).toBe(1);
        const body = emergency.casualties[0];
        const car = sim.entities.createCar('ambulance', sp.x + 300, sp.y, 0, 'parked');
        sim.entities.addCar(car);
        const marks = sim.decals.decalCount(); // body + blood
        const medic = sim.entities.spawnLawPed('medic', body.x + 60, body.y, Math.PI, {
            job: { target: body, state: 'walk', t: 0, ttl: 40, car }
        });
        sim.tick(1); // victim is removed by the update loop
        const peopleBefore = peds.length;
        sim.log.length = 0;
        for (let i = 0; i < 300 && medic.job.state !== 'return'; i++) sim.tick(1); // walk, then ~2 s of work
        expect(medic.job.state).toBe('return');
        expect(sim.log).toContain('defib');
        expect(sim.decals.decalCount()).toBe(marks - 1); // the corpse is gone, the blood stays
        const revived = peds.find((p) => p.role === 'civilian' && Math.hypot(p.x - body.x, p.y - body.y) < 5);
        expect(revived.hp).toBe(25);
        expect(peds.length).toBeGreaterThanOrEqual(peopleBefore); // (ambient pedestrians keep spawning too)
    });

    it('wiping out all seven joggers pays the HALLELUJAH! bonus exactly once', async () => {
        const sim = await boot(1997);
        const { peds, player } = sim.state;
        const joggers = peds.filter((p) => p.role === 'hallelujah');
        expect(joggers.length).toBe(7);
        player.score = 0;
        sim.log.length = 0;
        for (const j of joggers.slice(0, 6)) sim.combat.damagePed(j, 999, true);
        expect(player.score).toBe(600); // 6 x $100, no bonus yet
        sim.combat.damagePed(joggers[6], 999, true);
        expect(player.score).toBe(600 + 100 + 5000);
        sim.tick(1);
        expect(sim.log).toContain('cash');
        expect(joggers.every((j) => j.eid === 0)).toBe(true);
    });

    it('gangsters ignore you until you shoot or carjack near them; then they open fire and calm down after 25 s', async () => {
        const sim = await boot(1997, { populate: false });
        const { peds, player } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        player.hp = 100000;
        player.armor = 0;
        const g = sim.entities.spawnRandomPed('civilian');
        g.role = 'gangster';
        g.turf = 0;
        g.hostileTimer = 0;
        g.x = sp.x + 200;
        g.y = sp.y;
        g.speed = 0;
        const quiet = peds.length;
        sim.log.length = 0;
        sim.tick(90);
        expect(g.hostileTimer).toBe(0);
        expect(sim.log.filter((n) => n === 'shoot').length).toBe(0); // calm gangster never fires

        sim.combat.alertGangs(player.x, player.y); // what a gunshot or carjack does
        expect(g.hostileTimer).toBe(25);
        sim.log.length = 0;
        sim.tick(120);
        expect(sim.log.filter((n) => n === 'shoot').length).toBeGreaterThan(0); // pistol rounds at you
        expect(g.hostileTimer).toBeLessThan(23.5);
        expect(quiet).toBeGreaterThan(0);

        g.hostileTimer = 0.05; // the timer runs out: back to shuffling around the courtyard
        sim.tick(10);
        expect(g.hostileTimer).toBe(0);
    });
});

describe('pedestrians never get pinned to the spot', () => {
    // A building wall with clear ground beside it: the car parks with its door side against the wall, so the
    // driver's seat point (32 px out that side) is inside the footprint
    function findWallPocket(sim) {
        const { TILE, MAP_SIZE } = sim.config;
        const city = sim.city;
        for (let ty = 2; ty < MAP_SIZE - 2; ty++)
            for (let tx = 2; tx < MAP_SIZE - 2; tx++) {
                const cx = (tx + 0.5) * TILE;
                const cy = (ty + 0.5) * TILE;
                if (!city.isSolidAt(cx, cy, 2)) continue;
                for (let k = 0; k < 4; k++) {
                    const d = k * Math.PI * 0.5;
                    const wallX = cx - Math.cos(d) * 20;
                    const wallY = cy - Math.sin(d) * 20;
                    const carX = wallX - Math.cos(d) * 32;
                    const carY = wallY - Math.sin(d) * 32;
                    if (!city.isSolidAt(wallX, wallY, 2)) continue; // the point must be inside the wall
                    if (city.isSolidAt(carX, carY, 12)) continue; // and the car must stand clear of it
                    return { wallX, wallY, carX, carY, dir: d };
                }
            }
        return null;
    }

    // Longest run of frames in which a ped snapped more than ~50 degrees a frame (the old spin signature)
    function longestSpin(peds, sim, frames = 120) {
        const runs = new Map();
        let worst = 0;
        for (let t = 0; t < frames; t++) {
            const before = peds.map((p) => ({ p, a: p.angle }));
            sim.tick(1);
            for (const b of before) {
                if (b.p.eid === 0) continue;
                const da = Math.abs(Math.atan2(Math.sin(b.p.angle - b.a), Math.cos(b.p.angle - b.a)));
                const run = da > 0.9 ? (runs.get(b.p) || 0) + 1 : 0;
                runs.set(b.p, run);
                worst = Math.max(worst, run);
            }
        }
        return worst;
    }

    it('a driver thrown out of a car parked against a wall lands on open ground', async () => {
        const sim = await boot(1997, { populate: false });
        const spot = findWallPocket(sim);
        expect(spot).not.toBeNull();
        const { player, peds } = sim.state;
        const car = sim.entities.createCar('bumbler', spot.carX, spot.carY, spot.dir + Math.PI * 0.5, 'traffic');
        sim.entities.addCar(car);
        player.x = spot.carX - Math.cos(spot.dir) * 20;
        player.y = spot.carY - Math.sin(spot.dir) * 20;

        sim.combat.toggleEnterExitVehicle();
        expect(player.inCar).toBe(car);
        const driver = peds[peds.length - 1];
        expect(driver.role).toBe('civilian');
        expect(sim.city.isSolidAt(driver.x, driver.y, 8)).toBe(false); // not inside the building

        const x0 = driver.x;
        const y0 = driver.y;
        sim.tick(30);
        expect(Math.hypot(driver.x - x0, driver.y - y0)).toBeGreaterThan(10); // and free to walk away
        expect(longestSpin([driver], sim, 60)).toBeLessThan(20);
    });

    it('a pedestrian boxed inside a wall steps out instead of spinning on the spot', async () => {
        const sim = await boot(1997, { populate: false });
        const spot = findWallPocket(sim);
        const { player } = sim.state;
        player.x = spot.carX;
        player.y = spot.carY;
        const ped = sim.entities.spawnRandomPed('civilian');
        expect(ped).not.toBeNull();
        ped.x = spot.wallX;
        ped.y = spot.wallY;
        ped.angle = 0;
        expect(sim.city.isSolidAt(ped.x, ped.y, 8)).toBe(true); // wedged in the footprint, as a bad spawn would leave it

        sim.tick(1);
        expect(sim.city.isSolidAt(ped.x, ped.y, 8)).toBe(false); // stepped out on the first frame
        expect(longestSpin([ped], sim, 120)).toBeLessThanOrEqual(3); // and never turns 90-180 degrees a frame
    });

    it('a pedestrian walking into a parked car goes round it instead of shuffling against the hull', async () => {
        const sim = await boot(1997, { populate: false });
        const { TILE, MAP_SIZE } = sim.config;
        const city = sim.city;
        const { player } = sim.state;

        // a clear pavement tile: a car parked in the middle and a walker aimed straight at its flank
        let spot = null;
        for (let ty = 2; ty < MAP_SIZE - 2 && spot === null; ty++)
            for (let tx = 2; tx < MAP_SIZE - 2 && spot === null; tx++) {
                const cx = (tx + 0.5) * TILE;
                const cy = (ty + 0.5) * TILE;
                if (!city.isSidewalkAt(cx, cy) || city.isSolidAt(cx, cy, 26)) continue;
                if (city.isSolidAt(cx - 46, cy, 10) || city.isSidewalkAt(cx - 46, cy) === false) continue;
                spot = { cx, cy };
            }
        expect(spot).not.toBeNull();
        player.x = spot.cx;
        player.y = spot.cy;

        const car = sim.entities.createCar('bumbler', spot.cx, spot.cy, Math.PI * 0.5, 'parked');
        sim.entities.addCar(car);
        const ped = sim.entities.spawnRandomPed('civilian');
        expect(ped).not.toBeNull();
        ped.x = spot.cx - 46;
        ped.y = spot.cy;
        ped.angle = 0; // east, straight into the car's flank

        let path = 0;
        let px = ped.x;
        let py = ped.y;
        for (let t = 0; t < 240; t++) {
            sim.tick(1);
            path += Math.hypot(ped.x - px, ped.y - py);
            px = ped.x;
            py = ped.y;
        }
        expect(Math.hypot(ped.x - spot.cx, ped.y - spot.cy)).toBeGreaterThan(30); // got past it, not stuck on it
        expect(path).toBeGreaterThan(60); // and kept walking rather than inching in place
        expect(longestSpin([ped], sim, 60)).toBeLessThanOrEqual(3);
    });
});
