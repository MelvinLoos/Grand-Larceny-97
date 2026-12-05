import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

const T = 144;

async function open() {
    const sim = await boot(1997, { populate: true });
    const config = await import('../src/config.js');
    const interiors = await import('../src/interiors.js');
    const fire = await import('../src/fire.js');
    const loot = await import('../src/loot.js');
    const update = await import('../src/update.js');
    const roadgraph = await import('../src/world/roadgraph.js');
    const pedsMod = await import('../src/ecs/peds.js');
    const emergencyMod = await import('../src/emergency.js');
    return { sim, config, interiors, fire, loot, update, roadgraph, pedsMod, emergencyMod };
}

const spawnPed = (pedsMod, peds, x, y, opts = {}) => {
    const p = pedsMod.newPed({
        x,
        y,
        angle: 0,
        speed: 0,
        color: '#fff',
        hair: '#000',
        skin: '#fa0',
        panicTimer: 0,
        shootTimer: 0,
        hp: 100,
        ...opts
    });
    peds.push(p);
    return p;
};

describe('PR 21 starter loadout & ammo caps', () => {
    it('spawns with fists + a 36-round pistol and nothing else', async () => {
        const { sim, config } = await open();
        expect(config.WEAPONS).toHaveLength(8);
        expect(Array.from(sim.state.player.ammo)).toEqual([Infinity, 36, 0, 0, 0, 0, 0, 0]);
        expect(sim.state.player.weaponIdx).toBe(config.WIDX.pistol);
    });

    it('clamps every ammo grant to the per-weapon cap', async () => {
        const { sim, config } = await open();
        const p = sim.state.player;
        config.addAmmo(p, config.WIDX.pistol, 999);
        expect(p.ammo[config.WIDX.pistol]).toBe(150);
        p.ammo[config.WIDX.shotgun] = 44;
        config.addAmmo(p, config.WIDX.shotgun, 16);
        expect(p.ammo[config.WIDX.shotgun]).toBe(48);
        p.ammo[config.WIDX.rocket] = 6;
        config.addAmmo(p, config.WIDX.rocket, 3);
        expect(p.ammo[config.WIDX.rocket]).toBe(8);
        expect(config.WEAPONS[config.WIDX.shotgun].driveBy).toBeUndefined();
        expect(config.WEAPONS[config.WIDX.pistol].driveBy).toBe(true);
        expect(config.WEAPONS[config.WIDX.uzi].driveBy).toBe(true);
    });

    it('falls back to the best loaded gun, never an empty slot', async () => {
        const { config } = await open();
        expect(config.bestLoadedWeapon([Infinity, 0, 0, 5, 0, 0, 0, 0])).toBe(config.WIDX.uzi);
        expect(config.bestLoadedWeapon([Infinity, 0, 0, 0, 0, 0, 0, 0])).toBe(config.WIDX.fist);
        expect(config.bestLoadedWeapon([Infinity, 3, 0, 0, 0, 0, 0, 0])).toBe(config.WIDX.pistol);
    });
});

describe('PR 21 shotgun', () => {
    it('fires six pellets across an 18 degree fan without touching the RNG stream', async () => {
        const { sim, config } = await open();
        const { player, bullets } = sim.state;
        player.weaponIdx = config.WIDX.shotgun;
        player.ammo[config.WIDX.shotgun] = 10;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.inCar = null;
        player.x = sp.x;
        player.y = sp.y;
        const rng0 = sim.rng.getState();
        // fromPlayer=false so the (deliberately RNG-using) crime/heat roll is not part of this purity check
        sim.combat.fireWeapon(player.x, player.y, 0, config.WIDX.shotgun, false);
        expect(sim.rng.getState()).toBe(rng0); // pure geometry, zero simRand()
        expect(bullets.length).toBe(6);
        const deg = (a) => (a * 180) / Math.PI;
        const fan = bullets.map((b) => deg(Math.atan2(b.vy, b.vx))).sort((a, b) => a - b);
        expect(fan[0]).toBeCloseTo(-9, 2);
        expect(fan[5]).toBeCloseTo(9, 2);
        expect(fan[1] - fan[0]).toBeCloseTo(3.6, 2);
        expect(bullets[0].life * 900).toBeCloseTo(250, 3); // range ~250 px at 900 px/s
    });

    it('one blast shatters an unbroken shop window pane', async () => {
        const { sim, config, interiors } = await open();
        const { player } = sim.state;
        const s = interiors.INTERIORS.find((x) => x.kind === 'gun_shop');
        const win = s.windows[0];
        const inside = interiors.shopToWorld(s, (win.a0 + win.a1) / 2, interiors.SHELL + 8);
        player.inCar = null;
        player.x = inside.x;
        player.y = inside.y;
        expect(s.glass[0].broken).toBe(false);
        sim.combat.fireWeapon(player.x, player.y, Math.PI / 2, config.WIDX.shotgun, true);
        expect(s.glass[0].broken).toBe(true);
    });
});

describe('PR 21 lobbed throwables', () => {
    it('lobs a molotov over the shop counter into a burning pool', async () => {
        const { sim, config, interiors, fire } = await open();
        const { player, bullets } = sim.state;
        const s = interiors.INTERIORS.find((x) => x.kind === 'gun_shop');
        const stand = interiors.shopToWorld(s, (s.counter.a0 + s.counter.a1) / 2, 60);
        player.inCar = null;
        player.x = stand.x;
        player.y = stand.y;
        const rng0 = sim.rng.getState();
        sim.combat.fireWeapon(player.x, player.y, -Math.PI / 2, config.WIDX.molotov, true);
        expect(sim.rng.getState()).toBe(rng0); // the throw itself draws nothing
        expect(bullets.length).toBe(1);
        let maxZ = 0;
        for (let i = 0; i < 40 && bullets.length; i++) {
            sim.tick(1);
            maxZ = Math.max(maxZ, bullets[0]?.z ?? 0);
        }
        expect(maxZ).toBeGreaterThan(18); // it arced over the waist-high counter
        expect(fire.fireCount()).toBe(1);
        const pool = sim.state.firePools[0];
        expect(s.rect.y1 - pool.y).toBeGreaterThan(s.counter.d0); // landed BEHIND the counter
        expect(pool.burnT).toBeGreaterThan(5);
    });

    it('bounces a grenade off a wall and detonates on its 1.3 s fuse', async () => {
        const { sim, config, interiors } = await open();
        const world = await import('../src/ecs/world.js');
        const { player, bullets } = sim.state;
        const s = interiors.INTERIORS.find((x) => x.kind === 'gun_shop');
        const stand = interiors.shopToWorld(s, (s.counter.a0 + s.counter.a1) / 2, s.counter.d1 + 20);
        player.inCar = null;
        player.x = stand.x;
        player.y = stand.y;
        sim.log.length = 0;
        sim.combat.fireWeapon(player.x, player.y, -Math.PI / 2, config.WIDX.grenade, true);
        expect(bullets.length).toBe(1);
        expect(bullets[0].life).toBeCloseTo(1.3, 5);
        const e = bullets[0].eid;
        const vy0 = world.Velocity.vy[e];
        sim.tick(18); // it reaches the back wall first
        expect(sim.log).toContain('grenadeBounce');
        expect(Math.sign(world.Velocity.vy[e])).toBe(-Math.sign(vy0)); // bounced back
        sim.tick(80); // fuse runs out
        expect(sim.log).toContain('explosion');
        expect(bullets.length).toBe(0);
    });
});

describe('PR 21 flamethrower', () => {
    it('sprays short-range flame packets that ignite a ped and never burn the player', async () => {
        const { sim, config, pedsMod } = await open();
        const { player, peds, bullets } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.inCar = null;
        player.x = sp.x;
        player.y = sp.y;
        player.angle = 0;
        player.hp = 100;
        const target = spawnPed(pedsMod, peds, sp.x + 90, sp.y, { hp: 100 });
        const rng0 = sim.rng.getState();
        sim.combat.fireWeapon(player.x, player.y, 0, config.WIDX.flame, false);
        expect(sim.rng.getState()).toBe(rng0); // drift is hashed, never drawn
        expect(bullets.length).toBe(3);
        for (const b of bullets) expect(b.life * 900).toBeLessThan(160); // ~135 px reach
        const hp0 = target.hp;
        sim.tick(12);
        expect(target.hp).toBeLessThan(hp0); // the stream bites
        expect(player.hp).toBe(100); // walk-forward guard: the stream never hits its owner
    });

    it('never sprays through a 12 px shop wall', async () => {
        const { sim, config, interiors } = await open();
        const { player, bullets } = sim.state;
        const s = interiors.INTERIORS.find((x) => x.kind === 'gun_shop');
        const inside = interiors.shopToWorld(s, (s.counter.a0 + s.counter.a1) / 2, s.D - 30);
        player.inCar = null;
        player.x = inside.x;
        player.y = inside.y;
        sim.combat.fireWeapon(player.x, player.y, -Math.PI / 2, config.WIDX.flame, true);
        sim.tick(6);
        expect(bullets.length).toBe(0); // every packet died on the shell
    });
});

describe('PR 21 burning ground & the NBFD', () => {
    it('registers a street blaze with the fire dispatch and lets the water jet douse it', async () => {
        const { sim, fire, emergencyMod } = await open();
        const { player, emergency, cars } = sim.state;
        const pool = fire.spawnFirePool(player.x + 90, player.y, { ttl: 6 });
        expect(sim.state.firePools).toContain(pool);
        expect(emergency.fires).toContain(pool);
        emergency.fireCd = 0;
        emergency.scanT = 0.01;
        sim.tick(3);
        const truck = cars.find((c) => c.typeKey === 'firetruck' && c.aiMode === 'rescue');
        expect(truck).toBeTruthy();
        expect(truck.rescue.kind).toBe('fire');
        truck.x = pool.x + 40; // park it beside the blaze and hose it down
        truck.y = pool.y;
        truck.turretAngle = Math.atan2(pool.y - truck.y, pool.x - truck.x);
        const before = pool.burnT;
        emergencyMod.sprayWater(truck, 1 / 60);
        expect(pool.burnT).toBeLessThan(before);
    });

    it('caps active pools and burns them out with no fire record left behind', async () => {
        const { sim, fire } = await open();
        const { player } = sim.state;
        for (let i = 0; i < fire.FIRE_POOL_MAX + 6; i++) fire.spawnFirePool(player.x + i, player.y, { ttl: 0.05 });
        expect(sim.state.firePools.length).toBe(fire.FIRE_POOL_MAX);
        sim.tick(6);
        expect(sim.state.firePools.length).toBe(0);
        expect(sim.state.emergency.fires.length).toBe(0);
    });
});

describe('PR 21 drive-by', () => {
    it('fires the pistol out of the window without ever damaging your own car', async () => {
        const { sim, config } = await open();
        const { player, keys, bullets } = sim.state;
        // A clear avenue lane: the park block here is tree-lined seed by seed, and a trunk at the muzzle would eat the
        // round before the assertion could see it.
        const spot = { x: (MAP_SIZE / 2 + 1.5) * T, y: (MAP_SIZE / 2 - 1.5) * T };
        const car = sim.entities.createCar('hellcrab', spot.x, spot.y, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        player.lastDrivenCar = car;
        player.weaponIdx = config.WIDX.pistol;
        player.ammo[config.WIDX.pistol] = 20;
        const hp0 = car.hp;
        keys.Fire = true;
        sim.tick(1);
        keys.Fire = false;
        expect(player.ammo[config.WIDX.pistol]).toBe(19);
        expect(bullets.length).toBe(1);
        sim.tick(6);
        expect(car.hp).toBe(hp0); // the wing mirror is not a target
    });

    it('keeps the rear 35 degree blind spot out of the arc and auto-aims on mobile', async () => {
        const { sim, config, update } = await open();
        const { player, peds, game } = sim.state;
        const car = sim.entities.createCar('hellcrab', 6200, 2200, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        player.weaponIdx = config.WIDX.pistol;
        player.ammo[config.WIDX.pistol] = 20;
        // a target straight behind the trunk: the window aim is clamped out of the blind cone
        const aimBack = update.driveByAim(car);
        const rel = Math.abs(((aimBack.angle - car.angle + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        expect(rel).toBeLessThanOrEqual((145 * Math.PI) / 180 + 1e-6);
        // mobile: a cop inside the arc is picked automatically (no cursor exists on touch)
        game.touchMode = true;
        const cop = sim.entities.spawnLawPed('cop', car.x + 80, car.y - 140, 0, {});
        peds.push(cop);
        const aim = update.driveByAim(car);
        const want = Math.atan2(cop.y - car.y, cop.x - car.x);
        expect(Math.abs(aim.angle - want)).toBeLessThan(0.4);
        expect(update.driveBySlot()).toBe(config.WIDX.pistol);
        game.touchMode = false;
    });
});

describe('PR 21 enemy weapon drops & hidden stashes', () => {
    it('drops a pistol / shotgun / uzi from the right corpses and expires on its own', async () => {
        const { sim, config, loot, pedsMod } = await open();
        const { peds, pickups, player } = sim.state;
        player.x = 100;
        player.y = 100;
        const cop = spawnPed(pedsMod, peds, 800, 800, { role: 'cop', hp: 10 });
        sim.combat.damagePed(cop, 999, true);
        const pistolDrop = pickups.find(
            (p) => p.kind === 'weapon' && p.slot === config.WIDX.pistol && p.ttl !== undefined
        );
        expect(pistolDrop).toMatchObject({ amount: 10, ttl: 25 });
        const swat = spawnPed(pedsMod, peds, 900, 900, { role: 'swat', hp: 10 });
        sim.combat.damagePed(swat, 999, true);
        expect(
            pickups.find((p) => p.kind === 'weapon' && p.slot === config.WIDX.shotgun && p.ttl !== undefined)
        ).toMatchObject({ amount: 6 });
        const gang = spawnPed(pedsMod, peds, 1000, 1000, { role: 'gangster', hp: 10 });
        sim.combat.damagePed(gang, 999, true);
        expect(
            pickups.find((p) => p.kind === 'weapon' && p.slot === config.WIDX.uzi && p.ttl !== undefined)
        ).toMatchObject({ amount: 20 });
        // a temporary drop never respawns: it burns down and disappears
        pistolDrop.ttl = 0.02;
        sim.tick(3);
        expect(pickups.includes(pistolDrop)).toBe(false);
        expect(loot.WEAPON_DROPS.swat.slot).toBe(config.WIDX.shotgun);
    });

    it('leaves a drop on the ground while the pouch is full, then takes it and removes it', async () => {
        const { sim, config } = await open();
        const { pickups, player } = sim.state;
        player.inCar = null;
        player.ammo[config.WIDX.pistol] = config.WEAPONS[config.WIDX.pistol].maxAmmo;
        const drop = {
            kind: 'weapon',
            slot: config.WIDX.pistol,
            amount: 10,
            x: player.x,
            y: player.y,
            color: '#999',
            seed: 0,
            ttl: 20,
            timer: 0,
            hintT: 0
        };
        pickups.push(drop);
        sim.tick(1);
        expect(pickups.includes(drop)).toBe(true); // AMMO FULL: it stays put (and is never spliced)
        player.ammo[config.WIDX.pistol] = 10;
        sim.tick(1);
        expect(pickups.includes(drop)).toBe(false); // collected: temporary drops vanish
        expect(player.ammo[config.WIDX.pistol]).toBe(20);
    });

    it('keeps permanent world stashes on their own respawn timer', async () => {
        const { sim, config, roadgraph } = await open();
        const { LANDMARKS } = sim.city;
        const { player, pickups } = sim.state;
        const stashes = LANDMARKS.pickups.filter((p) => p.stash);
        expect(stashes).toHaveLength(6);
        expect(new Set(stashes.map((p) => p.slot)).size).toBe(6); // one cache per weapon, no duplicates
        const rocket = stashes.find((p) => p.slot === config.WIDX.rocket);
        expect(rocket.respawn).toBe(180); // the high-risk cache comes back slowest
        for (const st of stashes) {
            expect(st.ttl).toBeUndefined(); // permanent: never expires
            const tx = Math.floor(st.x / T);
            const ty = Math.floor(st.y / T);
            expect(roadgraph.walkNodeAt[ty * MAP_SIZE + tx]).toBeGreaterThanOrEqual(0); // reachable on foot
        }
        const uzi = stashes.find((p) => p.slot === config.WIDX.uzi);
        const ux = Math.floor(uzi.x / T);
        const uy = Math.floor(uzi.y / T);
        expect(ux < 19 || ux > 25 || uy < 35 || uy > 41).toBe(true); // never inside the Galleria superblock
        // collecting a stash arms the respawn timer and keeps the pickup (the molotov cache sits on open pavement;
        // the rocket cache hides beside the parked tank, so its hull would shove the player out of reach)
        const mol = stashes.find((p) => p.slot === config.WIDX.molotov);
        player.inCar = null;
        player.deadTimer = 0;
        player.x = mol.x;
        player.y = mol.y;
        player.ammo[config.WIDX.molotov] = 0;
        const live = pickups.find((p) => p.stash && p.slot === config.WIDX.molotov);
        sim.tick(1);
        expect(live.timer).toBe(90);
        expect(pickups).toContain(live);
        expect(player.ammo[config.WIDX.molotov]).toBe(3);
    });
});

describe('PR 21 Ammo-Rama showroom layout', () => {
    it('lays all nine pads on a clean 3x3 grid inside the floor, clear of shell, door and counter', async () => {
        const { interiors, config } = await open();
        for (const s of interiors.INTERIORS.filter((x) => x.kind === 'gun_shop')) {
            expect(s.racks).toHaveLength(9);
            expect(s.racks.map((r) => r.key)).toEqual(config.SHOP_ITEMS.map((i) => i.key));
            const dMax = s.counter.d0 - 14;
            for (const rk of s.racks) {
                expect(rk.a).toBeGreaterThanOrEqual(40);
                expect(rk.a).toBeLessThanOrEqual(s.L - 40);
                expect(rk.d).toBeGreaterThanOrEqual(40);
                expect(rk.d).toBeLessThanOrEqual(dMax);
            }
            for (let i = 0; i < s.racks.length; i++)
                for (let j = i + 1; j < s.racks.length; j++)
                    expect(Math.hypot(s.racks[i].a - s.racks[j].a, s.racks[i].d - s.racks[j].d)).toBeGreaterThanOrEqual(
                        40
                    ); // zones (r=20) never overlap
            const sg = s.zones.find((z) => z.key === 'shotgun');
            expect(sg.price).toBe(900); // the shotgun is a real, purchasable pad now
            expect(sg.grant).toBe(16);
        }
    });
});

describe('PR 21 Wasted vs Busted retention', () => {
    it('keeps the arsenal on WASTED! but strips it to fists on BUSTED! unless bailed out', async () => {
        const { sim, config } = await open();
        const { player } = sim.state;
        player.cash = 1000;
        player.ammo[config.WIDX.uzi] = 120;
        player.ammo[config.WIDX.rocket] = 4;
        sim.combat.triggerWastedOrBusted('WASTED!');
        sim.tick(200);
        expect(player.ammo[config.WIDX.uzi]).toBe(120); // hospital keeps your guns
        expect(player.ammo[config.WIDX.rocket]).toBe(4);

        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(player.weaponIdx).toBe(config.WIDX.fist);
        expect(Array.from(player.ammo)).toEqual([Infinity, 0, 0, 0, 0, 0, 0, 0]);

        player.jailCards = 1;
        player.ammo[config.WIDX.uzi] = 90;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(player.ammo[config.WIDX.uzi]).toBe(90); // a bail card saves the lot
        expect(player.jailCards).toBe(0);
    });
});

describe('PR 21 end-to-end hazards', () => {
    it('an uzi drive-by on a phone actually hits a cop inside the arc', async () => {
        const { sim, config, pedsMod } = await open();
        const { player, keys, peds, game } = sim.state;
        const car = sim.entities.createCar('bumbler', 6200, 2200, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        player.lastDrivenCar = car;
        player.weaponIdx = config.WIDX.uzi;
        player.ammo[config.WIDX.uzi] = 60;
        game.touchMode = true; // no cursor: the smart auto-target drives the aim
        const cop = spawnPed(pedsMod, peds, car.x + 70, car.y - 110, { role: 'cop', hp: 100 });
        const hp0 = cop.hp;
        keys.Fire = true;
        sim.tick(30);
        keys.Fire = false;
        expect(cop.hp).toBeLessThan(hp0);
        expect(player.ammo[config.WIDX.uzi]).toBeLessThan(60);
        game.touchMode = false;
    });

    it('a burning pool cooks a car parked in it', async () => {
        const { sim, fire } = await open();
        const px = sim.state.player.x + 260;
        const py = sim.state.player.y;
        const car = sim.entities.createCar('bumbler', px, py, 0, 'parked');
        sim.entities.addCar(car);
        const hp0 = car.hp;
        fire.spawnFirePool(px, py, { ttl: 6 });
        sim.tick(120); // 2 s of standing in the fire
        expect(car.hp).toBeLessThan(hp0);
    });
});
