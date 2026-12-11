import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// The origin every test offsets from. It has to be dry land: the player spawn is on pavement by construction, while a
// fixed literal like (600, 600) can land inside a bay inlet now that the coastline is stepped.
let HOME = { x: 600, y: 600 };

async function open() {
    const sim = await boot(1997, { populate: false });
    const { player, camera } = sim.state;
    HOME = { x: sim.city.LANDMARKS.playerSpawn.x, y: sim.city.LANDMARKS.playerSpawn.y };
    player.x = camera.x = HOME.x;
    player.y = camera.y = HOME.y;
    return { sim, ...sim.state };
}
const park = (sim, type, x, y) => {
    const c = sim.entities.createCar(type, x, y, 0.5, 'parked');
    sim.entities.addCar(c);
    return c;
};
const scan = (sim) => sim.tick(30); // one tier scan per 30 ticks
const FAR = 6000;

describe('tier classification', () => {
    it('ACTIVE inside 1400 px of the player or the view+640, WARM to 3200, MACRO beyond; hysteresis 256', async () => {
        const { sim, player } = await open();
        const { tierOf } = sim.tiers;
        const { TIER } = await import('../src/world/chunks.js');
        expect(tierOf(player.x + 1000, player.y, TIER.MACRO)).toBe(TIER.ACTIVE);
        expect(tierOf(player.x + 2000, player.y, TIER.MACRO)).toBe(TIER.WARM);
        expect(tierOf(player.x + 4000, player.y, TIER.MACRO)).toBe(TIER.MACRO);
        // 1500 px out: ACTIVE only if it already was
        expect(tierOf(player.x + 1500, player.y, TIER.MACRO)).not.toBe(TIER.ACTIVE);
        expect(tierOf(player.x + 1500, player.y, TIER.ACTIVE)).toBe(TIER.ACTIVE);
    });
});

describe('vehicle dehydrate / rehydrate', () => {
    it('shelves a far parked car, and brings back the very same car without drawing random numbers', async () => {
        const { sim, cars, player, camera } = await open();
        const c = park(sim, 'hellcrab', HOME.x + FAR, HOME.y);
        c.hp = 123.5;
        c.poppedTires = 5;
        c.medkitUsed = true;
        c.radioStation = Object.keys(sim.config.STATIONS)[2];
        const want = {
            id: c.id,
            typeKey: c.typeKey,
            x: c.x,
            y: c.y,
            angle: c.angle,
            hp: c.hp,
            maxHp: c.maxHp,
            color: c.color,
            paletteID: c.paletteID,
            poppedTires: c.poppedTires,
            medkitUsed: true,
            radioStation: c.radioStation,
            _gs: c._gs,
            crewCount: c.crewCount
        };
        scan(sim);
        expect(cars).not.toContain(c);
        expect(sim.tiers.tierStats().records).toBe(1);
        expect(sim.tiers.tierStats().dehydrated).toBe(1);
        // walk the player over there
        player.x = camera.x = HOME.x + FAR - 900;
        scan(sim);
        const back = cars.find((o) => o.id === want.id);
        expect(back).toBeTruthy();
        expect(back.aiMode).toBe('parked');
        for (const k of Object.keys(want)) expect(back[k]).toBe(want[k]);
        expect(sim.tiers.tierStats().records).toBe(0);
    });

    it('never shelves a car something else points at', async () => {
        const { sim, cars, mission, bays } = await open();
        const a = park(sim, 'hellcrab', HOME.x + FAR, HOME.y);
        const b = park(sim, 'hellcrab', HOME.x + FAR, HOME.y + 100);
        const m = park(sim, 'hellcrab', HOME.x + FAR, HOME.y + 200);
        const t = park(sim, 'hellcrab', HOME.x + FAR, HOME.y + 300);
        const plain = park(sim, 'hellcrab', HOME.x + FAR, HOME.y + 500);
        mission.targetEntity = a;
        bays.push({ car: b });
        m.missionCar = true;
        t.hasBomb = true;
        scan(sim);
        for (const [n, c] of Object.entries({ a, b, m, t })) expect([n, cars.includes(c)]).toEqual([n, true]);
        expect(cars).not.toContain(plain);
        bays.length = 0;
    });

    it('moving traffic is never shelved (only parked cars are)', async () => {
        const { sim, cars } = await open();
        const c = sim.entities.createCar('hellcrab', HOME.x + FAR, 600, 0, 'traffic');
        sim.entities.addCar(c);
        scan(sim);
        expect(cars).toContain(c);
    });
});

describe('wreck decay', () => {
    it('removes a smouldering wreck once it is off screen and unwatched, not before', async () => {
        const { sim, cars } = await open();
        const near = park(sim, 'hellcrab', HOME.x + 100, HOME.y);
        near.hp = -1;
        near.burnT = 0;
        const far = park(sim, 'hellcrab', HOME.x + 2500, HOME.y);
        far.hp = -1;
        sim.tick(60 * 60); // a minute: still smouldering
        expect(cars).toContain(far);
        sim.tick(60 * 60); // two minutes (a full 7,200-frame city tick is beyond the 5 s default timeout)
        expect(cars).not.toContain(far);
        expect(cars).toContain(near); // on screen: it stays
        expect(sim.tiers.tierStats().decayed).toBeGreaterThanOrEqual(1);
    }, 30000);

    it('a wreck a fire truck is heading for is kept', async () => {
        const { sim, cars } = await open();
        const far = park(sim, 'hellcrab', HOME.x + 2500, HOME.y);
        far.hp = -1;
        const truck = park(sim, 'hellcrab', HOME.x + 2500, HOME.y + 300);
        truck.rescue = { kind: 'fire', target: far };
        sim.tick(60 * 130);
        expect(cars).toContain(far);
    }, 30000);

    it('keeps the car list bounded when wrecks keep piling up', async () => {
        const { sim, cars } = await open();
        let peak = 0;
        for (let s = 0; s < 300; s++) {
            const w = park(sim, 'hellcrab', HOME.x + 2500 + (s % 7) * 90, HOME.y + (s % 5) * 90);
            w.hp = -1;
            sim.tick(60);
            peak = Math.max(peak, cars.length);
        }
        expect(peak).toBeLessThan(150); // would reach 300 without decay
    }, 30000);
});

describe('on-screen invariant (property)', () => {
    it('nothing is shelved, woken or decayed inside the view, whatever the player does', async () => {
        const { sim, player, camera, cars } = await open();
        const { isOnScreen } = sim.city;
        const bad = [];
        const probe = (kind) => (x, y) => {
            if (isOnScreen(x, y, 120)) bad.push(kind);
        };
        sim.tiers.hooks.onDehydrate = probe('dehydrate');
        sim.tiers.hooks.onRehydrate = probe('rehydrate');
        sim.tiers.hooks.onDecay = probe('decay');
        let seed = 12345;
        const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
        for (let i = 0; i < 60; i++) {
            const c = park(sim, 'hellcrab', 300 + rnd() * 8000, 300 + rnd() * 8000);
            if (i % 4 === 0) c.hp = -1;
        }
        for (let i = 0; i < 40; i++) {
            player.x = camera.x = 300 + rnd() * 8000; // teleport: the camera lands on top of things
            player.y = camera.y = 300 + rnd() * 8000;
            sim.tick(40 + Math.floor(rnd() * 200));
        }
        const st = sim.tiers.tierStats();
        expect(bad).toEqual([]);
        expect(st.dehydrated + st.rehydrated + st.decayed).toBeGreaterThan(10); // the test did exercise it
        expect(cars.length + st.records).toBeGreaterThan(0);
    }, 90_000); // ~8 s alone, 30+ s under the parallel suite (the default is 5 s)

    it('is deterministic: the same script gives the same shelving', async () => {
        const run = async () => {
            const { sim, player, camera, cars } = await open();
            for (let i = 0; i < 20; i++) park(sim, 'hellcrab', 500 + i * 400, 500 + (i % 3) * 700);
            for (let k = 0; k < 6; k++) {
                player.x = camera.x = 500 + k * 1300;
                sim.tick(90);
            }
            return [sim.tiers.tierStats(), cars.map((c) => c.id), sim.rng.getState()];
        };
        expect(await run()).toEqual(await run());
    });
});

it('shelving and waking never draw from the sim RNG (the module does not use it)', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/sim/tiers.js', 'utf8')).not.toMatch(/simRand|Math\.random/);
});
