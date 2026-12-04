import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open() {
    const sim = await boot(1997, { populate: false });
    const sp = sim.city.LANDMARKS.playerSpawn;
    sim.state.camera.x = sim.state.player.x = sp.x;
    sim.state.camera.y = sim.state.player.y = sp.y;
    const tow = await import('../src/sim/tow.js');
    return { sim, sp, tow, ...sim.state };
}
const mk = (sim, type, x, y, ai = 'parked', angle = 0) => {
    const c = sim.entities.createCar(type, x, y, angle, ai);
    sim.entities.addCar(c);
    return c;
};
// A tow truck under the player, facing +x, with a parked car just behind its hitch (hitch = 37 px behind the truck)
function rig(ctx, type = 'bumbler') {
    const { sim, sp } = ctx;
    const truck = mk(sim, 'towtruck', sp.x, sp.y, 'player');
    truck.driver = true;
    sim.state.player.inCar = truck;
    const target = mk(sim, type, sp.x - 37 - 27 - 4, sp.y);
    return { truck, target };
}
const press = (sim) => {
    sim.state.keys.KeyT = true;
    sim.tick(1);
    sim.state.keys.KeyT = false;
    sim.tick(1);
};

describe('tow hook', () => {
    it('hooks a driverless car at the hitch, lights the beacon and links both ends', async () => {
        const ctx = await open();
        const { truck, target } = rig(ctx);
        press(ctx.sim);
        expect(truck.towing).toBe(target);
        expect(target.towedBy).toBe(truck);
        expect(truck.lightsOnly).toBe(true);
        expect(ctx.tow.towLoad(truck)).toBeLessThan(1);
        expect(ctx.tow.towTopMul(truck)).toBe(0.8);
    });

    it('keeps the links out of JSON so a snapshot never sees a cycle', async () => {
        const ctx = await open();
        const { truck } = rig(ctx);
        press(ctx.sim);
        expect(truck.towing).not.toBeNull();
        expect(() => JSON.stringify(truck)).not.toThrow();
        expect(Object.keys(truck)).not.toContain('towing');
    });

    it('refuses tanks, heavy cars, driven cars and mission cars', async () => {
        for (const make of [
            (ctx, x, y) => mk(ctx.sim, 'tank', x, y),
            (ctx, x, y) => mk(ctx.sim, 'hauler', x, y),
            (ctx, x, y) => {
                const c = mk(ctx.sim, 'bumbler', x, y, 'traffic');
                c.driver = true;
                return c;
            },
            (ctx, x, y) => {
                const c = mk(ctx.sim, 'bumbler', x, y);
                c.missionCar = true;
                return c;
            }
        ]) {
            const ctx = await open();
            const { sim, sp } = ctx;
            const truck = mk(sim, 'towtruck', sp.x, sp.y, 'player');
            truck.driver = true;
            sim.state.player.inCar = truck;
            make(ctx, sp.x - 70, sp.y);
            press(sim);
            expect(truck.towing).toBeNull();
        }
    });

    it('only hooks from a tow truck', async () => {
        const ctx = await open();
        const { sim, sp } = ctx;
        const car = mk(sim, 'bumbler', sp.x, sp.y, 'player');
        car.driver = true;
        sim.state.player.inCar = car;
        mk(sim, 'bumbler', sp.x - 60, sp.y);
        press(sim);
        expect(car.towing).toBeNull();
    });

    it('follows the truck through a drive, holding the bar length and slowing the truck', async () => {
        const ctx = await open();
        const { sim } = ctx;
        const { truck, target } = rig(ctx);
        press(sim);
        sim.state.keys.KeyW = true;
        sim.tick(40);
        expect(truck.towing).toBe(target);
        const gap = Math.hypot(truck.x - target.x, truck.y - target.y);
        // truck half + hitch 2 + bar 10 + towed half (bumbler 54 / 2)
        expect(gap).toBeGreaterThan(60);
        expect(gap).toBeLessThan(90);
        expect(Math.hypot(target.vx, target.vy)).toBeGreaterThan(20);
        expect(Math.hypot(truck.vx, truck.vy)).toBeLessThanOrEqual(380 * 0.8 + 1);
    });

    it('lets go on H, on leaving the truck, on a wreck, and when the bar is stretched', async () => {
        for (const how of ['press', 'exit', 'wreck', 'stretch', 'free']) {
            const ctx = await open();
            const { sim } = ctx;
            const { truck, target } = rig(ctx);
            press(sim);
            expect(truck.towing).toBe(target);
            if (how === 'press') press(sim);
            if (how === 'exit') {
                sim.state.player.inCar = null;
                sim.tick(1);
            }
            if (how === 'wreck') {
                truck.hp = 0;
                sim.tick(1);
            }
            if (how === 'stretch') {
                target.x -= 400; // yanked far away by something else
                sim.tick(1);
            }
            if (how === 'free') {
                const i = sim.state.cars.indexOf(target);
                sim.state.cars.splice(i, 1);
                (await import('../src/ecs/cars.js')).freeCar(target);
            }
            expect([how, truck.towing]).toEqual([how, null]);
            expect(truck.lightsOnly).toBe(false);
            expect(target.towedBy).toBeNull();
        }
    });

    it('draws no random numbers across a hook, a tow and a release', async () => {
        const ctx = await open();
        const { sim } = ctx;
        const { truck } = rig(ctx);
        const rng0 = sim.rng.getState();
        sim.state.keys.KeyT = true;
        ctx.tow.updateTow(1 / 60);
        sim.state.keys.KeyT = false;
        ctx.tow.updateTow(1 / 60);
        expect(truck.towing).not.toBeNull();
        ctx.tow.releaseTow(truck);
        expect(sim.rng.getState()).toEqual(rng0);
    });

    it('sells the hooked car at the export bay and keeps the truck', async () => {
        const ctx = await open();
        const { sim } = ctx;
        const bay = sim.state.bays.find((b) => b.type === 'export');
        expect(bay).toBeDefined();
        // nosed into the bay (facing away from its door), the hooked car trailing outside behind it
        const v = sim.city.DIR_VECS[bay.dir];
        const inAng = sim.city.DIR_VECS[(bay.dir + 2) % 4].ang;
        const truck = mk(sim, 'towtruck', bay.x + v.dx * 46, bay.y + v.dy * 46, 'player', inAng);
        truck.driver = true;
        sim.state.player.inCar = truck;
        sim.state.player.x = truck.x;
        sim.state.player.y = truck.y;
        const back = 46 + 37 + 29 + 4;
        const target = mk(sim, 'blitz', bay.x + v.dx * back, bay.y + v.dy * back, 'parked', inAng);
        press(sim);
        expect(truck.towing).toBe(target);
        const cash0 = sim.state.player.cash;
        // the rig sits just outside the shutter: the bay only looks at distance and eligibility
        for (let i = 0; i < 400 && sim.state.player.cash === cash0; i++) sim.tick(1);
        expect(sim.state.player.cash).toBe(cash0 + 5000); // blitz exportValue at full hp
        expect(sim.state.cars.includes(target)).toBe(false);
        expect(truck.towing).toBeNull();
        expect(truck.lightsOnly).toBe(false);
        expect(sim.state.cars.includes(truck)).toBe(true);
        expect(sim.state.player.inCar).toBe(truck);
    });
});
