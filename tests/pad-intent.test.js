import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// Puts the player in the parked Hellcrab, then runs `script(i)` for n steps
async function inCar(seed = 1997) {
    const sim = await boot(seed);
    const { player, cars } = sim.state;
    const car = cars.find((c) => c.typeKey === 'hellcrab' && c.aiMode === 'parked');
    player.x = car.x;
    player.y = car.y + 20;
    sim.combat.toggleEnterExitVehicle();
    expect(player.inCar).toBe(car);
    return { sim, car };
}

const pose = ({ car, sim }) => [car.x, car.y, car.angle, sim.rng.getState()];

describe('gamepad intent path', () => {
    it('analog gas + steer matches W + D exactly (forward)', async () => {
        const kb = await inCar();
        kb.sim.tick(120, () => Object.assign(kb.sim.state.keys, { KeyW: true, KeyD: true }));
        const pd = await inCar();
        const { pad } = pd.sim.state;
        pd.sim.tick(120, () => Object.assign(pad, { active: true, gas: 1, steer: 1 }));
        expect(pose(pd)).toEqual(pose(kb));
        expect(kb.car.angle).not.toBe(0);
    });

    it('steers like A / D while reversing (steerFactor flips sign)', async () => {
        const kb = await inCar();
        kb.sim.tick(150, () => Object.assign(kb.sim.state.keys, { KeyS: true, KeyA: true }));
        const pd = await inCar();
        const { pad } = pd.sim.state;
        pd.sim.tick(150, () => Object.assign(pad, { active: true, brake: 1, steer: -1 }));
        expect(pose(pd)).toEqual(pose(kb));
        expect(kb.car.vx ** 2 + kb.car.vy ** 2).toBeGreaterThan(1); // it really backed up
    });

    it('half gas accelerates less than full gas', async () => {
        const full = await inCar();
        full.sim.tick(60, () => Object.assign(full.sim.state.pad, { active: true, gas: 1 }));
        const half = await inCar();
        half.sim.tick(60, () => Object.assign(half.sim.state.pad, { active: true, gas: 0.5 }));
        expect(half.car.speed).toBeGreaterThan(0);
        expect(half.car.speed).toBeLessThan(full.car.speed);
    });

    it('the handbrake bit slows the car', async () => {
        const free = await inCar();
        free.sim.tick(90, () => Object.assign(free.sim.state.pad, { active: true, gas: 1 }));
        const held = await inCar();
        held.sim.tick(90, () => Object.assign(held.sim.state.pad, { active: true, gas: 1, handbrake: true }));
        expect(held.car.speed).toBeLessThan(free.car.speed);
    });

    it('an inactive pad is ignored even with stale values', async () => {
        const a = await inCar();
        a.sim.tick(90, () => Object.assign(a.sim.state.keys, { KeyW: true }));
        const b = await inCar();
        Object.assign(b.sim.state.pad, { active: false, gas: 1, steer: 1, fire: true, handbrake: true });
        b.sim.tick(90, () => Object.assign(b.sim.state.keys, { KeyW: true }));
        expect(pose(b)).toEqual(pose(a));
    });

    it('does not draw extra RNG values compared with the keyboard run', async () => {
        const kb = await inCar();
        kb.sim.tick(60, () => Object.assign(kb.sim.state.keys, { KeyW: true }));
        const pd = await inCar();
        pd.sim.tick(60, () => Object.assign(pd.sim.state.pad, { active: true, gas: 1 }));
        expect(pd.sim.rng.getState()).toEqual(kb.sim.rng.getState());
    });

    it('moves on foot with the left stick (point-to-go path)', async () => {
        const sim = await boot();
        const { player, pad } = sim.state;
        const x0 = player.x;
        sim.tick(60, () => Object.assign(pad, { active: true, mx: 1, my: 0, mmag: 1 }));
        expect(player.x).toBeGreaterThan(x0 + 20);
    });

    it('the right stick aims on foot', async () => {
        const sim = await boot();
        const { player, pad } = sim.state;
        sim.tick(2, () => Object.assign(pad, { active: true, aimOn: true, aimAngle: -1.2, fire: false }));
        expect(player.angle).toBeCloseTo(-1.2, 5);
    });
});
