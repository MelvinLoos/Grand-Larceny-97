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

// --- articulated cable: the truck is driven kinematically (position + heading set each step) and the towed car is
// solved by updateTow alone, so these tests see only the cable physics
describe('tow cable', () => {
    const DT = 1 / 60;
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

    // A towed car hooked by its front (angle 0) or rear (angle PI) bumper behind a tow truck facing +x, walls off
    async function hooked(sign) {
        const ctx = await open();
        const { sim, sp, tow } = ctx;
        tow.towProbe.blocked = () => false;
        const truck = mk(sim, 'towtruck', sp.x, sp.y, 'player', 0);
        truck.driver = true;
        sim.state.player.inCar = truck;
        const hitchX = sp.x - truck.spec.l * tow.HITCH_FRAC;
        const target = mk(sim, 'bumbler', hitchX - 6 - 27, sp.y, 'parked', sign > 0 ? 0 : Math.PI);
        sim.state.keys.KeyT = true;
        tow.updateTow(DT);
        sim.state.keys.KeyT = false;
        tow.updateTow(DT);
        expect(truck.towing).toBe(target);
        const drive = (angle, speed) => {
            truck.angle = angle;
            truck.vx = Math.cos(angle) * speed;
            truck.vy = Math.sin(angle) * speed;
            truck.x += truck.vx * DT;
            truck.y += truck.vy * DT;
            tow.updateTow(DT);
        };
        return { ...ctx, truck, target, drive };
    }

    it('swings progressively round a 90 degree corner, lagging the truck, then settles behind it', async () => {
        const { tow, truck, target, drive } = await hooked(1);
        for (let i = 0; i < 90; i++) drive(0, 200); // taut and straight
        let prev = target.angle;
        let maxStep = 0;
        let minStep = 0;
        for (let i = 0; i < 90; i++) {
            drive((Math.PI / 2) * ((i + 1) / 90), 200);
            const d = wrap(target.angle - prev);
            prev = target.angle;
            maxStep = Math.max(maxStep, d);
            minStep = Math.min(minStep, d);
        }
        const lag = truck.angle - target.angle;
        expect(lag).toBeGreaterThan(0.25); // articulated: it trails the truck's heading round the arc...
        expect(lag).toBeLessThan(1.35); // ...but is dragged round, not left behind
        expect(maxStep).toBeLessThan(0.08); // progressive: no single-step snap
        expect(minStep).toBeGreaterThan(-0.01); // and it never turns back the other way
        expect(truck.towing).not.toBeNull();
        for (let i = 0; i < 120; i++) drive(Math.PI / 2, 200);
        expect(Math.abs(wrap(target.angle - Math.PI / 2))).toBeLessThan(0.08); // settled behind the truck
        expect(tow.towCable(truck).slack).toBe(false);
    });

    it('remembers which bumper was hooked: front stays nose-first, rear is dragged tail-first', async () => {
        const front = await hooked(1);
        for (let i = 0; i < 90; i++) front.drive(0, 200);
        expect(front.tow.towCable(front.truck).sign).toBe(1);
        expect(Math.abs(wrap(front.target.angle))).toBeLessThan(0.05);
        expect(front.target.vx).toBeGreaterThan(150);

        const rear = await hooked(-1);
        for (let i = 0; i < 90; i++) rear.drive(0, 200);
        expect(rear.tow.towCable(rear.truck).sign).toBe(-1);
        expect(Math.abs(wrap(rear.target.angle - Math.PI))).toBeLessThan(0.05); // still facing the way it was parked
        expect(rear.target.vx).toBeGreaterThan(150); // ...while moving the other way: backward
    });

    it('goes slack under braking without yanking the car back, and stops at the bed instead of passing through', async () => {
        const { tow, truck, target, drive } = await hooked(1);
        for (let i = 0; i < 90; i++) drive(0, 200);
        let minVx = Infinity;
        let slack = false;
        let minGap = Infinity;
        let maxGap = 0;
        for (let i = 0; i < 40; i++) {
            drive(0, Math.max(0, 200 * (1 - (i + 1) / 30))); // 0.5 s hard brake to a standstill
            const c = tow.towCable(truck);
            slack ||= c.slack;
            minGap = Math.min(minGap, c.dist);
            maxGap = Math.max(maxGap, c.dist);
            minVx = Math.min(minVx, target.vx);
        }
        expect(slack).toBe(true);
        expect(minVx).toBeGreaterThan(-1); // never dragged backward
        expect(minGap).toBeGreaterThan(3.5); // the bumper stops at MIN_GAP, never through the hitch
        expect(maxGap).toBeLessThan(15.5);
        expect(Math.hypot(target.vx, target.vy)).toBeLessThan(40); // and the pair has come to rest together
        expect(Math.hypot(target.x - truck.x, target.y - truck.y)).toBeGreaterThan((truck.spec.w + target.spec.w) / 2);
    });

    it('is pushed out of a wall cleanly, then snaps the cable once the truck has pulled it too far', async () => {
        const { tow, truck, target, drive } = await hooked(1);
        for (let i = 0; i < 60; i++) drive(0, 200);
        const r = target.spec.w * 0.52;
        const wallX = target.x + 30; // a pillar face in the towed car's way (the truck is already past it)
        tow.towProbe.blocked = (x, _y, rad) => x + rad > wallX;
        let inside = false;
        for (let i = 0; i < 30 && truck.towing; i++) {
            drive(0, 200);
            if (target.x + r > wallX + 0.01) inside = true;
        }
        expect(inside).toBe(false); // pushed out / held clear, never inside the wall
        expect(truck.towing).toBeNull(); // 200 px/s away from a pinned car: the cable gives way
        expect(target.towedBy).toBeNull();
        expect(truck.lightsOnly).toBe(false);
    });

    it('winches in after hooking instead of teleporting the car, and draws no random numbers', async () => {
        const { sim, tow, truck, target } = await hooked(1);
        const rng0 = sim.rng.getState();
        const x0 = target.x;
        tow.updateTow(DT);
        expect(Math.abs(target.x - x0)).toBeLessThan(2);
        for (let i = 0; i < 30; i++) tow.updateTow(DT);
        expect(sim.rng.getState()).toEqual(rng0);
        expect(tow.towCable(truck).len).toBeGreaterThanOrEqual(15);
    });
});
