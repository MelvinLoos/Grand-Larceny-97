import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// PR 16: the scheduled river barge and the three bascule bridges.
// Every test runs with the weather pinned dry so the run is a pure function of the seed (no spray, no traction).

async function riverSim(seed = 1997) {
    const sim = await boot(seed);
    const bg = await import('../src/sim/barge.js');
    const { weather } = await import('../src/sim/weather.js');
    weather.override = 0;
    return { sim, bg };
}

const T = 144;

describe('scheduled river barge', () => {
    it('is docked, silent and dry for the whole golden window', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.barge.state).toBe('DOCKED');
        expect(bg.barge.moored).toBe('north');
        expect(bg.barge.y).toBe(6 * T);
        sim.tick(1200); // 20 s: past the 600-tick golden run
        expect(bg.barge.state === 'DOCKED' || bg.barge.state === 'SAIL').toBe(true);
        expect(sim.events.count('foghorn')).toBe(0);
        expect(bg.BRIDGES.every((b) => b.phase === bg.BRIDGE_PHASE.CLOSED)).toBe(true);
    }, 60000);

    it('does not move a single pixel during the 600-tick golden run', async () => {
        const { sim, bg } = await riverSim();
        const y0 = bg.barge.y;
        sim.tick(600);
        expect(bg.barge.y).toBe(y0);
        expect(bg.barge.dy).toBe(0);
        expect(bg.bridgeOpenCount()).toBe(0);
    }, 30000);

    it('departs on the timetable and docks on the south quay inside its slot', async () => {
        const { sim, bg } = await riverSim();
        sim.tick(60 * 21);
        expect(bg.barge.state).toBe('DOCKED');
        sim.tick(60 * 2); // past FIRST_DEPART = 22 s
        expect(bg.barge.state).toBe('SAIL');
        expect(bg.barge.moored).toBe(null);
        expect(bg.barge.y).toBeGreaterThan(6 * T);
        let arrived = -1;
        for (let s = 0; s < 120 && arrived < 0; s++) {
            sim.tick(60);
            if (bg.barge.state === 'DOCKED') arrived = 23 + s;
        }
        expect(arrived).toBeGreaterThan(0);
        const dwell = bg.FIRST_DEPART + bg.LEG_SLOT - arrived; // moored loading window before the next departure
        expect(dwell).toBeGreaterThan(10);
        expect(dwell).toBeLessThan(20);
        expect(bg.barge.moored).toBe('south');
        expect(bg.barge.y).toBe(55 * T);
        expect(Math.abs(bg.barge.x - 28.5 * T)).toBeLessThan(0.001);
    }, 200000);

    it('never opens more than one bridge at a time', async () => {
        const { sim, bg } = await riverSim();
        let worst = 0;
        sim.tick(60 * 70, () => {
            worst = Math.max(worst, bg.bridgeOpenCount());
        });
        expect(worst).toBe(1); // some bridge did lift, but never two
    }, 200000);
});

describe('bascule holding and gates', () => {
    it('holds 170 px short of the span, rings once and sounds one foghorn', async () => {
        const { sim, bg } = await riverSim();
        bg.barge.state = 'SAIL';
        bg.barge.moored = null;
        bg.barge.dir = 1;
        bg.barge.y = 14 * T - 360 - 60; // 60 px before the (HL = 190) holding point
        bg.barge.speed = 130;
        sim.tick(120);
        expect(bg.barge.state).toBe('HOLD');
        expect(Math.abs(bg.barge.y - (14 * T - 360))).toBeLessThan(8);
        expect(sim.events.count('foghorn')).toBe(1);
        expect(sim.events.count('bridgeBell')).toBe(1);
        const b14 = bg.BRIDGES[0];
        for (let s = 0; s < 12 && b14.phase !== bg.BRIDGE_PHASE.OPEN; s++) {
            sim.tick(60);
            if (b14.phase === bg.BRIDGE_PHASE.OPEN) break;
            expect(bg.barge.y + 190).toBeLessThan(14 * T); // never creeps under a bridge that is still lifting
        }
        expect(b14.phase).toBe(bg.BRIDGE_PHASE.OPEN);
        sim.tick(60 * 8);
        expect(bg.barge.y).toBeGreaterThan(15 * T); // through and clear
    }, 90000);

    it('traffic queues up behind the crossing arm without reversing', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.requestBridge(14)).toBe(true);
        const car = sim.entities.createCar('bumbler', 24.5 * T, 14 * T + 103, 0, 'traffic');
        sim.entities.addCar(car);
        car.roadDir = 0;
        car.nextRoadDir = 0;
        car.cruiseSpeed = 210;
        // keep the player close so the far-traffic recycler leaves this car exactly where the test put it
        sim.state.player.x = 25.5 * T;
        sim.state.player.y = 13.5 * T;
        sim.tick(150);
        // stopped behind the crossing arm on the fixed approach deck (x = 3960), clear of the N-S avenue...
        expect(car.x).toBeLessThan(3960);
        expect(car.x).toBeGreaterThan(24.5 * T); // but it did drive up to the queue
        // ...and its whole body (rear at car.x - 28) stays east of the northbound avenue lane at x = 3847:
        // the stopped Eastbound car never blocks a North/Southbound car on tx = 26.
        expect(car.x - 28).toBeGreaterThan(3847);
        expect(car.speed).toBeLessThan(12);
        expect(car.reverseTimer).toBe(0); // the stuck-unstick wiggle is suppressed while holding
        expect(bg.requestBridge(30)).toBe(false); // a second bridge may not open while one is out
    }, 60000);

    it('adds +45 to the opening span in the police flow field', async () => {
        const { sim, bg } = await riverSim();
        const field = sim.city.policeFlowDist;
        sim.city.buildFlowField(field, 26.5 * T, 14.5 * T);
        const closed = field[14][28];
        bg.requestBridge(14);
        sim.city.buildFlowField(field, 26.5 * T, 14.5 * T);
        const open = field[14][28];
        expect(closed).toBeLessThan(10);
        expect(open).toBeGreaterThan(closed + 80); // 45 per tile across the whole span
    }, 30000);

    it('keeps the pier head gate solid unless the barge is moored there', async () => {
        const { sim, bg } = await riverSim();
        const river = sim.river;
        expect(river.lowBarrierAt(4036, 864, 0, true)).toBe(null); // moored north: the head gate is open
        expect(river.lowBarrierAt(4036, 864, 0, false)).toBe(null);
        sim.tick(60 * 23); // cast off at 22 s
        expect(bg.barge.moored).toBe(null);
        expect(river.lowBarrierAt(4036, 864, 0, true)).not.toBe(null); // and shut behind it
        expect(river.lowBarrierAt(4036, 864, 40, true)).toBe(null); // airborne cars still clear it
    }, 60000);
});

describe('riding the deck', () => {
    it('drives onto the docked deck and is carried exactly with the hull', async () => {
        const { sim, bg } = await riverSim();
        const car = sim.entities.createCar('hellcrab', 26.5 * T, 6 * T, 0, 'player');
        sim.entities.addCar(car);
        const { player, keys } = sim.state;
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        keys.KeyW = true;
        sim.tick(80);
        keys.KeyW = false;
        expect(car.onBarge).toBe(true);
        expect(car.z).toBeCloseTo(10, 5);
        expect(Math.abs(car.x - bg.barge.x)).toBeLessThan(60); // inside the 132 px deck coaming

        // cast off and ride: the parked car must move by exactly the hull's displacement, never slip off
        bg.barge.state = 'SAIL';
        bg.barge.moored = null;
        const y0 = car.y;
        const by0 = bg.barge.y;
        sim.tick(240);
        expect(bg.barge.y - by0).toBeGreaterThan(300);
        expect(car.onBarge).toBe(true);
        expect(car.y - y0).toBeCloseTo(bg.barge.y - by0, 6);
        expect(Math.abs(car.x - bg.barge.x)).toBeLessThan(60); // inside the coaming
        expect(car.sink).toBe(0);
    }, 90000);

    it('stays glued to the deck while the barge sails under an open bridge', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.requestBridge(14)).toBe(true);
        for (let i = 0; i < 11 * 60 && bg.BRIDGES[0].phase !== bg.BRIDGE_PHASE.OPEN; i++) sim.tick(1);
        expect(bg.BRIDGES[0].phase).toBe(bg.BRIDGE_PHASE.OPEN);
        // hull just north of the span, sailing south through it
        bg.barge.moored = null;
        bg.barge.state = 'SAIL';
        bg.barge.dir = 1;
        bg.barge.x = 4104;
        bg.barge.y = 14 * T - 260;
        bg.barge.speed = 130;
        const car = sim.entities.createCar('hellcrab', bg.barge.x, bg.barge.y, 0, 'player');
        sim.entities.addCar(car);
        const { player } = sim.state;
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        let worstDy = 0;
        let badZ = 0;
        for (let i = 0; i < 200; i++) {
            sim.tick(1);
            worstDy = Math.max(worstDy, Math.abs(car.y - bg.barge.y)); // relative to the moving hull
            if (car.z > 12) badZ++; // climbed onto a leaf or container roof (should stay at deck z = 10)
        }
        expect(bg.barge.y).toBeGreaterThan(14 * T); // it did sail into the span
        expect(worstDy).toBeLessThan(8); // never slid relative to the hull (no rail clamp under the bridge)
        expect(badZ).toBe(0); // never shoved up onto a leaf or container roof
        expect(car.onBarge).toBe(true);
        expect(car.sink).toBe(0);
    }, 90000);
});

describe('bascule stunts', () => {
    async function openedBridge() {
        const ctx = await riverSim();
        expect(ctx.bg.requestBridge(14)).toBe(true);
        let open = false;
        for (let i = 0; i < 12 * 60 && !open; i++) {
            ctx.sim.tick(1);
            open = ctx.bg.BRIDGES[0].phase === ctx.bg.BRIDGE_PHASE.OPEN;
        }
        expect(open).toBe(true);
        return ctx;
    }

    it('launches off a raised leaf to the far bank for BRIDGE JUMP!', async () => {
        const { sim, bg } = await openedBridge();
        expect(bg.barge.y).toBe(6 * T); // still moored, so the span below is open water
        const car = sim.entities.createCar('hellcrab', 3900, 14.5 * T, 0, 'player');
        sim.entities.addCar(car);
        const { player, keys } = sim.state;
        player.inCar = car;
        player.score = 0;
        player.multiplier = 1;
        car.vx = 260; // already rolling: the 144 px leaf is a short run-up
        car.speed = 260;
        keys.KeyW = true;
        let air = false;
        for (let i = 0; i < 240 && !air; i++) {
            sim.tick(1);
            air = car.airborne;
        }
        keys.KeyW = false;
        expect(air).toBe(true);
        expect(car.jump.fromBascule).toBe(true);
        let landed = false;
        for (let i = 0; i < 300 && !landed; i++) {
            sim.tick(1);
            landed = !car.airborne || car.sink > 0;
        }
        expect(player.score).toBe(7500);
    }, 120000);

    it('sticks a short hop onto the barge waiting below for BARGE LANDING!', async () => {
        const { sim, bg } = await openedBridge();
        bg.barge.y = 14.5 * T; // the hull is under the open span
        const car = sim.entities.createCar('hellcrab', 4000, 14.5 * T + 30, 0, 'player');
        sim.entities.addCar(car);
        const { player } = sim.state;
        player.inCar = car;
        player.score = 0;
        player.multiplier = 1;
        const LIFT = 200; // below MIN_LAUNCH_SPEED: rolls off the lip instead of being thrown
        let onDeck = false;
        for (let i = 0; i < 240 && !onDeck; i++) {
            if (!car.airborne) {
                car.vx = LIFT;
                car.vy = 0;
            }
            sim.tick(1);
            onDeck = car.onBarge;
        }
        expect(onDeck).toBe(true);
        expect(player.score).toBe(5000);
        expect(car.z).toBeCloseTo(10, 5);
    }, 120000);
});

describe('barge containers & clear approaches', () => {
    // put the hull over open water (row 40, clear of every bridge) so the deck / container surfaces win
    function placeHull(bg) {
        bg.barge.x = 28.5 * T;
        bg.barge.y = 40 * T; // 5760: container A centre at y = 5636, open bay at 5760
        bg.barge.moored = null;
    }

    it('rides container roofs at z = 26 and keeps the central Ro-Ro bay at z = 10', async () => {
        const { sim, bg } = await riverSim();
        const { CONTAINER_Z, BARGE_Z } = sim.config;
        placeHull(bg);
        expect({ ...sim.river.surfaceAt(4104, 5636) }).toMatchObject({ barge: true, container: true, z: CONTAINER_Z });
        expect({ ...sim.river.surfaceAt(4104, 5760) }).toMatchObject({ barge: true, container: false, z: BARGE_Z });
    }, 30000);

    it('lands a falling car on a container roof, then drops it to the deck when it drives off', async () => {
        const { sim, bg } = await riverSim();
        const { CONTAINER_Z, BARGE_Z } = sim.config;
        placeHull(bg);
        const car = sim.entities.createCar('hellcrab', 4104, 5636, 0, 'player'); // straight over container A
        sim.entities.addCar(car);
        sim.state.player.inCar = car;
        car.airborne = true;
        car.vz = 0;
        car.z = 40;
        for (let i = 0; i < 120 && car.airborne; i++) sim.tick(1);
        expect(car.airborne).toBe(false);
        expect(car.z).toBeCloseTo(CONTAINER_Z, 1); // landed on the container roof
        // drive off the roof edge over the open bay: the surface there is the deck, so it drops z 26 -> 10
        car.y = 5696;
        for (let i = 0; i < 90; i++) sim.tick(1);
        expect(car.z).toBeCloseTo(BARGE_Z, 1);
        expect(car.sink).toBe(0);
    }, 60000);

    it('is solid at deck level: a point inside a container footprint is pushed out', async () => {
        const { bg } = await riverSim();
        placeHull(bg);
        const o = { x: 4104, y: 5636 };
        expect(bg.overContainerLocal(o.x - bg.barge.x, o.y - bg.barge.y)).toBe(true); // starts inside
        expect(bg.bargeContainerResolve(o, 15)).toBe(true);
        expect(bg.overContainerLocal(o.x - bg.barge.x, o.y - bg.barge.y)).toBe(false); // pushed clear
    }, 30000);

    it('never blocks the tx = 26 N-S avenue while an Eastbound car waits at the x = 3960 gate', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.requestBridge(14)).toBe(true);
        const east = sim.entities.createCar('bumbler', 24.5 * T, 14 * T + 103, 0, 'traffic');
        sim.entities.addCar(east);
        east.roadDir = 0;
        east.nextRoadDir = 0;
        east.cruiseSpeed = 210;
        // a Northbound car on the tx = 26 avenue (lane x = 3847), south of the junction, heading north
        const north = sim.entities.createCar('bumbler', 3847, 15.5 * T, -Math.PI / 2, 'traffic');
        sim.entities.addCar(north);
        north.roadDir = 3;
        north.nextRoadDir = 3;
        north.cruiseSpeed = 210;
        sim.state.player.x = 25.5 * T;
        sim.state.player.y = 13.5 * T;
        let passed = false;
        for (let i = 0; i < 400 && !passed; i++) {
            sim.tick(1);
            if (north.y < 13.5 * T) passed = true; // cleared the junction to the north
        }
        expect(passed).toBe(true);
        expect(east.x).toBeLessThan(3960); // still waiting behind the gate
    }, 90000);
});

describe('render contract', () => {
    it('builds the bridge overlay from static rows that match the live timetable order', async () => {
        const { RIVER } = await import('../src/river.js');
        const bg = await import('../src/sim/barge.js');
        // RiverFx maps RIVER.bridges at initPixi time, when BRIDGES is still empty (buildCity runs later).
        // The overlay indexes its sprites by this order, so the live array must line up row for row.
        expect(RIVER.bridges).toEqual([14, 30, 50]);
        expect(bg.BRIDGES.map((b) => b.row)).toEqual(RIVER.bridges);
    });
});

describe('swimmers pass under bridges; cars stay on the deck', () => {
    const P = { x: 4104, y: 14 * T + 4 }; // a point inside the row-14 north guardrail band

    it('a dry walker and a car still hit the rail on a closed bridge', async () => {
        const { sim } = await riverSim();
        sim.state.player.swimming = false;
        expect(sim.river.lowBarrierAt(P.x, P.y, 18, true)).not.toBe(null); // walker on the deck
        expect(sim.river.lowBarrierAt(P.x, P.y, 18, false)).not.toBe(null); // car at deck height
    }, 30000);

    it('a swimmer swims out under a closed bridge', async () => {
        const { sim } = await riverSim();
        sim.state.player.swimming = true;
        expect(sim.river.lowBarrierAt(P.x, P.y, 0, true)).toBe(null); // z=0 swimmer slips under the raised rail
    }, 30000);

    it('a swimmer swims out under an open bridge', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.requestBridge(14)).toBe(true);
        for (let i = 0; i < 11 * 60 && bg.BRIDGES[0].phase !== bg.BRIDGE_PHASE.OPEN; i++) sim.tick(1);
        expect(bg.BRIDGES[0].phase).toBe(bg.BRIDGE_PHASE.OPEN);
        sim.state.player.swimming = true;
        expect(sim.river.lowBarrierAt(P.x, P.y, 0, true)).toBe(null);
    }, 90000);
});

describe('bridge deck height is continuous across both hinges', () => {
    it('no vertical cliff at x = 3960 or 4248 while a leaf is up', async () => {
        const { sim, bg } = await riverSim();
        expect(bg.requestBridge(14)).toBe(true);
        for (let i = 0; i < 11 * 60 && bg.BRIDGES[0].phase !== bg.BRIDGE_PHASE.OPEN; i++) sim.tick(1);
        expect(bg.BRIDGES[0].phase).toBe(bg.BRIDGE_PHASE.OPEN);
        const y = 14.5 * T;
        for (const x of [3959, 3960, 3961, 4247, 4248, 4249]) {
            const z = sim.river.surfaceAt(x, y).z;
            expect(Math.abs(z - 18)).toBeLessThan(1); // DECK_Z stays flat through the hinge at every lift
        }
    }, 90000);
});

describe('cars slide off bridge guardrails', () => {
    it('a car wedged 3px inside the north rail slides east instead of pinning', async () => {
        const { sim } = await riverSim();
        const car = sim.entities.createCar('hellcrab', 4050, 14 * T + 5, 0, 'player'); // 3 px inside the north rail
        sim.entities.addCar(car);
        const { player, keys } = sim.state;
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        const x0 = car.x;
        keys.KeyW = true;
        sim.tick(45);
        keys.KeyW = false;
        expect(car.y).toBeGreaterThanOrEqual(14 * T + 8); // pushed cleanly out of the rail band
        expect(car.x).toBeGreaterThan(x0 + 40); // rolled east along the span, not pinned
        expect(car.speed).toBeGreaterThan(60);
    }, 30000);
});
