import { describe, expect, it } from 'vitest';
import { RIVER } from '../src/river.js';
import { boot } from './harness.js';

const DT = 1 / 60;
const round = (v) => Math.round(v * 1000) / 1000;
const lcg = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

// --- the pre-ECS bullet loop, verbatim, on plain objects with plain all-pairs scans: the oracle ---
async function legacyStep(sim, list, dt) {
    const { peds, cars, player, particles } = sim.state;
    const { isWallAt } = sim.city;
    const { damagePed, damagePlayer, destroyCar, triggerExplosion } = sim.combat;
    const { maybePopByBullet } = await import('../src/lawforce.js');
    const { audio } = await import('../src/sim/audio.js');
    for (let i = list.length - 1; i >= 0; i--) {
        const b = list[i];
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.life -= dt;
        let hit = false;
        if (isWallAt(b.x, b.y, 3)) {
            hit = true;
            audio.impact(b.x, b.y, 'wall');
        }
        if (!hit) {
            for (const p of peds) {
                if (Math.hypot(p.x - b.x, p.y - b.y) < 14) {
                    if (!b.explosive) {
                        damagePed(p, b.damage, b.fromPlayer);
                        audio.impact(p.x, p.y, 'flesh');
                    }
                    hit = true;
                    break;
                }
            }
        }
        if (!hit) {
            for (const c of cars) {
                if (c.hp <= 0 || (b.fromPlayer && c === player.inCar)) continue;
                if (Math.hypot(c.x - b.x, c.y - b.y) < c.spec.w * 0.75) {
                    if (!b.explosive) {
                        audio.impact(c.x, c.y, 'metal');
                        c.hp -= b.damage;
                        maybePopByBullet(c, b);
                        if (c.hp <= 0) destroyCar(c, b.fromPlayer);
                    }
                    hit = true;
                    break;
                }
            }
        }
        if (!hit && !b.fromPlayer && player.deadTimer <= 0) {
            if (player.inCar) {
                if (Math.hypot(player.inCar.x - b.x, player.inCar.y - b.y) < 26) {
                    player.inCar.hp -= b.damage * 0.5;
                    hit = true;
                }
            } else if (Math.hypot(player.x - b.x, player.y - b.y) < 13) {
                damagePlayer(b.damage * 0.45);
                hit = true;
            }
        }
        if (b.explosive) particles.spawn(b.x, b.y, 0, 0, 5, '#cbd5e1', 0.2);
        if (hit || b.life <= 0) {
            if (b.explosive) triggerExplosion(b.x, b.y, 135, b.fromPlayer);
            list.splice(i, 1);
        }
    }
}

const SPEED = 780;
const shot = (x, y, ang, o = {}) => ({
    x,
    y,
    vx: Math.cos(ang) * (o.speed ?? SPEED),
    vy: Math.sin(ang) * (o.speed ?? SPEED),
    damage: o.damage ?? 34,
    explosive: !!o.explosive,
    fromPlayer: o.fromPlayer ?? true,
    life: o.life ?? 0.55
});

// Each scenario places things in a freshly booted world and returns the bullets to fire
const SCENARIOS = {
    pedInFront(sim) {
        const { peds, player } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        // two civilians one behind the other on the line of fire: the first one along the list must take the hit
        peds[0].x = sp.x + 150;
        peds[0].y = sp.y;
        peds[1].x = sp.x + 160;
        peds[1].y = sp.y + 4;
        return Array.from({ length: 6 }, (_, i) => shot(sp.x + 20 - i * 15, sp.y, 0));
    },
    carInFront(sim) {
        const { cars, player } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        const car = cars.find((c) => c.typeKey === 'bumbler') ?? cars[5];
        car.x = sp.x + 230;
        car.y = sp.y;
        car.angle = 0;
        car.hp = 120;
        return Array.from({ length: 12 }, (_, i) =>
            shot(sp.x + 20, sp.y + (i % 3) * 8 - 8, 0, { damage: 34 + (i % 2) * 10 })
        );
    },
    intoWall(sim) {
        const { mapGrid } = sim.state;
        let wall;
        for (let y = 5; y < 55 && !wall; y++)
            for (let x = 5; x < 55 && !wall; x++)
                if (mapGrid[y][x] === sim.config.T_BLDG && !sim.state.bldgMeta[y][x].fp)
                    wall = { x: (x + 0.5) * 144, y: (y + 0.5) * 144 };
        return [shot(wall.x - 300, wall.y, 0), shot(wall.x, wall.y, 0), shot(wall.x, wall.y - 300, Math.PI / 2)];
    },
    enemyAtPlayer(sim) {
        const { player } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        player.hp = 100;
        player.armor = 20;
        return [0, 1, 2, 3].map((i) => shot(sp.x - 200, sp.y + i - 1, 0, { fromPlayer: false, damage: 22 }));
    },
    enemyAtPlayerCar(sim) {
        const { player, cars } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        const car = cars.find((c) => c.typeKey === 'hellcrab');
        car.x = sp.x;
        car.y = sp.y;
        car.aiMode = 'player';
        player.inCar = car;
        player.x = sp.x;
        player.y = sp.y;
        return [0, 1, 2].map((i) => shot(sp.x - 200, sp.y + i * 3, 0, { fromPlayer: false, damage: 34 }));
    },
    rockets(sim) {
        const { peds, cars, player } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x - 400;
        player.y = sp.y;
        peds[0].x = sp.x + 100;
        peds[0].y = sp.y;
        cars[6].x = sp.x + 140;
        cars[6].y = sp.y + 30;
        return [
            shot(sp.x - 100, sp.y, 0, { speed: 520, damage: 250, explosive: true, life: 0.8 }), // hits the ped
            shot(sp.x - 100, sp.y - 400, 0, { speed: 520, damage: 250, explosive: true, life: 0.05 }) // expires in open air
        ];
    },
    ownCarIsTransparent(sim) {
        const { player, cars } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        const car = cars.find((c) => c.typeKey === 'hellcrab');
        car.x = sp.x;
        car.y = sp.y;
        player.inCar = car;
        player.x = sp.x;
        player.y = sp.y;
        return [shot(sp.x - 10, sp.y, 0), shot(sp.x + 40, sp.y, Math.PI)];
    },
    crowd(sim) {
        const { peds, cars, player } = sim.state;
        const rnd = lcg(42);
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        // pull a crowd and some traffic into one spot, then spray it
        peds.slice(0, 14).forEach((p) => {
            p.x = sp.x + 100 + rnd() * 120;
            p.y = sp.y + (rnd() - 0.5) * 100;
        });
        cars.slice(8, 12).forEach((c) => {
            c.x = sp.x + 160 + rnd() * 100;
            c.y = sp.y + (rnd() - 0.5) * 90;
        });
        return Array.from({ length: 40 }, () =>
            shot(sp.x + rnd() * 30, sp.y + (rnd() - 0.5) * 20, (rnd() - 0.5) * 0.5, {
                damage: 22 + Math.floor(rnd() * 3) * 12,
                fromPlayer: rnd() < 0.8,
                explosive: rnd() < 0.08,
                life: 0.2 + rnd() * 0.4
            })
        );
    }
};

function outcome(sim, remaining) {
    const { peds, cars, player, particles } = sim.state;
    return {
        peds: peds.slice(0, 20).map((p) => round(p.hp)),
        cars: cars.slice(0, 14).map((c) => [round(c.hp), c.poppedTires | 0]),
        player: [round(player.hp), round(player.armor), player.score, player.deadTimer],
        particles: particles.count,
        events: sim.events.totals(),
        casualties: sim.state.emergency.casualties.length,
        decals: sim.decals.decalCount(),
        timers: sim.timers.pendingTimers(),
        rng: sim.rng.getState(),
        left: remaining.map((b) => [round(b.x), round(b.y), round(b.life)])
    };
}

async function run(name, mode) {
    const sim = await boot(1997);
    const specs = SCENARIOS[name](sim);
    sim.events.resetCounts();
    sim.events.clear();
    const { carHash } = await import('../src/world/spatial.js');
    const ecs = await import('../src/ecs/world.js');
    const { updateBullets } = await import('../src/ecs/bullets.js');
    if (mode === 'ecs') {
        for (const s of specs) ecs.spawnBullet(s.x, s.y, s.vx, s.vy, s.damage, s.explosive, s.fromPlayer, s.life);
        for (let i = 0; i < 45; i++) {
            carHash.build(sim.state.cars);
            updateBullets(DT);
        }
        return outcome(sim, ecs.bullets);
    }
    const list = specs.map((s) => ({ ...s }));
    for (let i = 0; i < 45; i++) await legacyStep(sim, list, DT);
    return outcome(sim, list);
}

describe('ECS bullets match the legacy bullet loop on scripted shots', () => {
    for (const name of Object.keys(SCENARIOS)) {
        it(name, async () => {
            const legacy = await run(name, 'legacy');
            const ecs = await run(name, 'ecs');
            expect(ecs).toEqual(legacy);
        });
    }

    it('the scenarios really exercise every hit type', async () => {
        const hits = {};
        for (const name of Object.keys(SCENARIOS)) {
            const o = await run(name, 'ecs');
            for (const [k, n] of Object.entries(o.events)) hits[k] = (hits[k] ?? 0) + n;
        }
        expect(hits.impact).toBeGreaterThan(10); // walls, flesh and metal
        expect(hits.explosion).toBeGreaterThan(0);
        const ped = await run('pedInFront', 'ecs');
        expect(ped.peds[0]).toBeLessThan(25); // the nearer ped took it
        const car = await run('carInFront', 'ecs');
        expect(car.cars.some(([hp]) => hp < 120)).toBe(true);
        const enemy = await run('enemyAtPlayer', 'ecs');
        expect(enemy.player[0] + enemy.player[1]).toBeLessThan(120);
    });
});

describe('bullet entities and the legacy view', () => {
    it('spawnBullet fills the view immediately, in spawn order, with plain objects', async () => {
        await boot(1997, { populate: false });
        const w = await import('../src/ecs/world.js');
        const { bullets } = await import('../src/state.js');
        expect(bullets).toBe(w.bullets); // the legacy `bullets` export IS the view
        w.spawnBullet(10, 20, 100, 0, 34, false, true, 0.5, 1);
        w.spawnBullet(30, 40, 0, 100, 250, true, false, 0.8, 3);
        expect(bullets.map((b) => [b.x, b.y, b.vx, b.vy, b.damage, b.explosive, b.fromPlayer, b.life])).toEqual([
            [10, 20, 100, 0, 34, false, true, 0.5],
            [30, 40, 0, 100, 250, true, false, 0.8]
        ]);
        expect(Object.getPrototypeOf(bullets[0])).toBe(Object.prototype);
        expect(w.Identity.kind[bullets[0].eid]).toBe(w.KIND.BULLET);
        expect(w.Projectile.weapon[bullets[1].eid]).toBe(3);
        expect(w.Projectile.flags[bullets[1].eid]).toBe(w.PJ.EXPLOSIVE);
    });

    it('processes newest-first even after removals reshuffle the bitECS query array', async () => {
        await boot(1997, { populate: false });
        const w = await import('../src/ecs/world.js');
        const ids = Array.from({ length: 8 }, (_, i) => w.spawnBullet(i, 0, 0, 0, 1, false, true, 9));
        w.removeBullet(ids[2]);
        w.removeBullet(ids[5]);
        const extra = w.spawnBullet(99, 0, 0, 0, 1, false, true, 9); // recycles a freed entity id
        const order = Array.from(w.bulletsNewestFirst()).map((e) => w.Position.x[e]);
        expect(order).toEqual([99, 7, 6, 4, 3, 1, 0]);
        expect(w.bullets.map((b) => b.x)).toEqual([0, 1, 3, 4, 6, 7, 99]);
        expect(extra).toBeGreaterThan(0);
    });

    it('the view follows the entities each step and exposes the previous pose', async () => {
        const sim = await boot(1997, { populate: false });
        const w = await import('../src/ecs/world.js');
        const { updateBullets } = await import('../src/ecs/bullets.js');
        const e = w.spawnBullet(100, 100, 600, 0, 34, false, true, 1);
        w.stampBulletsPrev();
        updateBullets(DT);
        const v = w.bullets[0];
        expect(v.x).toBeCloseTo(110, 9);
        expect(v.px0).toBe(100);
        expect(v.life).toBeCloseTo(1 - DT, 12);
        expect(w.Position.x[e]).toBe(v.x);
        expect(sim.state.bullets).toBe(w.bullets);
    });

    it('caps live bullets at 512 and frees slots as bullets die', async () => {
        await boot(1997, { populate: false });
        const w = await import('../src/ecs/world.js');
        const { updateBullets } = await import('../src/ecs/bullets.js');
        for (let i = 0; i < w.BULLET_CAP; i++)
            expect(w.spawnBullet(10, 10, 0, 0, 1, false, true, 0.01)).toBeGreaterThan(0);
        expect(w.spawnBullet(10, 10, 0, 0, 1, false, true, 1)).toBe(0);
        expect(w.liveBulletCount()).toBe(512);
        updateBullets(DT); // all of them were out of life
        expect(w.liveBulletCount()).toBe(0);
        expect(w.bullets.length).toBe(0);
        expect(w.spawnBullet(10, 10, 0, 0, 1, false, true, 1)).toBeGreaterThan(0);
    });

    it('populateWorld (restart) clears every bullet and view object', async () => {
        const sim = await boot(1997);
        const w = await import('../src/ecs/world.js');
        for (let i = 0; i < 5; i++) w.spawnBullet(i, 0, 0, 0, 1, false, true, 5);
        sim.entities.populateWorld();
        expect(w.liveBulletCount()).toBe(0);
        expect(sim.state.bullets.length).toBe(0);
        expect(Array.from(w.bulletsNewestFirst())).toEqual([]);
    });

    it('a pistol shot through the full update() travels, hits and disappears', async () => {
        const sim = await boot(1997);
        const { player, peds, keys } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        player.angle = 0;
        player.weaponIdx = 1;
        peds[0].x = sp.x + 200;
        peds[0].y = sp.y;
        peds[0].panicTimer = 0;
        peds[0].speed = 0; // stand still so the shot cannot miss
        for (const p of peds.slice(1)) {
            p.x = 8000; // aim assist retargets to the nearest ped in the cone: leave only one
            p.y = 8000;
        }
        const target = peds[0]; // it dies and leaves the list, so keep the reference
        const hp0 = target.hp;
        keys.Fire = true;
        sim.tick(1);
        keys.Fire = false;
        expect(sim.state.bullets.length).toBe(1);
        sim.tick(30);
        expect(sim.state.bullets.length).toBe(0);
        expect(target.hp).toBeLessThan(hp0);
    });
});

describe('Ref handles', () => {
    it('packRef is unsigned, round-trips, and keeps eid 0 distinct from the null Ref', async () => {
        const r = await import('../src/ecs/refs.js');
        const big = r.packRef(4095, 123);
        expect(big).toBeGreaterThan(0x7fffffff); // bit 31 set: must not go negative
        expect(big).toBeGreaterThan(0);
        expect([r.refGen(big), r.refEid(big)]).toEqual([4095, 123]);
        const zero = r.packRef(1, 0); // eid 0 is a legal entity id...
        expect(zero).not.toBe(0); // ...and its Ref is not the null Ref
        expect(r.refEid(zero)).toBe(0);
        expect(r.isLive(0)).toBe(false);
    });

    it('generations wrap inside 1..4095 and make stale refs dead', async () => {
        const r = await import('../src/ecs/refs.js');
        const eid = 77;
        const ref = r.refOf(eid);
        expect(r.isLive(ref)).toBe(true);
        r.bumpGen(eid);
        expect(r.isLive(ref)).toBe(false);
        expect(r.isLive(r.refOf(eid))).toBe(true);
        r.Gen[eid] = 4095;
        r.bumpGen(eid);
        expect(r.Gen[eid]).toBe(1); // wraps to 1, never 0
        for (let i = 0; i < 9000; i++) {
            r.bumpGen(eid);
            expect(r.Gen[eid]).toBeGreaterThanOrEqual(1);
            expect(r.Gen[eid]).toBeLessThanOrEqual(4095);
        }
    });

    it('removed bullets invalidate their refs', async () => {
        await boot(1997, { populate: false });
        const w = await import('../src/ecs/world.js');
        const r = await import('../src/ecs/refs.js');
        const e = w.spawnBullet(1, 1, 0, 0, 1, false, true, 5);
        const ref = w.bulletRef(e);
        expect(r.isLive(ref)).toBe(true);
        w.removeBullet(e);
        expect(r.isLive(ref)).toBe(false);
    });
});

describe('barge containers block projectiles', () => {
    // Put the hull over open water so the deck/container surfaces are the only thing in the way (container A at 5636).
    async function hullSim() {
        const sim = await boot(1997);
        const bg = await import('../src/sim/barge.js');
        bg.barge.x = RIVER.center;
        bg.barge.y = 40 * 144; // 5760: container A centre at 5636, spans 5594..5678
        bg.barge.moored = null;
        return { sim, bg };
    }

    // Fire one round through the world and return whether it survived.
    async function fireOne({ sim }, x, y, vx, vy, elevated = false, steps = 40) {
        const w = await import('../src/ecs/world.js');
        const { updateBullets } = await import('../src/ecs/bullets.js');
        const { carHash } = await import('../src/world/spatial.js');
        for (const e of Array.from(w.bulletsNewestFirst())) w.removeBullet(e);
        const e = w.spawnBullet(x, y, vx, vy, 34, false, true, 2, 0, elevated);
        for (let i = 0; i < steps && w.liveBulletCount() > 0; i++) {
            w.stampBulletsPrev();
            carHash.build(sim.state.cars);
            updateBullets(DT);
        }
        return { alive: w.liveBulletCount(), x: w.Position.x[e] };
    }

    it('steel stops a bullet on every approach (N->S, W->E, E->W)', async () => {
        const ctx = await hullSim();
        // container A centre (RIVER.center, 5636), spans x 4082..4126, y 5594..5678
        expect((await fireOne(ctx, RIVER.center, 5500, 0, 840)).alive).toBe(0); // north -> south
        expect((await fireOne(ctx, RIVER.hingeW, 5636, 840, 0)).alive).toBe(0); // west -> east
        expect((await fireOne(ctx, RIVER.hingeE, 5636, -840, 0)).alive).toBe(0); // east -> west
    });

    it('a close-range muzzle already inside the box does not tunnel through', async () => {
        const ctx = await hullSim();
        expect((await fireOne(ctx, RIVER.center - 14, 5636, 840, 0)).alive).toBe(0); // muzzle inside, heading east
        expect((await fireOne(ctx, RIVER.center + 14, 5636, -840, 0)).alive).toBe(0); // muzzle inside, heading west
    });

    it('a round fired from a container roof rides above the steel', async () => {
        const ctx = await hullSim();
        expect((await fireOne(ctx, RIVER.center, 5636, 840, 0, true, 8)).alive).toBeGreaterThan(0); // ELEVATED clears the box
    });

    it('never reaches a ped behind the container, and registers a metal impact', async () => {
        const ctx = await hullSim();
        const ped = ctx.sim.state.peds[0];
        ped.x = RIVER.center;
        ped.y = 5720; // 42 px behind the container's south face
        ped.hp = 100;
        ctx.sim.events.resetCounts();
        expect((await fireOne(ctx, RIVER.center, 5480, 0, 700)).alive).toBe(0);
        expect(ped.hp).toBe(100);
        expect(ctx.sim.events.count('impact')).toBeGreaterThan(0);
    });

    it('steel containers block line of sight but open water does not', async () => {
        const { sim } = await hullSim();
        expect(sim.city.hasLineOfSight(RIVER.center, 5500, RIVER.center, 5780)).toBe(false); // straight across container A
        expect(sim.city.hasLineOfSight(RIVER.center, 5400, RIVER.center, 5550)).toBe(true); // short ray clear of every container
    });
});
