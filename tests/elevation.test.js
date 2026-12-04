import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// Phase 1 of stacked levels (world/levels.js): a discrete `level` per body on top of the continuous z / vz flight.
// Every test registers its own decks around the seeded player spawn (a street spot on the ground plane).

const DT = 1 / 60;
const DECK_Z = 36;

async function levelSim({ populate = true } = {}) {
    const sim = await boot(1997, { populate });
    const levels = await import('../src/world/levels.js');
    const stunts = await import('../src/stunts.js');
    const ecs = await import('../src/ecs/world.js');
    const bullets = await import('../src/ecs/bullets.js');
    const { weather } = await import('../src/sim/weather.js');
    weather.override = 0;
    const { x, y } = sim.city.LANDMARKS.playerSpawn;
    return { sim, levels, stunts, ecs, bullets, x, y };
}

// A flat level-1 deck centred on (x, y)
const deckAround = (levels, x, y, half = 200, level = 1, z = DECK_Z) =>
    levels.addDeck({ x0: x - half, y0: y - half, x1: x + half, y1: y + half, level, z });

// Parks a fresh car at (x, y) on the given floor
function parkCar(sim, x, y, level = 0, z = 0) {
    const c = sim.entities.createCar('hellcrab', x, y, 0, 'parked');
    sim.entities.addCar(c);
    c.driver = false;
    c.level = level;
    c.z = z;
    return c;
}

function livePed(sim, x, y) {
    const p = sim.state.peds.find((q) => q.hp > 0 && q.role === 'civilian');
    p.x = x;
    p.y = y;
    p.px0 = p.py0 = undefined;
    p.panicTimer = 0;
    p.level = 0;
    p.z = 0;
    return p;
}

describe('surfaces and collision helpers', () => {
    it('surfaceAt keeps the legacy plane at level 0 and resolves stacked decks above it', async () => {
        const { sim, levels, x, y } = await levelSim({ populate: false });
        const ground = sim.river.surfaceAt(x, y).z;
        deckAround(levels, x, y);
        expect(sim.river.surfaceAt(x, y).z).toBe(ground);
        expect(sim.river.surfaceAt(x, y).level).toBe(0);
        const up = sim.river.surfaceAt(x, y, 1);
        expect(up.z).toBe(DECK_Z);
        expect(up.level).toBe(1);
        expect(up.upper).toBe(true);
        // past the deck edge level 1 falls back to the ground plane
        const off = sim.river.surfaceAt(x + 400, y, 1);
        expect(off.level).toBe(0);
        expect(off.upper).toBe(false);
    });

    it('a walker on a deck stays on it, but steps down at the foot of a ramp', async () => {
        const { sim, levels, x, y } = await levelSim({ populate: false });
        deckAround(levels, x, y, 100);
        // a 200 px ramp off the east edge, climbing from the street (z 0 at its far end) to the deck
        levels.addDeck({ x0: x + 100, y0: y - 30, x1: x + 300, y1: y + 30, level: 1, z0: DECK_Z, z1: 0, axis: 'x' });
        const { walkBlockedAt } = sim.city;
        expect(walkBlockedAt(x, y, 11, 1, DECK_Z)).toBe(false); // mid deck
        expect(walkBlockedAt(x, y - 105, 11, 1, DECK_Z)).toBe(true); // the north edge is a 36 px drop
        expect(walkBlockedAt(x + 299, y, 11, 1, 1)).toBe(false); // the ramp foot meets the street
    });

    it('blockerAt lets a deck car drive over ground walls, and still stops a ground car there', async () => {
        const { sim, levels } = await levelSim({ populate: false });
        const T = sim.config.TILE;
        let wall = null;
        for (let ty = 2; ty < 50 && !wall; ty++)
            for (let tx = 2; tx < 50 && !wall; tx++) {
                const wx = (tx + 0.5) * T;
                const wy = (ty + 0.5) * T;
                if (sim.city.blockerAt(wx, wy, 10, 0) === true) wall = { wx, wy };
            }
        expect(wall).not.toBeNull();
        deckAround(levels, wall.wx, wall.wy, 60);
        expect(sim.city.blockerAt(wall.wx, wall.wy, 10, DECK_Z, 1)).toBeNull();
        expect(sim.city.blockerAt(wall.wx, wall.wy, 10, 0, 0)).toBe(true);
    });

    it('a barrier only stops bodies on its own stacked level', async () => {
        const { sim, levels, x, y } = await levelSim({ populate: false });
        const { addBarrier, finalizeBarriers } = await import('../src/world/barriers.js');
        const T = sim.config.TILE;
        const tx = Math.floor(x / T);
        const ty = Math.floor(y / T);
        deckAround(levels, x, y, 100);
        // 40 px square: blockerAt probes the four corners of the car's radius box
        const b = addBarrier(tx, ty, x - 20, y - 20, x + 20, y + 20, 'wall', DECK_Z + 12, { level: 1 });
        finalizeBarriers();
        expect(b.level).toBe(1);
        expect(sim.river.lowBarrierAt(x, y, DECK_Z, false, 1)).toBe(b);
        expect(sim.river.lowBarrierAt(x, y, 0, false, 0)).toBeNull();
        expect(sim.city.blockerAt(x, y, 10, DECK_Z, 1)).toBe(b);
    });
});

describe('car vertical: level transitions and landing', () => {
    it('climbs onto the next level at a ramp foot and launches off the deck edge', async () => {
        const { sim, levels, stunts, x, y } = await levelSim({ populate: false });
        levels.addDeck({ x0: x, y0: y - 40, x1: x + 200, y1: y + 40, level: 1, z0: 0, z1: DECK_Z, axis: 'x' });
        const c = parkCar(sim, x + 1, y);
        stunts.updateCarVertical(c, DT);
        expect(c.level).toBe(1);
        expect(c.airborne).toBe(false);
        // up the slope in car-sized steps (a deck more than a step above the wheels is a ceiling, not a teleport target)
        for (let px = x + 5; px <= x + 199; px += 4) {
            c.x = px;
            stunts.updateCarVertical(c, DT);
        }
        c.x = x + 199;
        stunts.updateCarVertical(c, DT);
        expect(c.z).toBeCloseTo(DECK_Z * (199 / 200), 5);
        c.x = x + 260; // rolled past the top of the ramp: open air over the street
        stunts.updateCarVertical(c, DT);
        expect(c.airborne).toBe(true);
        expect(c.level).toBe(1); // held through the flight
    });

    it('a falling car lands on the highest deck at or below it, else on the street', async () => {
        const { sim, levels, stunts, x, y } = await levelSim({ populate: false });
        deckAround(levels, x, y, 200, 1, DECK_Z);
        deckAround(levels, x, y, 200, 2, 72); // a floor above the car: flown under, never landed on
        const high = parkCar(sim, x, y, 0, 60);
        high.airborne = true;
        high.vz = 0;
        for (let i = 0; i < 120 && high.airborne; i++) stunts.updateCarVertical(high, DT);
        expect(high.airborne).toBe(false);
        expect(high.level).toBe(1);
        expect(high.z).toBe(DECK_Z);

        const low = parkCar(sim, x + 300, y, 1, 30); // off the deck, below it
        low.airborne = true;
        low.vz = 0;
        for (let i = 0; i < 120 && low.airborne; i++) stunts.updateCarVertical(low, DT);
        expect(low.airborne).toBe(false);
        expect(low.level).toBe(0);
        expect(low.z).toBe(sim.river.surfaceAt(low.x, low.y).z);
    });
});

describe('cross-level contact', () => {
    const base = { sink: 0, onBarge: false, airborne: false };
    it('sameLevel needs the same floor for grounded cars, height alone for a car in the air', async () => {
        const { stunts } = await levelSim({ populate: false });
        const a = { ...base, level: 1, z: DECK_Z };
        expect(stunts.sameLevel(a, { ...base, level: 1, z: DECK_Z })).toBe(true);
        expect(stunts.sameLevel(a, { ...base, level: 0, z: DECK_Z })).toBe(false);
        expect(stunts.sameLevel(a, { ...base, level: 0, z: DECK_Z, airborne: true })).toBe(true);
        expect(stunts.sameLevel(a, { ...base, level: 0, z: 0, airborne: true })).toBe(false);
    });

    // A fast car aimed at a pedestrian 40 px ahead; returns the ped's hp drop after a few steps
    async function plow(carLevel) {
        const { sim, levels, x, y } = await levelSim();
        if (carLevel) deckAround(levels, x, y, 300);
        const c = parkCar(sim, x - 40, y, carLevel, carLevel ? DECK_Z : 0);
        const p = livePed(sim, x, y);
        const hp0 = p.hp;
        sim.tick(12, () => {
            c.vx = 420;
            c.vy = 0;
            c.angle = 0;
        });
        return hp0 - p.hp;
    }

    it('a car on a deck never runs over a pedestrian on the street below', async () => {
        expect(await plow(0)).toBeGreaterThan(0); // control: same floor
        expect(await plow(1)).toBe(0);
    });

    it('bullets only hit bodies on the floor they were fired on', async () => {
        const run = async (level) => {
            const { sim, levels, ecs, bullets, x, y } = await levelSim();
            deckAround(levels, x, y, 300);
            const p = livePed(sim, x, y);
            const hp0 = p.hp;
            ecs.spawnBullet(x - 30, y, 900, 0, 20, false, true, 1, sim.config.WIDX.pistol, false, { level });
            for (let i = 0; i < 6; i++) bullets.updateBullets(DT);
            return hp0 - p.hp;
        };
        expect(await run(0)).toBeGreaterThan(0);
        expect(await run(1)).toBe(0);
    });

    it('explosions only hurt the floor they go off on (and cars in the air)', async () => {
        const { sim, x, y } = await levelSim();
        const p = livePed(sim, x, y);
        const below = parkCar(sim, x + 30, y, 0, 0);
        const up = parkCar(sim, x - 30, y, 1, DECK_Z);
        const hp = [p.hp, below.hp, up.hp];
        sim.combat.triggerExplosion(x, y, 125, false, 1, 1);
        expect(p.hp).toBe(hp[0]);
        expect(below.hp).toBe(hp[1]);
        expect(up.hp).toBeLessThan(hp[2]);
        sim.combat.triggerExplosion(x, y, 125, false, 1, 0);
        expect(p.hp).toBeLessThan(hp[0]);
        expect(below.hp).toBeLessThan(hp[1]);
    });

    it('a grenade thrown on a deck comes to rest on the deck, not on the street', async () => {
        const run = async (level) => {
            const { sim, levels, ecs, bullets, x, y } = await levelSim();
            deckAround(levels, x, y, 300);
            const z0 = level ? DECK_Z + 2 : 2;
            const e = ecs.spawnBullet(x, y, 0, 0, 0, false, true, 5, sim.config.WIDX.grenade, false, {
                lob: true,
                z: z0,
                vz: 0,
                fuse: 5,
                level
            });
            for (let i = 0; i < 45; i++) bullets.updateBullets(DT);
            return ecs.Position.z[e];
        };
        expect(await run(0)).toBe(0);
        expect(await run(1)).toBe(DECK_Z);
    });
});

describe('walkers', () => {
    it('stepping out of a deck car lands the player on that deck, and walking follows the floor', async () => {
        const { sim, levels, stunts, x, y } = await levelSim();
        deckAround(levels, x, y, 300);
        const { player } = sim.state;
        player.level = 0;
        player.z = 0;
        const c = parkCar(sim, x, y, 1, DECK_Z);
        player.inCar = c;
        c.driver = true;
        sim.combat.toggleEnterExitVehicle();
        expect(player.inCar).toBeNull();
        expect(player.level).toBe(1);
        expect(player.z).toBe(DECK_Z);
        stunts.followWalkerSurface(player);
        expect(player.level).toBe(1);
        expect(player.z).toBe(DECK_Z);
    });
});
