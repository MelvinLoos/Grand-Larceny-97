import { describe, expect, it, vi } from 'vitest';
import { begin, openPier4 } from './helpers/cutscene-world.js';

// Every simRand() draw whose call stack runs through the cutscene module (and not through a generic effect it applied) is counted.
vi.mock('../src/sim/rng.js', async (orig) => {
    const real = await orig();
    return {
        ...real,
        simRand() {
            const st = new Error().stack ?? '';
            if (st.includes('missions/cutscene.js') && !st.includes('missions/dialogue.js'))
                globalThis.__cutsceneDraws = (globalThis.__cutsceneDraws ?? 0) + 1;
            return real.simRand();
        }
    };
});

const DT = 1 / 60;
const secs = (s) => Math.round(s / DT);

describe('cutscene runtime', () => {
    it('is inert until a cutscene starts: no lock, no camera, no ghosts', async () => {
        const w = await openPier4();
        w.sim.tick(30);
        expect(w.cutscene).toMatchObject({ active: false, lock: false, cam: null, relW: 0 });
        expect(w.cutscene.ghosts).toEqual([]);
    });

    it('locks input, takes the camera and steps through the beats once, in order', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(1);
        expect(w.mission.step).toBe('opener');
        expect(w.cutscene).toMatchObject({ active: true, lock: true });
        expect(w.cutscene.cam).not.toBeNull();
        w.sim.tick(secs(11));
        const caps = w.sim.log.filter((n) => n === 'caption');
        expect(caps).toHaveLength(2); // both captions, each once
        expect(w.sim.log.filter((n) => n === 'captionHide').length).toBeGreaterThanOrEqual(1);
        expect(w.sim.log.filter((n) => n === 'explosion')).toHaveLength(1);
        expect(w.sim.log.indexOf('caption')).toBeLessThan(w.sim.log.indexOf('explosion'));
    });

    it('a held drive key does not move a railed car: it sits exactly on its rail pose', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(1);
        const car = w.mission.entities.getaway;
        const start = { x: car.x, y: car.y, angle: car.angle };
        const c = w.math.compileCutscene(w.step);
        w.keys.KeyW = true;
        w.keys.KeyD = true;
        w.sim.tick(secs(9));
        const t = w.cutscene.t;
        const want = w.math.poseOf(c, 'getaway', t, start, w.spots.resolveLocation);
        expect(want.railed).toBe(true);
        expect(car.x).toBeCloseTo(want.x, 6);
        expect(car.y).toBeCloseTo(want.y, 6);
        expect(w.player.inCar).toBe(car);
        expect(w.player.x).toBeCloseTo(car.x, 6);
    });

    it('rolling hand-off: the player keeps the rail speed, then takes the wheel', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(secs(14) + 4);
        expect(w.cutscene.active).toBe(false);
        expect(w.mission.step).toBe('escape');
        const car = w.player.inCar;
        expect(car).toBe(w.mission.entities.getaway);
        expect(car.rail).toBeFalsy();
        expect(Math.hypot(car.vx, car.vy)).toBeGreaterThan(360); // 420 px/s on the rail, minus a few ticks of coasting drag
        w.keys.KeyW = true;
        w.sim.tick(30);
        expect(Math.hypot(car.vx, car.vy)).toBeGreaterThan(380); // still rolling, now under the player's control
    });

    it('is invulnerable mid-scene and vulnerable again afterwards', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(secs(2));
        const hp = w.player.hp;
        w.combat.damagePlayer(50);
        expect(w.player.hp).toBe(hp);
        w.sim.tick(secs(13));
        expect(w.cutscene.active).toBe(false);
        w.combat.damagePlayer(10);
        expect(w.player.hp).toBeLessThan(hp);
    });

    it('a set_flag beat lands while the scene is still running (so a world patch swaps on camera)', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(secs(5));
        expect(w.story.flags['act1.pier4_burned']).toBeUndefined();
        const rev = w.story.rev;
        w.sim.tick(secs(1));
        expect(w.story.flags['act1.pier4_burned']).toBe(1);
        expect(w.story.rev).toBeGreaterThan(rev);
        expect(w.cutscene.active).toBe(true);
    });

    it('handoff effects run once at the end: bridge:70 starts warning and the heat comes on', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(secs(13));
        expect(w.barge.bridgeHeld(70)).toBe(false);
        w.sim.tick(secs(1) + 4);
        expect(w.barge.bridgeHeld(70)).toBe(true);
        expect(Math.floor(w.player.wanted)).toBe(2);
    });

    it('draws nothing from the gameplay RNG: scripted blasts, gunfire, wrecks and captions use hash01', async () => {
        globalThis.__cutsceneDraws = 0;
        const w = await openPier4();
        begin(w);
        w.sim.tick(secs(15));
        expect(w.sim.events.totals().explosion).toBe(1); // the blast really went off
        expect(w.mission.entities.van2.hp).toBe(0); // and wrecked its van
        expect(globalThis.__cutsceneDraws).toBe(0);
    });

    it('brakes a car that was driven into the trigger at speed', async () => {
        const w = await openPier4((s) => {
            s.handoff = { effects: [] };
            s.beats = [];
        });
        w.sim.tick(1);
        const car = Object.assign({}, w.cars[0]);
        void car;
        const { createCar } = w.sim.entities;
        const mine = createCar('blitz', (w.run.tx + 6) * 144, (w.run.ty + 0.5) * 144, 0, 'player');
        w.sim.entities.addCar(mine);
        w.player.inCar = mine;
        mine.vx = 400;
        mine.speed = 400;
        begin(w);
        w.sim.tick(1);
        expect(mine.vx).toBe(0);
        expect(mine.speed).toBe(0);
    });

    it('seat_player vacates a different car first', async () => {
        const w = await openPier4();
        const { createCar, addCar } = w.sim.entities;
        const old = createCar('van', (w.run.tx + 6) * 144 + 60, (w.run.ty + 0.5) * 144, 0, 'player');
        addCar(old);
        begin(w);
        w.player.inCar = old;
        w.sim.tick(secs(7.1));
        expect(w.player.inCar).toBe(w.mission.entities.getaway);
        expect(old.driver).toBe(false);
        expect(old.aiMode).toBe('parked');
    });

    it('ghosts ambient traffic inside the radius and returns it after the scene once it is off screen', async () => {
        const w = await openPier4((s) => (s.suppress.center = 'getaway'));
        const { createCar, addCar } = w.sim.entities;
        const near = createCar('cabbie', (w.run.tx + 3) * 144, (w.run.ty + 0.5) * 144, 0, 'traffic');
        addCar(near);
        const far = createCar('cabbie', 85 * 144, 85 * 144, 0, 'traffic');
        addCar(far);
        begin(w);
        w.sim.tick(5);
        expect(near.ghost).toBe(true);
        expect(far.ghost).toBeFalsy();
        w.sim.tick(secs(15));
        expect(w.cutscene.active).toBe(false);
        w.camera.x = 0; // look away so the scene is off screen
        w.camera.y = 0;
        w.sim.tick(2);
        expect(near.ghost).toBe(false);
    });

    it('camera stays continuous across a rolling hand-off (no velocity-lead snap)', async () => {
        const w = await openPier4();
        begin(w);
        w.sim.tick(secs(13));
        let prev = { x: w.camera.x, y: w.camera.y };
        let worst = 0;
        let worstAccel = 0;
        let prevStep = 0;
        for (let i = 0; i < secs(3); i++) {
            w.sim.tick(1);
            const d = Math.hypot(w.camera.x - prev.x, w.camera.y - prev.y);
            worst = Math.max(worst, d);
            if (i > 0) worstAccel = Math.max(worstAccel, Math.abs(d - prevStep));
            prevStep = d;
            prev = { x: w.camera.x, y: w.camera.y };
        }
        expect(worst).toBeLessThan(12); // ~7 px/tick is the car itself at 420 px/s
        expect(worstAccel).toBeLessThan(2.5); // no step change in the camera's own speed
    });

    it('a walk beat places the ped on its closed-form pose (same maths as the retry tail and the Studio preview)', async () => {
        const w = await openPier4((s) => {
            s.beats = [{ atSec: 1, type: 'walk', handle: 'gun1', path: [s.spawn.van1.at], speedPx: 90 }];
            s.handoff = { effects: [] };
        });
        begin(w);
        w.sim.tick(1);
        const ped = w.mission.entities.gun1;
        const start = { x: ped.x, y: ped.y, angle: ped.angle };
        w.sim.tick(secs(3));
        const want = w.math.poseOf(
            w.math.compileCutscene(w.step),
            'gun1',
            w.cutscene.t,
            start,
            w.spots.resolveLocation
        );
        expect(want.railed).toBe(true);
        expect(ped.x).toBeCloseTo(want.x, 6);
        expect(ped.y).toBeCloseTo(want.y, 6);
        expect(ped.rail).toBe(true);
    });
});
