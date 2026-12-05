import { describe, expect, it } from 'vitest';
import { TILE } from '../src/config.js';
import { boot } from './harness.js';

// PR 16: wet-road tyre spray and curbside puddles. Everything is driven by weather.wet01 and a private LCG, so a dry
// city spawns nothing and the gameplay RNG stream never moves.

async function spraySim() {
    const sim = await boot(1997, { populate: false });
    const spray = await import('../src/sim/spray.js');
    const { weather } = await import('../src/sim/weather.js');
    return { sim, spray, weather };
}

// A car that is already up to speed on a plain straight avenue tile (28, 30)
function fastCar() {
    return {
        eid: 11,
        x: 28.5 * TILE,
        y: 30.5 * TILE,
        angle: 0,
        vx: 320,
        vy: 0,
        speed: 320,
        slip: 0,
        handbrake: false,
        airborne: false,
        sink: 0,
        driver: true,
        spec: { l: 56, w: 30 }
    };
}

describe('tyre spray', () => {
    it('spawns nothing on a dry street and a mist once it is soaked', async () => {
        const { sim, spray, weather } = await spraySim();
        const car = fastCar();
        sim.state.cars.push(car);
        sim.state.camera.x = car.x; // spray only spawns for cars near the camera
        sim.state.camera.y = car.y;
        sim.state.particles.clear();
        weather.override = 0;
        weather.wet01 = 0;
        for (let i = 0; i < 120; i++) spray.updateTireSpray(1 / 60);
        expect(sim.state.particles.count).toBe(0); // golden / dry boot stays untouched
        weather.wet01 = 0.9;
        for (let i = 0; i < 120; i++) spray.updateTireSpray(1 / 60);
        expect(sim.state.particles.count).toBeGreaterThan(0);
    }, 30000);

    it('never advances the gameplay RNG', async () => {
        const { sim, spray, weather } = await spraySim();
        sim.state.cars.push(fastCar());
        weather.wet01 = 1;
        const before = sim.rng.getState();
        for (let i = 0; i < 300; i++) spray.updateTireSpray(1 / 60);
        spray.updatePuddleSplash(1 / 60);
        expect(sim.rng.getState()).toBe(before);
    }, 30000);
});

describe('curbside puddles', () => {
    it('hashes gutter tiles deterministically and sparsely', async () => {
        const { spray } = await spraySim();
        let wet = 0;
        let total = 0;
        const first = [];
        for (let ty = 2; ty < 58; ty++)
            for (let tx = 2; tx < 58; tx++) {
                const v = spray.puddleAt(tx, ty);
                total++;
                if (v) wet++;
                if (first.length < 64) first.push(v);
            }
        const again = [];
        for (let ty = 2; ty < 58; ty++)
            for (let tx = 2; tx < 58; tx++) if (again.length < 64) again.push(spray.puddleAt(tx, ty));
        expect(again).toEqual(first);
        expect(wet).toBeGreaterThan(0);
        const share = wet / total;
        expect(share).toBeGreaterThan(0.01);
        expect(share).toBeLessThan(0.35); // gutters only, never the whole city
    }, 30000);

    it('throws a splash that startles a pedestrian with zero damage and zero heat', async () => {
        const { sim, spray, weather } = await spraySim();
        let tx = -1;
        let ty = -1;
        outer: for (let y = 2; y < 58; y++)
            for (let x = 2; x < 58; x++)
                if (spray.puddleAt(x, y)) {
                    tx = x;
                    ty = y;
                    break outer;
                }
        expect(tx).toBeGreaterThan(0);
        const spot = spray.puddleSpot(tx, ty, { x: 0, y: 0, r: 0 });
        const car = sim.entities.createCar('hellcrab', spot.x, spot.y, 0, 'player');
        sim.entities.addCar(car);
        car.vx = 200;
        car.speed = 200;
        const { player } = sim.state;
        player.inCar = car;
        player.wanted = 0;
        weather.override = 1;
        weather.wet01 = 0.9;
        const ped = sim.entities.spawnRandomPed('civilian');
        ped.x = spot.x + 40;
        ped.y = spot.y;
        ped.hp = 25;
        ped.panicTimer = 0;
        ped.kbx = ped.kby = 0;
        sim.events.resetCounts();
        sim.events.clear();
        spray.updatePuddleSplash(1 / 60);
        expect(sim.events.count('puddleSplash')).toBe(1);
        expect(ped.panicTimer).toBeGreaterThanOrEqual(1.8);
        expect(ped.hp).toBe(25); // nobody is hurt by a puddle
        expect(player.wanted).toBe(0); // and nobody called the cops
        expect(Math.abs(ped.kbx) + Math.abs(ped.kby)).toBeGreaterThan(0);
    }, 30000);
});
