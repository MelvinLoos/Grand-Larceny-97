import { describe, expect, it } from 'vitest';
import { boot, snapshot } from './harness.js';

// The player is an ECS entity behind a write-through view; input reaches the sim only through sim/input.js
async function open() {
    const sim = await boot(1997, { populate: false });
    const sp = sim.city.LANDMARKS.playerSpawn;
    sim.state.player.x = sp.x;
    sim.state.player.y = sp.y;
    return { sim, sp, ...sim.state };
}
async function drive(type, angle = 0) {
    const o = await open();
    const c = o.sim.entities.createCar(type, o.sp.x, o.sp.y, angle, 'player');
    o.sim.entities.addCar(c);
    c.driver = true;
    o.player.inCar = c;
    o.player.x = c.x;
    o.player.y = c.y;
    return { ...o, c };
}
const stickAt = (stick, deg, mag = 1) => {
    stick.active = true;
    stick.x = Math.cos((deg * Math.PI) / 180);
    stick.y = Math.sin((deg * Math.PI) / 180);
    stick.mag = mag;
};

describe('player entity', () => {
    it('is a PLAYER-kind entity whose view reads and writes the component arrays', async () => {
        const { sim, player } = await open();
        const { Identity, KIND } = await import('../src/ecs/world.js');
        const { Health, PlayerState } = await import('../src/ecs/player.js').then(async (m) => ({
            ...m,
            Health: (await import('../src/ecs/peds.js')).Health
        }));
        expect(Identity.kind[player.eid]).toBe(KIND.PLAYER);
        player.hp -= 30;
        expect(Health.hp[player.eid]).toBe(70);
        player.score = 1234;
        expect(PlayerState.score[player.eid]).toBe(1234);
        player.deadReason = 'BUSTED!';
        expect(PlayerState.deadReason[player.eid]).toBe(2);
        expect(() => (player.deadReason = 'nope')).toThrow();
        expect(sim.state.player).toBe(player);
    });

    it('keeps ammo as live numbers: Infinity, decrement, += and whole-array assignment', async () => {
        const { player } = await open();
        expect(player.ammo[0]).toBe(Infinity);
        player.ammo[1]--;
        expect(player.ammo[1]).toBe(35);
        player.ammo[2] += 50;
        expect(player.ammo[2]).toBe(50);
        player.ammo = [Infinity, 36, 0, 0, 0, 0, 0, 0];
        expect(Array.from(player.ammo)).toEqual([Infinity, 36, 0, 0, 0, 0, 0, 0]);
        expect(player.ammo.length).toBe(8); // the full eight-slot weapon bar (PR 21)
    });

    it('survives populateWorld (respawn state reset, same entity)', async () => {
        const { sim, player } = await open();
        const eid = player.eid;
        player.hp = 3;
        player.swimming = true;
        sim.entities.populateWorld();
        expect(player.eid).toBe(eid);
        expect(player.hp).toBe(100);
    });
});

describe('keyboard input', () => {
    it('W/S and the arrow keys throttle; A/D and arrows steer', async () => {
        const { sim, c, keys } = await drive('hellcrab');
        keys.KeyW = true;
        sim.tick(30);
        expect(c.speed).toBeGreaterThan(50);
        keys.KeyW = false;
        keys.ArrowDown = true;
        sim.tick(60);
        expect(c.throttle).toBeGreaterThan(0);
        keys.ArrowDown = false;
        c.vx = c.vy = 0; // stop reversing so steering is not inverted
        keys.KeyW = true;
        const a0 = c.angle;
        keys.ArrowRight = true;
        sim.tick(20);
        expect(c.angle).toBeGreaterThan(a0);
        keys.ArrowRight = false;
        keys.KeyA = true;
        const a1 = c.angle;
        sim.tick(20);
        expect(c.angle).toBeLessThan(a1);
    });

    it('Space is the handbrake in a car but the fire key on foot', async () => {
        const { sim, c, keys } = await drive('hellcrab');
        keys.Space = true;
        sim.tick(1);
        expect(c.handbrake).toBe(true);
        expect(sim.log).not.toContain('shoot');
        // PR 21: holding Space to drift must NEVER spend pistol / uzi rounds as a drive-by shot
        expect(sim.state.player.ammo[1]).toBe(36);
        expect(sim.state.player.ammo[3]).toBe(0);
        keys.Space = false;
        sim.tick(1);
        expect(c.handbrake).toBe(false);

        const f = await open();
        f.player.weaponIdx = 1;
        f.keys.Space = true;
        f.sim.tick(2);
        expect(f.player.ammo[1]).toBe(35); // one shot on press, cooldown covers the second step
    });

    it('in a fire engine Space blasts the jet instead of braking; touch BRAKE only brakes', async () => {
        const jet = await drive('firetruck');
        jet.keys.Space = true;
        jet.sim.tick(1);
        expect(jet.c.handbrake).toBe(false);
        expect(jet.sim.log).toContain('hoseAt');
        jet.keys.Space = false;
        jet.sim.log.length = 0;
        jet.keys.Brake = true;
        jet.sim.tick(2);
        expect(jet.c.handbrake).toBe(true);
        expect(jet.sim.log).not.toContain('hoseAt');
    });

    it('B arms once per press, not once per frame', async () => {
        const { sim, c, keys } = await drive('hellcrab');
        c.hasBomb = true;
        keys.KeyB = true;
        sim.tick(1);
        expect(c.bombArmed).toBe(true);
        c.bombArmed = false; // simulate it being cleared while B is still held
        sim.tick(3);
        expect(c.bombArmed).toBe(false); // held key does not re-arm
        keys.KeyB = false;
        sim.tick(1);
        keys.KeyB = true;
        sim.tick(1);
        expect(c.bombArmed).toBe(true);
    });

    it('on foot WASD moves at 165 px/s, normalised on diagonals', async () => {
        const { sim, player, keys } = await open();
        const x0 = player.x;
        keys.KeyD = true;
        sim.tick(30);
        expect(player.x - x0).toBeCloseTo(165 * 0.5, 0);
        keys.KeyD = false;
        const { x, y } = player;
        keys.KeyS = true;
        keys.KeyA = true;
        sim.tick(30);
        expect(Math.hypot(player.x - x, player.y - y)).toBeCloseTo(165 * 0.5, 0);
    });

    it('mouse held aims at the cursor and fires', async () => {
        const { sim, player, mouse } = await open();
        mouse.down = true;
        mouse.worldX = player.x;
        mouse.worldY = player.y + 500;
        sim.tick(1);
        expect(player.angle).toBeCloseTo(Math.PI / 2, 5);
        expect(player.ammo[1]).toBe(35);
    });
});

describe('touch input', () => {
    it('stick point-to-go: drives toward the stick, throttle scaled by heading error', async () => {
        const { sim, c, stick } = await drive('hellcrab');
        stickAt(stick, 0, 1);
        sim.tick(1);
        const aligned = c.throttle;
        expect(aligned).toBeGreaterThan(0.95);
        stickAt(stick, 90, 1);
        sim.tick(1);
        expect(c.throttle).toBeLessThan(aligned); // half-throttle-ish when pointing sideways
        const a0 = c.angle;
        sim.tick(10);
        expect(c.angle).toBeGreaterThan(a0); // turns toward +y
    });

    it('stick behind the car reverses, with hysteresis between 2.0 and 2.4 rad', async () => {
        const { sim, c, stick } = await drive('hellcrab');
        stickAt(stick, 170, 1); // 2.97 rad off: reverse
        sim.tick(1);
        expect(c.vx).toBeLessThan(0);
        // 2.2 rad off (126 deg): inside the dead band, stays in reverse because it was reversing
        c.angle = 0;
        stickAt(stick, 126, 1);
        sim.tick(1);
        const { inputState } = await import('../src/sim/input.js');
        expect(inputState.stickReverse).toBe(true);
        // fresh (never reversed) at the same angle stays forward
        stick.active = false;
        sim.tick(1);
        expect(inputState.stickReverse).toBe(false);
        c.angle = 0;
        stickAt(stick, 126, 1);
        sim.tick(1);
        expect(inputState.stickReverse).toBe(false);
        // leaving reverse needs <= 2.0 rad (115 deg)
        stickAt(stick, 170, 1);
        sim.tick(1);
        expect(inputState.stickReverse).toBe(true);
        c.angle = 0;
        stickAt(stick, 100, 1);
        sim.tick(1);
        expect(inputState.stickReverse).toBe(false);
    });

    it('a tank never reverses on the stick: it pivots in place', async () => {
        const { sim, c, stick } = await drive('tank');
        stickAt(stick, 170, 1);
        const { inputState } = await import('../src/sim/input.js');
        sim.tick(5);
        expect(inputState.stickReverse).toBe(false);
        expect(Math.abs(c.angle)).toBeGreaterThan(0.1);
    });

    it('stick on foot sets pace from the magnitude and faces the stick', async () => {
        const { sim, player, stick } = await open();
        const x0 = player.x;
        stickAt(stick, 0, 0.5);
        sim.tick(30);
        expect(player.x - x0).toBeCloseTo(165 * 0.5 * 0.5, 0);
        expect(player.angle).toBeCloseTo(0, 5);
    });

    it('touch FIRE nudges the aim onto a nearby ped; mouse fire does not', async () => {
        const { sim, player, peds, keys, mouse } = await open();
        const ped = sim.entities.newPedAt?.(player.x + 200, player.y + 60);
        const target =
            ped ??
            (await import('../src/ecs/peds.js')).newPed({
                x: player.x + 200,
                y: player.y + 60,
                role: 'civilian',
                hp: 50,
                angle: 0,
                speed: 0,
                color: '#fff',
                hair: '#000',
                skin: '#fa0',
                panicTimer: 0,
                shootTimer: 0,
                burst: 0,
                turf: -1,
                leaderIdx: -1,
                waypointIdx: 0,
                wpT: 0
            });
        peds.push(target);
        player.angle = 0;
        keys.Fire = true;
        sim.tick(1);
        expect(player.angle).toBeGreaterThan(0.1);
        expect(player.ammo[1]).toBe(35);
        keys.Fire = false;
        mouse.down = true;
        mouse.worldX = player.x + 500;
        mouse.worldY = player.y;
        sim.tick(1);
        expect(player.angle).toBeCloseTo(0, 5);
    });

    it('is deterministic: the same input script gives the same snapshot', async () => {
        const run = async () => {
            const { sim, c, stick, keys } = await drive('hellcrab');
            for (let i = 0; i < 120; i++) {
                stickAt(stick, (i * 3) % 360, 0.8);
                keys.Brake = i % 40 > 30;
                sim.tick(1);
            }
            return [snapshot(sim), c.x, c.y];
        };
        expect(await run()).toEqual(await run());
    });
});
