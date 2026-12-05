import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// PR 15: survivable speed-tiered impacts, defensive traffic braking, TTC street smarts and human attention variance

// First straight stretch of east-west avenue: two road tiles in a row
function roadSpot(sim) {
    const { TILE, MAP_SIZE, T_ROAD_H } = sim.config;
    const { mapGrid } = sim.state;
    for (let ty = 2; ty < MAP_SIZE - 2; ty++)
        for (let tx = 2; tx < MAP_SIZE - 6; tx++)
            if (mapGrid[ty][tx] === T_ROAD_H && mapGrid[ty][tx + 1] === T_ROAD_H)
                return { tx, ty, x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE };
    return null;
}

// A dry, controller-free sim on an empty avenue: one coasting car, one civilian standing at its bumper
async function impactScene(speed, { typeKey = 'bumbler', angle = 0 } = {}) {
    const sim = await boot(1997, { populate: false });
    const { weather } = await import('../src/sim/weather.js');
    weather.override = 0;
    weather.wet01 = 0;
    const spot = roadSpot(sim);
    expect(spot).not.toBeNull();
    const { player } = sim.state;
    player.x = spot.x - 2000;
    player.y = spot.y - 2000;
    const car = sim.entities.createCar(typeKey, spot.x, spot.y, angle, 'parked');
    sim.entities.addCar(car);
    const ped = sim.entities.spawnRandomPed('civilian');
    ped.x = car.x + Math.cos(angle) * (car.spec.l / 2 + 3);
    ped.y = car.y + Math.sin(angle) * (car.spec.l / 2 + 3);
    ped.angle = angle;
    ped.speed = 0;
    car.speed = speed;
    car.vx = Math.cos(angle) * speed;
    car.vy = Math.sin(angle) * speed;
    return { sim, car, ped };
}

describe('car-on-ped impact tiers', () => {
    it('the tier formulas are continuous and hit the documented checkpoints', async () => {
        const { impactDamage, impactKick } = await import('../src/update.js');
        expect(impactDamage(0)).toBe(0);
        expect(impactDamage(45)).toBe(0); // CAR_HIT_SPEED alone no longer hurts anyone
        expect(impactDamage(69.9)).toBe(0);
        expect(impactDamage(70)).toBeCloseTo(6);
        expect(impactDamage(184.9)).toBeCloseTo(16, 1);
        expect(impactDamage(185)).toBeCloseTo(28);
        expect(impactDamage(300)).toBeCloseTo(28 + 122 * (115 / 235), 5);
        expect(impactDamage(420)).toBe(150);
        expect(impactDamage(540)).toBe(150); // capped
        // a healthy 25 HP civilian always survives the fender-bender tier, and never survives the plow tier
        for (let v = 70; v < 185; v += 1) expect(impactDamage(v)).toBeLessThan(25);
        for (let v = 185; v <= 540; v += 5) expect(impactDamage(v)).toBeGreaterThanOrEqual(25);
        expect(impactKick(60)).toBeLessThan(impactKick(120));
        expect(impactKick(120)).toBeLessThan(impactKick(300));
    });

    it('tier 1: a slow bumper tap shoves the ped clear with zero damage', async () => {
        const { sim, ped } = await impactScene(60);
        sim.tick(1);
        expect(ped.hp).toBe(25);
        expect(ped.knockdownT).toBe(0);
        expect(ped.hurtCd).toBe(0);
        expect(Math.hypot(ped.kbx, ped.kby)).toBeGreaterThan(50); // cleanly shoved, mostly sideways
        expect(sim.state.impact.nudges).toBe(1);
        expect(sim.state.impact.knockdowns).toBe(0);
        expect(sim.state.emergency.casualties.length).toBe(0);
        sim.tick(60);
        expect(ped.hp).toBe(25);
    });

    it('tier 2: a braking traffic hit knocks the ped down but leaves them alive', async () => {
        const { sim, ped } = await impactScene(150);
        sim.tick(1);
        expect(ped.hp).toBeGreaterThan(8);
        expect(ped.hp).toBeLessThan(20);
        expect(ped.knockdownT).toBeGreaterThan(0.9);
        expect(ped.hurtCd).toBeCloseTo(0.65, 1);
        expect(sim.state.impact.knockdowns).toBe(1);
        expect(sim.state.impact.plows).toBe(0);
        expect(sim.state.emergency.casualties.length).toBe(0);
        // stunned on the ground: no walking while knockdownT runs, then they get up and hurry off
        const x = ped.x;
        const y = ped.y;
        sim.tick(30);
        expect(Math.hypot(ped.x - x, ped.y - y)).toBeLessThan(70); // only the shove carries them, no fresh stride
        expect(ped.knockdownT).toBeGreaterThan(0.5);
        expect(ped.hp).toBeGreaterThan(0);
        sim.tick(120);
        expect(ped.hp).toBeGreaterThan(0);
        expect(ped.knockdownT).toBe(0);
    });

    it('tier 3: a floored car still splatters, with blood and a casualty', async () => {
        const { sim, ped } = await impactScene(300);
        const before = sim.decals.decalCount();
        sim.tick(1);
        expect(ped.hp).toBeLessThanOrEqual(0);
        expect(sim.state.impact.plows).toBe(1);
        expect(sim.state.emergency.casualties.length).toBe(1);
        expect(sim.decals.decalCount()).toBeGreaterThan(before); // blood + corpse
        sim.tick(1); // the body is reaped
        expect(ped.eid).toBe(0);
    });

    it('the hurt window stops a hull from damaging the same ped on consecutive frames', async () => {
        const { sim, car, ped } = await impactScene(120);
        ped.hurtCd = 0;
        sim.tick(1);
        const once = ped.hp;
        expect(once).toBeGreaterThan(8);
        expect(once).toBeLessThan(20);
        // shove them straight back under the bumper with the immunity still running
        ped.kbx = ped.kby = 0;
        ped.x = car.x + car.spec.l / 2 + 3;
        ped.y = car.y;
        ped.hurtCd = 0.6;
        sim.tick(10);
        expect(ped.hp).toBe(once);
        expect(sim.state.impact.knockdowns).toBe(1);
    });
});

describe('defensive traffic braking', () => {
    it('the stopping lookahead grows with speed and shrinks with grip', async () => {
        const { stoppingDist } = await import('../src/ai.js');
        expect(stoppingDist(0, 1)).toBe(95);
        expect(stoppingDist(120, 1)).toBe(95);
        expect(stoppingDist(200, 1)).toBeCloseTo(128);
        expect(stoppingDist(245, 1)).toBeCloseTo(168, 0);
        // a soaked road (trac 0.55) needs ~1.8x the braking distance, a soaked bridge deck (0.42) more still
        const braking = (v, t) => stoppingDist(v, t) - 48; // strip the 48 px reaction cushion
        expect(braking(200, 0.55) / braking(200, 1)).toBeCloseTo(1 / 0.55, 2);
        expect(braking(245, 0.42) / braking(245, 1)).toBeCloseTo(1 / 0.42, 2);
        expect(stoppingDist(245, 0.55)).toBeGreaterThan(stoppingDist(245, 1) * 1.5);
        expect(stoppingDist(245, 0.42)).toBeGreaterThan(stoppingDist(245, 0.55));
    });

    it('a traffic car pulls up short of a pedestrian standing in its lane', async () => {
        const sim = await boot(1997, { populate: false });
        const { weather } = await import('../src/sim/weather.js');
        const { isDistracted, carSeed } = await import('../src/sim/human.js');
        weather.override = 0;
        weather.wet01 = 0;
        const spot = roadSpot(sim);
        const laneY = sim.city.getLaneCoord(spot.ty, 0); // the right-hand lane an eastbound car holds
        const { player } = sim.state;
        player.x = spot.x - 2000;
        player.y = spot.y - 2000;
        const car = sim.entities.createCar('bumbler', spot.x, laneY, 0, 'traffic');
        // Pin an alert driver (the distraction system is exercised by its own test): id -> temperament + attention
        for (car.id = 1; [0, 0.5, 1, 1.5, 2, 2.5, 3].some((t) => isDistracted(carSeed(car), t)); car.id++);
        car.roadDir = car.nextRoadDir = 0;
        car.cruiseSpeed = 200;
        car.speed = 200;
        car.vx = 200;
        car.vy = 0;
        sim.entities.addCar(car);
        const ped = sim.entities.spawnRandomPed('civilian');
        ped.x = car.x + 200;
        ped.y = laneY;
        ped.angle = 0;
        ped.speed = 0;

        // Pin the walker so the dodge reflex cannot move them: this test is about the car's brakes, not their legs
        const px = ped.x;
        const ly = ped.y;
        sim.tick(60, () => {
            ped.x = px;
            ped.y = ly;
        });
        expect(Math.hypot(car.vx, car.vy)).toBeLessThan(40); // pulled up
        expect(car.x).toBeLessThan(ped.x - 10); // without touching them
        expect(ped.hp).toBe(25);
        expect(sim.state.impact.nudges + sim.state.impact.knockdowns).toBe(0);
    });
});

describe('street-smart pedestrians', () => {
    // A sidewalk tile immediately west of a junction tile, where a step east enters the crossing
    function curbSpot(sim) {
        const { TILE, MAP_SIZE, T_ROAD_X, T_PAVEMENT } = sim.config;
        const { mapGrid } = sim.state;
        // A real crossing: the junction must be a full 4-way (the layout now has 3-arm T-junctions everywhere, and a
        // ped crossing a T stem is a different gate), with pavement on the west side to stand on.
        const isRoad = (t) => t >= 3 && t <= 5;
        for (let ty = 2; ty < MAP_SIZE - 2; ty++)
            for (let tx = 3; tx < MAP_SIZE - 2; tx++)
                if (
                    mapGrid[ty][tx] === T_ROAD_X &&
                    mapGrid[ty][tx - 1] === T_PAVEMENT &&
                    isRoad(mapGrid[ty][tx + 1]) &&
                    isRoad(mapGrid[ty - 1][tx]) &&
                    isRoad(mapGrid[ty + 1][tx])
                ) {
                    const px = tx * TILE - 0.5; // a stride east (0.7-0.9 px) lands in the junction tile
                    const py = (ty + 0.5) * TILE;
                    if (sim.city.isSolidAt(px, py, 9)) continue;
                    return { tx, ty, px, py };
                }
        return null;
    }

    it('waits on the curb while a car is on a collision course, then crosses when the road is clear', async () => {
        const sim = await boot(1997, { populate: false });
        const { weather } = await import('../src/sim/weather.js');
        const { isDistracted } = await import('../src/sim/human.js');
        weather.override = 0;
        weather.wet01 = 0;
        const spot = curbSpot(sim);
        expect(spot).not.toBeNull();
        const { player } = sim.state;
        // Close enough that the parked test car stays inside the ACTIVE simulation bubble (parked cars further
        // out are shelved into tier records and drop out of the collision/AI hashes by design)
        player.x = spot.px - 700;
        player.y = spot.py;
        const car = sim.entities.createCar('bumbler', spot.px - 220, spot.py, 0, 'parked');
        sim.entities.addCar(car);
        // The script pins the walker at the curb and the car on its approach, so only the crossing gate can move
        // the ped's tile: a step east is the single thing being tested. A fresh walker per run keeps the two runs
        // independent (a shared one would carry its wait/commit timers across).
        const run = (withCar, seed) => {
            const ped = sim.entities.spawnRandomPed('civilian');
            ped.traitSeed = seed;
            let onRoad = false;
            for (let i = 0; i < 150; i++) {
                ped.x = spot.px;
                ped.y = spot.py;
                ped.angle = 0; // facing the crossing
                ped.speed = 46;
                ped.traitSeed = seed;
                car.x = spot.px - 220; // bearing down at 250 px/s: TTC ~0.85 s
                car.vx = withCar ? 250 : 0;
                car.vy = 0;
                sim.tick(1);
                if (sim.city.tileAtWorld(ped.x, ped.y) === sim.config.T_ROAD_X) onRoad = true;
            }
            return onRoad;
        };

        // Find a walker that behaves like a pedestrian: paying attention for the whole 2.5 s (the distraction window is
        // its own test) and willing to step off the curb on a clear road. Temperament is a pure function of the seed, and
        // a layout change shifts which seed gets which temperament, so the precondition is searched rather than assumed.
        // The search also re-checks both behaviours, because every run advances the world and the traffic around the
        // chosen crossing differs from one attempt to the next.
        const attentive = (s) => ![0, 0.5, 1, 1.5, 2, 2.5].some((t) => isDistracted(s, t));
        let awake = null;
        for (let s = 1; s < 24 && awake === null; s++) {
            if (!attentive(s)) continue;
            if (run(true, s)) continue; // must look both ways and stay on the curb
            if (!run(false, s)) continue; // must step off the curb once the road is clear
            awake = s;
        }
        expect(awake).not.toBeNull(); // something has to walk like a pedestrian
    }, 20000);

    it('a momentarily distracted walker steps out on far traffic — the believable near-miss', async () => {
        const sim = await boot(1997, { populate: false });
        const { weather } = await import('../src/sim/weather.js');
        const { isDistracted } = await import('../src/sim/human.js');
        weather.override = 0;
        weather.wet01 = 0;
        const spot = curbSpot(sim);
        const { player } = sim.state;
        player.x = spot.px - 700;
        player.y = spot.py;
        const car = sim.entities.createCar('bumbler', spot.px - 220, spot.py, 0, 'parked');
        sim.entities.addCar(car);
        const ped = sim.entities.spawnRandomPed('civilian');
        // A seed that is glued to its pager right now
        let dazed = 1;
        while (!isDistracted(dazed, 0) || !isDistracted(dazed, 0.5) || !isDistracted(dazed, 1)) dazed++;

        let onRoad = false;
        for (let i = 0; i < 150 && !onRoad; i++) {
            ped.x = spot.px;
            ped.y = spot.py;
            ped.angle = 0;
            ped.speed = 46;
            ped.traitSeed = dazed;
            car.x = spot.px - 220;
            car.vx = 250; // same approach that a paying-attention walker waits out
            car.vy = 0;
            sim.tick(1);
            if (sim.city.tileAtWorld(ped.x, ped.y) === sim.config.T_ROAD_X) onRoad = true;
        }
        expect(onRoad).toBe(true);
    }, 20000);

    it('a panicked pedestrian prefers the sidewalk and never sprints into an ordinary traffic lane', async () => {
        const sim = await boot(1997, { populate: false });
        const { TILE, MAP_SIZE, T_PAVEMENT, T_ROAD_H, T_ROAD_V, T_ROAD_X } = sim.config;
        const road = (t) => t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
        // a pavement tile whose neighbour in +x is asphalt
        let spot = null;
        for (let ty = 2; ty < MAP_SIZE - 2 && !spot; ty++)
            for (let tx = 2; tx < MAP_SIZE - 3 && !spot; tx++) {
                if (sim.state.mapGrid[ty][tx] !== T_PAVEMENT || !road(sim.state.mapGrid[ty][tx + 1])) continue;
                const px = (tx + 0.5) * TILE;
                const py = (ty + 0.5) * TILE;
                if (sim.city.isSolidAt(px, py, 9)) continue;
                spot = { px, py };
            }
        expect(spot).not.toBeNull();
        const { player } = sim.state;
        player.x = spot.px - 2000;
        player.y = spot.py;
        const ped = sim.entities.spawnRandomPed('civilian');
        ped.x = spot.px;
        ped.y = spot.py;
        ped.angle = 0; // straight at the asphalt
        const x0 = ped.x;
        let steppedOnRoad = false;
        for (let i = 0; i < 180; i++) {
            ped.panicTimer = 30; // keep it panicking
            sim.tick(1);
            if (road(sim.city.tileAtWorld(ped.x, ped.y))) steppedOnRoad = true;
        }
        expect(steppedOnRoad).toBe(false);
        expect(Math.hypot(ped.x - x0, ped.y - spot.py)).toBeGreaterThan(10); // still moving, not frozen
    });
});

describe('human attention variance', () => {
    it('splits temperament 25/60/15 and is a pure function of the seed', async () => {
        const { temperOf, TEMPER, DISTRACT_SEC, isDistracted } = await import('../src/sim/human.js');
        const n = 20000;
        const c = [0, 0, 0];
        for (let s = 0; s < n; s++) c[temperOf(Math.imul(s + 1, 0x9e3779b1) >>> 0)]++;
        expect(c[0] / n).toBeGreaterThan(0.22);
        expect(c[0] / n).toBeLessThan(0.28);
        expect(c[1] / n).toBeGreaterThan(0.57);
        expect(c[1] / n).toBeLessThan(0.63);
        expect(c[2] / n).toBeGreaterThan(0.12);
        expect(c[2] / n).toBeLessThan(0.18);
        expect(temperOf(12345)).toBe(temperOf(12345));
        expect(new Set(Array.from({ length: 500 }, (_, i) => temperOf(i * 7 + 1))).size).toBe(3);
        // cautious walks slower and wants a bigger gap; reckless is quicker and accepts a tighter one
        expect(TEMPER[0].ttc).toBeGreaterThan(TEMPER[1].ttc);
        expect(TEMPER[2].ttc).toBeLessThan(TEMPER[1].ttc);
        expect(TEMPER[0].walk).toBeLessThan(TEMPER[2].walk);
        expect(TEMPER[0].look).toBeGreaterThan(TEMPER[2].look);
        expect(TEMPER[2].horn).toBeLessThan(TEMPER[0].horn);
        // distraction: a ~3.5 s window every 90-140 s, ~3% of the time
        expect(DISTRACT_SEC).toBe(3.5);
        let on = 0;
        let total = 0;
        for (let s = 0; s < 400; s++)
            for (let t = 0; t < 400; t += 0.5) {
                if (isDistracted(Math.imul(s + 1, 0x9e3779b1) >>> 0, t)) on++;
                total++;
            }
        expect(on / total).toBeGreaterThan(0.015);
        expect(on / total).toBeLessThan(0.06);
        expect(isDistracted(777, 1234.5)).toBe(isDistracted(777, 1234.5));
    });

    it('draws nothing from the gameplay RNG (the golden stream stays untouched)', async () => {
        const sim = await boot(1997, { populate: false });
        const { temperOf, isDistracted, carSeed } = await import('../src/sim/human.js');
        const st = sim.rng.getState();
        let acc = 0;
        for (let s = 0; s < 5000; s++) {
            acc += temperOf(s);
            if (isDistracted(s, 100 + s * 0.37)) acc++;
            acc += carSeed({ id: s });
        }
        expect(sim.rng.getState()).toBe(st); // not one draw
        expect(acc).toBeGreaterThan(0);
    });

    it('every ped gets a deterministic trait seed and temperament; recycled ids start clean', async () => {
        const build = async () => {
            await boot(1997, { populate: false });
            const { newPed } = await import('../src/ecs/peds.js');
            return Array.from({ length: 12 }, () => {
                const p = newPed({ x: 0, y: 0, role: 'civilian', hp: 25 });
                return [p.traitSeed, p.temper, p.hurtCd, p.knockdownT];
            });
        };
        const a = await build();
        expect(a).toEqual(await build());
        for (const [, temper, hurtCd, knockdown] of a) {
            expect(temper).toBeGreaterThanOrEqual(0);
            expect(temper).toBeLessThanOrEqual(2);
            expect(hurtCd).toBe(0);
            expect(knockdown).toBe(0);
        }
        await boot(1997, { populate: false });
        const { freePed, newPed } = await import('../src/ecs/peds.js');
        const first = newPed({ x: 0, y: 0, role: 'civilian', hp: 25 });
        const seed0 = first.traitSeed;
        first.hurtCd = 0.4;
        first.knockdownT = 1;
        const eid = first.eid;
        freePed(first);
        const again = newPed({ x: 0, y: 0, role: 'cop', hp: 65 });
        expect(again.eid).toBe(eid);
        expect([again.hurtCd, again.knockdownT]).toEqual([0, 0]);
        expect(again.traitSeed).not.toBe(seed0); // a fresh entity sequence number, a fresh temperament
    });

    it('an A-Life citizen keeps its own temperament every time it hydrates', async () => {
        const sim = await boot(1997);
        const cz = await import('../src/sim/citizens.js');
        const { temperOf } = await import('../src/sim/human.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        worldClock.override = 12;
        sim.state.peds.length = 0;
        cz.initCitizens(3000);
        cz.life.enabled = true;
        sim.tick(60 * 12); // the table settles into tiers and wakes citizens near the player
        const bySeed = new Map();
        for (let i = 0; i < cz.citizens.count; i++) bySeed.set(cz.citizens.seed[i], i);
        let matched = 0;
        for (const p of sim.state.peds) {
            if (p.role !== 'civilian') continue;
            const row = bySeed.get(p.traitSeed);
            if (row === undefined) continue; // spawned by the fallback spawner, not from the table
            matched++;
            expect(p.temper).toBe(temperOf(cz.citizens.seed[row]));
        }
        expect(matched).toBeGreaterThan(2);
        worldClock.override = null;
    }, 40000);
});
