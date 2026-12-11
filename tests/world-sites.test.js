import { describe, expect, it } from 'vitest';
import { MAP_SIZE, T_ALLEY, T_BLDG, TILE } from '../src/config.js';
import { RIVER } from '../src/river.js';
import { boot } from './harness.js';

// Phase 6B: compound gates, bridge checkpoints and a bascule raised on purpose.

const FLAG = { type: 'flag', key: 'x' };
const GATE_AT = { x0: 4, y0: 20, x1: 4, y1: 20 };

async function setup(world) {
    const sim = await boot(1997, { populate: false });
    const data = await import('../src/sim/consequences/data.js');
    const story = await import('../src/sim/missions/story.js');
    const cw = await import('../src/sim/consequences/world.js');
    const sites = await import('../src/sim/consequences/sites.js');
    data.setWorldDefs({
        schemaVersion: 1,
        boroughRules: {},
        serviceRules: {},
        patches: {},
        gates: {},
        checkpoints: {},
        ...world
    });
    return { sim, story, cw, sites, on: () => story.setFlag('x', 1) };
}
const tick = (t, n = 1) => {
    for (let i = 0; i < n; i++) {
        t.cw.updateWorldRules();
        t.sites.updateSites();
    }
};

describe('compound gates', () => {
    const gate = {
        g: {
            label: 'g',
            compound: 'precinct-east',
            at: GATE_AT,
            whenOpen: FLAG,
            whenHostile: { type: 'flag', key: 'h' },
            guards: 3
        }
    };

    it('is a solid wall in a new game and a drive-through while allied', async () => {
        const t = await setup({ gates: gate });
        tick(t);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_BLDG);
        t.on();
        tick(t);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_ALLEY);
        t.story.setFlag('x', 0);
        tick(t);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_BLDG);
    });

    it('posts armed guards while hostile, from hash01 only, and removes them again', async () => {
        const positions = [];
        for (let run = 0; run < 2; run++) {
            const t = await setup({ gates: gate });
            const { player, peds } = t.sim.state;
            player.x = 4.5 * TILE;
            player.y = 22.5 * TILE;
            t.story.setFlag('h', 1);
            const before = t.sim.rng.getState();
            tick(t, 3);
            const guards = peds.filter((p) => p.gateGuard === 'g');
            expect(guards.length).toBeGreaterThan(0);
            expect(guards.every((p) => p.aiMode === 'hostile')).toBe(true);
            expect(t.sim.rng.getState()).toBe(before); // no simRand draw
            positions.push(guards.map((p) => [Math.round(p.x), Math.round(p.y)]));
            t.story.setFlag('h', 0);
            tick(t, 2);
            expect(peds.some((p) => p.gateGuard)).toBe(false);
        }
        expect(positions[0]).toEqual(positions[1]); // deterministic
    });
});

describe('bridge checkpoints', () => {
    const ckpt = {
        c: {
            label: 'East bridge',
            when: FLAG,
            at: { bridge: 'bridge:22', side: 'east' },
            scan: ['wanted', 'apbModel'],
            heat: 1.2
        }
    };
    const place = (t) => {
        const { player } = t.sim.state;
        player.x = 50.5 * TILE;
        player.y = 22.5 * TILE;
    };

    it('does nothing until its flag is set, then posts two cops beside (never on) the road', async () => {
        const t = await setup({ checkpoints: ckpt });
        place(t);
        tick(t, 2);
        expect(t.sim.state.peds.some((p) => p.checkpoint)).toBe(false);
        t.on();
        tick(t, 2);
        const cops = t.sim.state.peds.filter((p) => p.checkpoint === 'c');
        expect(cops).toHaveLength(2);
        for (const p of cops) {
            expect(p.role).toBe('cop');
            const tx = Math.floor(p.x / TILE);
            const ty = Math.floor(p.y / TILE);
            expect(t.sim.city.tileAtWorld(p.x, p.y)).not.toBe(undefined);
            expect([3, 4, 5]).not.toContain(t.sim.state.mapGrid[ty][tx]); // not on a lane
            void tx;
        }
    });

    it('scans a wanted player once per pass and adds heat, but not a clean one', async () => {
        const t = await setup({ checkpoints: ckpt });
        place(t);
        t.on();
        tick(t, 2);
        tick(t, 2);
        expect(t.sim.state.player.wanted).toBe(0);
        t.sim.state.player.wanted = 0.3;
        t.sim.clock.simClock.now += 30;
        tick(t);
        expect(t.sim.state.player.wanted).toBeGreaterThan(1.2);
        const w = t.sim.state.player.wanted;
        tick(t, 5); // cooldown: no second scan
        expect(t.sim.state.player.wanted).toBeLessThanOrEqual(w + 0.001);
    });

    it('never blocks traffic: the soak with the checkpoint active keeps its junctions moving', async () => {
        const t = await setup({ checkpoints: ckpt });
        place(t);
        t.on();
        t.sim.tick(1800);
        const stuck = t.sim.state.cars.filter((c) => c.aiMode === 'traffic' && c.stuckT > 10);
        expect(stuck).toEqual([]);
    }, 120000);
});

describe('forceBridge', () => {
    it('runs WARNING, LIFTING, OPEN, holds, then lowers', async () => {
        const sim = await boot(1997, { populate: false });
        const bg = await import('../src/sim/barge.js');
        const row = RIVER.bridges[0];
        const b = bg.bridgeByRowAt(row);
        expect(bg.forceBridge(row, 20)).toBe(true);
        expect(b.phase).toBe(bg.BRIDGE_PHASE.WARNING);
        const seen = new Set();
        for (let i = 0; i < 60 * 60; i++) {
            sim.tick(1);
            seen.add(b.phase);
            if (b.phase === bg.BRIDGE_PHASE.CLOSED) break;
        }
        expect([...seen]).toEqual([1, 2, 3, 4, 0]);
        expect(bg.bridgeHeld(row)).toBe(false);
    }, 60000);

    it('stays up for the whole hold and police route round it', async () => {
        const sim = await boot(1997, { populate: false });
        const bg = await import('../src/sim/barge.js');
        const row = RIVER.bridges[0];
        bg.forceBridge(row, 40);
        sim.tick(60 * 25); // warn 6 + lift 4 + 15 s into the hold
        expect(bg.bridgeByRowAt(row).phase).toBe(bg.BRIDGE_PHASE.OPEN);
        expect(bg.bridgeHeld(row)).toBe(true);
        expect((await import('../src/sim/barge.js')).bridgeTileCost(48, row)).toBeGreaterThan(300); // police route round it
    }, 60000);

    it('refuses a second bridge while one is open, and extends one that is already up', async () => {
        await boot(1997, { populate: false });
        const bg = await import('../src/sim/barge.js');
        const [a, b] = RIVER.bridges;
        expect(bg.forceBridge(a, 20)).toBe(true);
        expect(bg.forceBridge(b, 20)).toBe(false);
        const until = bg.bridgeByRowAt(a).holdUntil;
        expect(bg.forceBridge(a, 60)).toBe(true);
        expect(bg.bridgeByRowAt(a).holdUntil).toBeGreaterThan(until);
    });

    it('an arriving barge adopts the raised bridge and the hold lapsing never lowers it onto the hull', async () => {
        const sim = await boot(1997, { populate: false });
        const bg = await import('../src/sim/barge.js');
        const row = RIVER.bridges[0];
        const b = bg.bridgeByRowAt(row);
        bg.forceBridge(row, 12);
        sim.tick(60 * 12); // OPEN now
        expect(b.phase).toBe(bg.BRIDGE_PHASE.OPEN);
        // pin the hull on the span (bow past the near edge, stern not clear) while the hold lapses
        const pin = () => {
            bg.barge.state = 'SAIL';
            bg.barge.moored = null;
            bg.barge.dir = 1;
            bg.barge.speed = 0;
            bg.barge.y = row * TILE + 40;
        };
        sim.tick(60 * 20, pin);
        expect(bg.bridgeHeld(row)).toBe(false);
        expect(b.phase).toBe(bg.BRIDGE_PHASE.OPEN); // never lowered onto the hull
        sim.tick(60 * 40); // the barge sails on and the leaves come down
        expect(b.phase).toBe(bg.BRIDGE_PHASE.CLOSED);
        void MAP_SIZE;
    }, 60000);
});

describe('closing gates and compromised safehouses', () => {
    it('a closing gate waits while a car is stopped inside it, then solidifies once it leaves', async () => {
        const t = await setup({
            gates: { g: { label: 'g', compound: 'precinct-east', at: GATE_AT, whenOpen: FLAG } }
        });
        t.on();
        tick(t);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_ALLEY);
        const car = t.sim.entities.createCar('hellcrab', 4.5 * TILE, 20.5 * TILE, 0, 'parked');
        t.sim.entities.addCar(car);
        t.story.setFlag('x', 0);
        tick(t);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_ALLEY); // not walled in on top of the car
        tick(t, 5);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_ALLEY);
        car.x = 30 * TILE; // driven away
        tick(t);
        expect(t.sim.state.mapGrid[20][4]).toBe(T_BLDG);
    });

    it('a seized safehouse gets tape and a burned one scorch on its entrance, and both clear again', async () => {
        const t = await setup({
            serviceRules: {
                a: { label: 'a', when: FLAG, target: { id: 'safehouse:sh-harbor' }, mode: 'seized' },
                b: { label: 'b', when: FLAG, target: { id: 'safehouse:sh-midtown' }, mode: 'burned' }
            }
        });
        const grid = await import('../src/world/grid.js');
        const { SAFEHOUSE_DEFS } = await import('../src/safehouses.js');
        const at = (id) => {
            const [tx, ty] = SAFEHOUSE_DEFS.find((d) => d.id === id).tiles[0];
            return ty * MAP_SIZE + tx;
        };
        tick(t);
        expect(grid.worldOverlay.size).toBe(0);
        t.on();
        tick(t);
        expect(grid.worldOverlay.get(at('sh-harbor'))).toBe('tape');
        expect(grid.worldOverlay.get(at('sh-midtown'))).toBe('scorch');
        expect(grid.tileDirty.version).toBeGreaterThan(0);
        t.story.setFlag('x', 0);
        tick(t);
        expect(grid.worldOverlay.size).toBe(0);
    });

    it('checkpoint cops stand a tile clear of every lane when there is room', async () => {
        const t = await setup({
            checkpoints: { c: { label: 'c', when: FLAG, at: { tx: 10, ty: 22 }, scan: ['wanted'], heat: 1 } }
        });
        t.sim.state.player.x = 10.5 * TILE;
        t.sim.state.player.y = 22.5 * TILE;
        t.on();
        tick(t, 2);
        const cops = t.sim.state.peds.filter((p) => p.checkpoint);
        expect(cops.length).toBe(2);
        for (const p of cops) {
            for (const [dx, dy] of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1]
            ]) {
                const tt = t.sim.city.tileAtWorld(p.x + dx * TILE * 0.5, p.y + dy * TILE * 0.5);
                expect([3, 4, 5]).not.toContain(tt);
            }
        }
    });
});
