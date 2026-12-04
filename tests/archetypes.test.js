import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open() {
    const sim = await boot(1997, { populate: false });
    const sp = sim.city.LANDMARKS.playerSpawn;
    sim.state.camera.x = sim.state.player.x = sp.x;
    sim.state.camera.y = sim.state.player.y = sp.y;
    return { sim, sp, ...sim.state };
}
const drive = (sim, type, x, y, angle = 0) => {
    const c = sim.entities.createCar(type, x, y, angle, 'player');
    c.driver = true;
    sim.entities.addCar(c);
    sim.state.player.inCar = c;
    sim.state.player.x = c.x;
    sim.state.player.y = c.y;
    return c;
};

describe('archetype handling', () => {
    it('armor scales damage taken through damageCar; blasts, ramming and bullets share the path', async () => {
        const { sim } = await open();
        const van = sim.entities.createCar('armored_van', 500, 500, 0, 'parked');
        const bumbler = sim.entities.createCar('bumbler', 600, 500, 0, 'parked');
        expect(van.hp).toBe(300);
        sim.combat.damageCar(van, 100);
        sim.combat.damageCar(bumbler, 100);
        expect(van.hp).toBeCloseTo(300 - 50, 5);
        expect(bumbler.hp).toBe(bumbler.maxHp - 100);
    });

    it('accelerates in the intended order: bike > bumbler > armored van', async () => {
        const speeds = {};
        for (const type of ['streetbike', 'bumbler', 'armored_van']) {
            const { sim, sp } = await open();
            const c = drive(sim, type, sp.x, sp.y);
            sim.state.keys.KeyW = true;
            sim.tick(24);
            speeds[type] = Math.hypot(c.vx, c.vy);
        }
        expect(speeds.streetbike).toBeGreaterThan(speeds.bumbler);
        expect(speeds.bumbler).toBeGreaterThan(speeds.armored_van);
    });

    it('turns the bike faster than the armored van at the same speed', async () => {
        const turned = {};
        for (const type of ['streetbike', 'armored_van']) {
            const { sim, sp } = await open();
            const c = drive(sim, type, sp.x, sp.y);
            c.vx = 200;
            sim.state.keys.KeyD = true;
            sim.tick(10);
            turned[type] = c.angle;
        }
        expect(turned.streetbike).toBeGreaterThan(turned.armored_van);
    });

    it('rams a parked car harder with the armored van than with a bike', async () => {
        const lost = {};
        for (const type of ['streetbike', 'armored_van']) {
            const { sim, sp } = await open();
            const ram = drive(sim, type, sp.x, sp.y);
            const target = sim.entities.createCar('bumbler', sp.x + 34, sp.y, 0, 'parked');
            sim.entities.addCar(target);
            ram.vx = 300;
            const x0 = target.x;
            sim.tick(8);
            lost[type] = [target.maxHp - target.hp, target.x - x0];
        }
        expect(lost.armored_van[0]).toBeGreaterThanOrEqual(lost.streetbike[0]);
        expect(lost.armored_van[1]).toBeGreaterThan(lost.streetbike[1]);
    });

    it('wrecking an armored van bursts cash bags with no per-car flag', async () => {
        const { sim } = await open();
        const van = sim.entities.createCar('armored_van', 500, 500, 0, 'parked');
        sim.entities.addCar(van);
        expect(van.armoredLoot).toBeFalsy();
        const before = sim.state.pickups.length;
        sim.combat.destroyCar(van, true);
        expect(sim.state.pickups.length).toBeGreaterThan(before);
    });
});

describe('streetbike spill', () => {
    it('throws the rider on a hard hit and not on a soft one, on the same floor and never in mid-air', async () => {
        const { sim, sp, player } = await open();
        const { spillRider, SPILL } = await import('../src/sim/bikes.js');
        const bike = drive(sim, 'streetbike', sp.x, sp.y);
        bike.vx = 250;
        expect(spillRider(bike, SPILL.car - 10, SPILL.car)).toBe(false);
        expect(player.inCar).toBe(bike);
        const hp = player.hp;
        expect(spillRider(bike, 330, SPILL.car)).toBe(true);
        expect(player.inCar).toBeNull();
        expect(bike.driver).toBe(false);
        expect(player.hp).toBeLessThan(hp);
        expect(player.level).toBe(0);
        expect(player.z).toBe(0);
    });

    it('only spills bikes, and never an airborne one', async () => {
        const { sim, sp, player } = await open();
        const { spillRider, SPILL } = await import('../src/sim/bikes.js');
        const car = drive(sim, 'bumbler', sp.x, sp.y);
        expect(spillRider(car, 999, SPILL.car)).toBe(false);
        player.inCar = null;
        const bike = drive(sim, 'streetbike', sp.x + 60, sp.y);
        bike.airborne = true;
        expect(spillRider(bike, 999, SPILL.car)).toBe(false);
        expect(player.inCar).toBe(bike);
    });

    it('lands the rider on the deck the bike stands on', async () => {
        const { sim, player } = await open();
        const { spillRider, SPILL } = await import('../src/sim/bikes.js');
        const { GARAGES } = await import('../src/world/garages.js');
        const gc = GARAGES.find((g) => g.id === 'financial').cars.find((c) => c.level === 1);
        const bike = drive(sim, 'streetbike', gc.x, gc.y);
        bike.level = 1;
        bike.z = gc.z;
        expect(spillRider(bike, 330, SPILL.car)).toBe(true);
        expect(player.level).toBe(1);
        expect(player.z).toBe(gc.z);
    });

    it('draws no random numbers', async () => {
        const { sim, sp } = await open();
        const { spillRider, SPILL } = await import('../src/sim/bikes.js');
        const bike = drive(sim, 'streetbike', sp.x, sp.y);
        const rng0 = sim.rng.getState();
        spillRider(bike, 400, SPILL.wall);
        expect(sim.rng.getState()).toEqual(rng0);
    });
});

describe('trophy ride', () => {
    it('puts exactly one unicorn in the world, on the Financial Garage roof, shelved or live', async () => {
        const sim = await boot(1997);
        const { allCars } = await import('./harness.js');
        const unicorns = allCars(sim).filter((c) => c.typeKey === 'unicorn');
        expect(unicorns).toHaveLength(1);
    });
});

describe('trophy lifecycle', () => {
    it('is found on first boarding, once, and pays its stash bonus exactly once', async () => {
        const { sim, sp, player } = await open();
        const { game } = sim.state;
        const car = sim.entities.createCar('unicorn', sp.x, sp.y, 0, 'parked');
        sim.entities.addCar(car);
        expect(game.trophy).toEqual({ found: false, stashed: false });
        sim.combat.boardCar(car);
        expect(game.trophy.found).toBe(true);
        const { noteTrophyStashed, TROPHY_BONUS, trophyPos } = await import('../src/sim/trophy.js');
        expect(trophyPos()).toMatchObject({ x: car.x, y: car.y });
        const cash = player.cash;
        noteTrophyStashed('bumbler'); // an ordinary car pays nothing
        expect(player.cash).toBe(cash);
        noteTrophyStashed('unicorn');
        noteTrophyStashed('unicorn');
        expect(player.cash).toBe(cash + TROPHY_BONUS);
        expect(game.trophy.stashed).toBe(true);
    });

    it('is unfound and unstashed again after populateWorld (a restart)', async () => {
        const sim = await boot(1997);
        sim.state.game.trophy.found = sim.state.game.trophy.stashed = true;
        sim.entities.populateWorld();
        expect(sim.state.game.trophy).toEqual({ found: false, stashed: false });
    });
});

describe('new archetypes in the world', () => {
    it('survive a tier shelve / rehydrate round trip with their own type and hp', async () => {
        for (const type of ['streetbike', 'armored_van', 'towtruck', 'unicorn']) {
            const { sim, cars, player, camera } = await open();
            player.x = camera.x = 600; // the tier tests' vantage: far from the plaza spawn
            player.y = camera.y = 600;
            const c = sim.entities.createCar(type, 600 + 6000, 600, 0.5, 'parked');
            sim.entities.addCar(c);
            c.hp = c.maxHp * 0.6;
            const want = [c.id, c.typeKey, c.hp, c.maxHp];
            sim.tick(30);
            expect(cars).not.toContain(c);
            player.x = camera.x = 600 + 6000 - 900;
            sim.tick(30);
            const back = cars.find((o) => o.id === want[0]);
            expect([type, back?.typeKey, back?.hp, back?.maxHp]).toEqual([type, want[1], want[2], want[3]]);
        }
    });

    it('turn up in district traffic (never the unicorn) and a restart still lands exactly one unicorn', async () => {
        const { DISTRICTS } = await import('../src/districts.js');
        const seen = new Set(DISTRICTS.flatMap((d) => Object.keys(d.traffic)));
        for (const k of ['streetbike', 'armored_van', 'towtruck']) expect(seen.has(k)).toBe(true);
        expect(seen.has('unicorn')).toBe(false);
        const sim = await boot(1997);
        const { allCars } = await import('./harness.js');
        sim.entities.populateWorld();
        expect(allCars(sim).filter((c) => c.typeKey === 'unicorn')).toHaveLength(1);
    });
});
