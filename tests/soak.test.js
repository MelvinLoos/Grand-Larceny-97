import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// PR 15: the whole point — a peaceful city stays peaceful, and a deliberate rampage is still a rampage.

// First run of n consecutive pavement tiles with no wall in the footprint
function pavementRun(sim, n = 6) {
    const { TILE, MAP_SIZE, T_PAVEMENT } = sim.config;
    for (let ty = 2; ty < MAP_SIZE - 2; ty++)
        for (let tx = 2; tx < MAP_SIZE - 2 - n; tx++) {
            let ok = true;
            for (let k = 0; k < n && ok; k++) {
                const px = (tx + k + 0.5) * TILE;
                const py = (ty + 0.5) * TILE;
                if (sim.state.mapGrid[ty][tx + k] !== T_PAVEMENT || sim.city.isSolidAt(px, py, 14)) ok = false;
            }
            if (ok) return { tx, ty, x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE };
        }
    return null;
}

describe('3-minute ambient city soak', () => {
    it('a player standing peacefully in the park sees near-zero accidental deaths, with real near-misses', async () => {
        const sim = await boot(1997);
        const cz = await import('../src/sim/citizens.js');
        cz.life.enabled = true; // the real production citizen loop (A-Life table hydration)
        cz.initCitizens();
        const { player, keys, emergency, peds, cars } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn; // Central Park
        player.x = sp.x;
        player.y = sp.y;
        player.hp = 100000; // nothing the city does can end the soak early
        player.armor = 0;
        for (const k of Object.keys(keys)) delete keys[k];

        let deaths = 0;
        const seen = new Set();
        sim.tick(10800, () => {
            // The player just stands there; the only thing being measured is how the city treats itself
            for (const q of emergency.casualties) {
                if (seen.has(q)) continue;
                seen.add(q);
                deaths++;
            }
        });

        const metric = {
            deaths,
            nudges: sim.state.impact.nudges,
            knockdowns: sim.state.impact.knockdowns,
            plows: sim.state.impact.plows,
            nearMisses: sim.state.impact.nearMisses,
            peds: peds.length,
            cars: cars.length
        };
        console.log('SOAK METRICS', metric);

        expect(deaths).toBeLessThanOrEqual(2); // dozens today, at most a rare accident now
        // …and the street still feels human: walkers dive out of the way, cars tap them / knock them down
        const close = sim.state.impact.nudges + sim.state.impact.knockdowns + sim.state.impact.nearMisses;
        expect(close).toBeGreaterThanOrEqual(1);
        expect(sim.state.impact.plows).toBeLessThanOrEqual(2);
        expect(player.wanted).toBe(0); // none of it was the player's doing
        expect(player.score).toBe(0);
        expect(peds.length).toBeGreaterThan(20); // and the streets are still alive
        expect(cars.length).toBeGreaterThan(40);
    }, 180000);
});

describe('player rampages stay lethal', () => {
    async function rampage(speed, throttle) {
        const sim = await boot(1997, { populate: false });
        const { weather } = await import('../src/sim/weather.js');
        weather.override = 0;
        weather.wet01 = 0;
        const run = pavementRun(sim);
        expect(run).not.toBeNull();
        const { player, keys, peds } = sim.state;
        const { newPed } = await import('../src/ecs/peds.js');
        const xs = [0, 1, 2, 3, 4].map((k) => run.x + k * 26);
        const victims = xs.map((x) => {
            const p = newPed({
                x,
                y: run.y,
                angle: 0,
                speed: 0,
                color: '#f87171',
                role: 'civilian',
                hp: 25,
                panicTimer: 0,
                shootTimer: 0.6
            });
            peds.push(p);
            return p;
        });
        // Nose just behind the first victim
        const car = sim.entities.createCar(
            'hellcrab',
            xs[0] - (sim.config.CAR_TYPES.hellcrab.l / 2 + 6),
            run.y,
            0,
            'player'
        );
        car.vx = speed;
        car.speed = speed;
        sim.entities.addCar(car);
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        keys.KeyW = throttle; // hold the throttle to keep the speed up
        sim.tick(45, () => {
            // Victims hold their ground: this measures the car's impact tiers, not their footwork
            victims.forEach((p, k) => {
                if (p.eid > 0 && p.hp > 0) {
                    p.x = xs[k];
                    p.y = run.y;
                }
            });
        });
        return { sim, victims, car };
    }

    it('flooring it down a pavement at 300 px/s kills everyone in the way', async () => {
        const { sim, victims } = await rampage(300, true);
        expect(victims.every((p) => p.hp <= 0)).toBe(true);
        expect(sim.state.impact.plows).toBeGreaterThanOrEqual(5);
        expect(sim.state.emergency.casualties.length).toBeGreaterThan(0);
    }, 30000);

    it('the same run at a sane 110 px/s leaves everybody alive', async () => {
        const { sim, victims } = await rampage(110, false);
        expect(victims.every((p) => p.hp > 0)).toBe(true);
        expect(sim.state.impact.plows).toBe(0);
    }, 30000);
});

describe('a lone street casualty still gets paramedics', () => {
    it('with no heat, a single death is answered by an ambulance and the body is taken away', async () => {
        const sim = await boot(1997);
        const { emergency, player, peds } = sim.state;
        const sp = sim.city.LANDMARKS.playerSpawn;
        player.x = sp.x;
        player.y = sp.y;
        player.wanted = 0;
        emergency.casualties.length = 0;
        const victim = sim.entities.spawnRandomPed('civilian');
        victim.x = sp.x + 150;
        victim.y = sp.y;
        sim.decals.clearDecals();
        sim.combat.damagePed(victim, 999, false);
        expect(emergency.casualties.length).toBe(1);
        const marks = sim.decals.decalCount(); // blood + corpse
        const body = emergency.casualties[0];
        sim.tick(1);

        // No pairing partner on the street: the solo rule must send one unit anyway (45 s cooldown between runs)
        let claimedAt = -1;
        for (let i = 0; i < 60 * 60 && claimedAt < 0; i++) {
            sim.tick(1);
            if (body.claimed) claimedAt = i;
        }
        expect(claimedAt).toBeGreaterThanOrEqual(0);
        expect(claimedAt).toBeLessThan(60 * 30); // dispatched on the next 0.5 s scan, not minutes later

        // …and the medics revive them: the corpse decal goes away, a live civilian takes its place
        let revived = null;
        for (let i = 0; i < 60 * 120 && !revived; i++) {
            sim.tick(1);
            revived = peds.find(
                (p) => p.role === 'civilian' && p.hp === 25 && Math.hypot(p.x - body.x, p.y - body.y) < 8
            );
        }
        expect(revived).toBeTruthy();
        expect(sim.decals.decalCount()).toBe(marks - 1); // the corpse is gone (the blood stays)
    }, 120000);
});
