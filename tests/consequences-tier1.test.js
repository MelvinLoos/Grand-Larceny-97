import { describe, expect, it } from 'vitest';
import { TILE } from '../src/config.js';
import { boot } from './harness.js';

// Phase 6A: flag-gated law, economy and services (world.json) and APBs. Every rule below is driven by a story flag the test
// sets itself, against the real seeded city. With no rule active nothing here may change the world (golden.test.js).

const FLAG = { type: 'flag', key: 'x' };
const world = (over = {}) => ({
    schemaVersion: 1,
    boroughRules: {},
    serviceRules: {},
    patches: {},
    gates: {},
    checkpoints: {},
    ...over
});

async function setup(rules = {}, opts = {}) {
    const sim = await boot(1997, { populate: false, ...opts });
    const data = await import('../src/sim/consequences/data.js');
    const story = await import('../src/sim/missions/story.js');
    const cw = await import('../src/sim/consequences/world.js');
    data.setWorldDefs(world(rules));
    return { sim, data, story, cw, on: () => story.setFlag('x', 1) };
}

// A cop standing 120 px away on an open avenue: a witness for minor crimes and a pair of eyes for APB sightings
function withWitness(sim) {
    const { player, peds } = sim.state;
    player.x = 28.5 * TILE;
    player.y = 30.5 * TILE;
    const cop = sim.entities.spawnLawPed('cop', player.x + 120, player.y);
    peds.push(cop);
    return cop;
}
const run = (sim, seconds) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
        sim.clock.simClock.advance(1 / 60);
        sim.heat.updateHeat(1 / 60);
    }
};

describe('with no rule active', () => {
    it('is inert: neutral modifiers, no deferred crime, no service state, no APB', async () => {
        const { sim, cw } = await setup({
            boroughRules: { r: { borough: 'all', when: FLAG, crimeDelaySec: 30, payoutMul: 0.1 } },
            serviceRules: { s: { when: FLAG, target: { kind: 'spray' }, mode: 'trap' } }
        });
        const { player } = sim.state;
        expect(cw.modsAt(player.x, player.y).crimeDelaySec).toBe(0);
        expect(cw.serviceState({ id: 'bay:spray-parkside', kind: 'spray', borough: 'parkside' })).toBeNull();
        expect(cw.activeApbs()).toEqual([]);
        withWitness(sim);
        sim.heat.addCrime('wreck');
        expect(sim.state.heat.deferred).toEqual([]);
        expect(player.wanted).toBeGreaterThan(0.6);
    });
});

describe('borough law modifiers', () => {
    it('crimeDelaySec holds a street crime back, then the heat arrives', async () => {
        const { sim, on } = await setup({ boroughRules: { r: { borough: 'all', when: FLAG, crimeDelaySec: 10 } } });
        const { player, heat } = sim.state;
        withWitness(sim);
        on();
        sim.heat.addCrime('wreck');
        expect(player.wanted).toBe(0);
        expect(heat.deferred).toHaveLength(1);
        run(sim, 9);
        expect(player.wanted).toBe(0);
        run(sim, 1.5);
        expect(player.wanted).toBeGreaterThan(0.5);
        expect(heat.deferred).toHaveLength(0);
    });

    it('a deferred crime is dropped when the heat is cleared', async () => {
        const { sim, on } = await setup({ boroughRules: { r: { borough: 'all', when: FLAG, crimeDelaySec: 10 } } });
        withWitness(sim);
        on();
        sim.heat.addCrime('wreck');
        sim.heat.clearHeat();
        expect(sim.state.heat.deferred).toEqual([]);
    });

    it('maxMinorStars caps what minor crimes can add, but not a robbery', async () => {
        const { sim, on } = await setup({ boroughRules: { r: { borough: 'all', when: FLAG, maxMinorStars: 1 } } });
        const { player, heat } = sim.state;
        withWitness(sim);
        on();
        for (const cat of ['wreck', 'jack', 'assault', 'wreck', 'jack', 'assault']) {
            sim.heat.addCrime(cat);
            for (const k in heat.cooldowns) heat.cooldowns[k] = 0;
        }
        expect(player.wanted).toBeLessThan(2);
        expect(player.wanted).toBeGreaterThan(1);
        sim.heat.addCrime('robbery');
        expect(player.wanted).toBeGreaterThan(2);
    });

    it('policeSpawnDelayMul slows the dispatcher when the wanted level rises', async () => {
        const { sim, on } = await setup({
            boroughRules: { r: { borough: 'all', when: FLAG, policeSpawnDelayMul: 3 } }
        });
        const { player, heat } = sim.state;
        on();
        player.wanted = 1.2;
        sim.heat.updateHeat(1 / 60);
        expect(heat.fillTimer).toBeGreaterThan(7); // 2.5 s x 3, minus one frame
    });

    it('disableRoadblocks sets none up at three stars', async () => {
        for (const active of [false, true]) {
            const { sim, on } = await setup({
                boroughRules: { r: { borough: 'all', when: FLAG, disableRoadblocks: true } }
            });
            const { player, heat } = sim.state;
            if (active) on();
            player.wanted = 3;
            player.x = 28.5 * TILE;
            player.y = 30.5 * TILE;
            player.inCar = { speed: 300, vx: 300, vy: 0, angle: 0 };
            heat.roadblockCd = 0;
            const lawforce = await import('../src/lawforce.js');
            lawforce.updateRoadblocks(1 / 60);
            if (active) expect(heat.roadblockCd).toBe(0);
            else expect(heat.roadblockCd).toBeGreaterThan(0); // spawned (25 s) or looking again shortly (3 s)
        }
    });

    it('fireResponseDelayMul holds the NBFD back, then stretches its cooldown', async () => {
        const { sim, on } = await setup({
            boroughRules: { r: { borough: 'all', when: FLAG, fireResponseDelayMul: 3 } }
        });
        const { player, cars, emergency } = sim.state;
        on();
        player.x = 28.5 * TILE;
        player.y = 30.5 * TILE;
        cars.push({ hp: 0, sunk: false, burnT: 90, x: player.x + 200, y: player.y, typeKey: 'blitz', spec: {} });
        const emerg = await import('../src/emergency.js');
        emergency.fireCd = 0;
        for (let i = 0; i < 10; i++) emerg.updateEmergency(0.5); // 5 s of watching it burn: still holding (needs 12 s)
        expect(emergency.fireCd).toBeLessThanOrEqual(0);
        for (let i = 0; i < 40; i++) emerg.updateEmergency(0.5);
        expect(emergency.fireCd).toBeGreaterThan(40 * 3 - 25); // dispatched, and the cooldown is 40 s x 3
    });

    it('payoutMul and skimPct reduce what a mission pays, and the pager says why', async () => {
        const { sim, on } = await setup({
            boroughRules: { r: { borough: 'harbor', when: FLAG, payoutMul: 0.8, skimPct: 0.5 } }
        });
        const { player, mission } = sim.state;
        const runner = await import('../src/sim/missions/runner.js');
        const def = (borough) => ({
            id: `t-${borough}`,
            borough,
            title: 't',
            rewards: { cash: 1000, score: 0, effects: [] }
        });
        const pay = (borough) => {
            mission.definition = def(borough);
            mission.params = {};
            mission.active = true;
            player.cash = 0;
            runner.completeMission();
            return player.cash;
        };
        expect(pay('harbor')).toBe(1000);
        on();
        expect(pay('harbor')).toBe(400); // 1000 x 0.8 x (1 - 0.5)
        expect(pay('downtown')).toBe(1000);
    });

    it('curfew trickles heat only while a cop sees the breach', async () => {
        const { sim, on } = await setup({
            boroughRules: {
                r: { borough: 'all', when: FLAG, curfew: { heatPerSec: 0.5, armedOnFoot: true } }
            }
        });
        const { player } = sim.state;
        const enforcement = await import('../src/sim/consequences/enforcement.js');
        withWitness(sim);
        player.weaponIdx = 1;
        for (let i = 0; i < 40; i++) enforcement.updateEnforcement(0.25);
        expect(player.wanted).toBe(0); // curfew not in force yet
        on();
        for (let i = 0; i < 12; i++) enforcement.updateEnforcement(0.25); // 3 s x 0.5/s
        expect(player.wanted).toBeGreaterThan(1);
        expect(player.wanted).toBeLessThan(2); // capped at 2.99 and 3 s only reaches ~1.5
        player.wanted = 0;
        player.weaponIdx = 0; // holstered
        for (let i = 0; i < 12; i++) enforcement.updateEnforcement(0.25);
        expect(player.wanted).toBe(0);
    });
});

describe('Spray-B-Gone, bomb shop and export rules', () => {
    async function inBay(type, rules, carType = 'hellcrab') {
        const ctx = await setup(rules);
        const { sim } = ctx;
        const { bays, player, keys } = sim.state;
        const bay = bays.find((b) => b.type === type);
        const v = sim.city.DIR_VECS[bay.dir];
        const c = sim.entities.createCar(
            carType,
            bay.ex + v.dx * 60,
            bay.ey + v.dy * 60,
            sim.city.DIR_VECS[(bay.dir + 2) % 4].ang,
            'player'
        );
        sim.entities.addCar(c);
        player.inCar = c;
        player.x = c.x;
        player.y = c.y;
        keys.KeyW = true;
        return { ...ctx, bay, c, player };
    }
    const until = (sim, f, max = 600) => {
        for (let i = 0; i < max && !f(); i++) sim.tick(1);
        return f();
    };

    it('extort: the respray costs priceMul times as much', async () => {
        const { sim, bay, player, on } = await inBay('spray', {
            serviceRules: { s: { when: FLAG, target: { kind: 'spray' }, mode: 'extort', priceMul: 2.5 } }
        });
        on();
        player.cash = 5000;
        expect(until(sim, () => bay.state === 'service')).toBe(true);
        expect(until(sim, () => bay.state === 'idle')).toBe(true);
        expect(player.cash).toBe(5000 - 2500);
    });

    it('extort: refuses with the real price when the player cannot pay it', async () => {
        const { sim, bay, player, on } = await inBay('spray', {
            serviceRules: { s: { when: FLAG, target: { kind: 'spray' }, mode: 'extort', priceMul: 3 } }
        });
        on();
        player.cash = 2000;
        expect(until(sim, () => bay.state === 'reject')).toBe(true);
        expect(player.cash).toBe(2000);
    });

    it('trap: the shutter stays down 4 s, nothing is repaired or paid, probation is skipped, and the ambush sets the heat', async () => {
        const { sim, bay, c, player, on } = await inBay('spray', {
            serviceRules: {
                s: {
                    when: FLAG,
                    target: { kind: 'spray' },
                    mode: 'trap',
                    effects: [{ type: 'set_wanted', stars: 3 }]
                }
            }
        });
        on();
        player.cash = 5000;
        c.hp = 40;
        const t0 = sim.clock.simClock.now;
        expect(until(sim, () => bay.state === 'service')).toBe(true);
        const started = sim.clock.simClock.now;
        expect(until(sim, () => bay.state !== 'service')).toBe(true);
        expect(sim.clock.simClock.now - started).toBeGreaterThan(3.8); // 4 s, not the usual 1.5 s
        expect(sim.clock.simClock.now - t0).toBeLessThan(30);
        expect(player.cash).toBe(5000);
        expect(c.hp).toBe(40);
        expect(player.wanted).toBe(3);
        expect(player.probation).toBe(0);
    });

    it('bomb shop supply rule: the bomb costs priceMul times as much', async () => {
        const { sim, bay, c, player, on } = await inBay('bomb', {
            serviceRules: { s: { when: FLAG, target: { kind: 'bomb' }, mode: 'supply', priceMul: 1.5 } }
        });
        on();
        player.cash = 8000;
        expect(until(sim, () => bay.state === 'service')).toBe(true);
        expect(until(sim, () => bay.state !== 'service')).toBe(true);
        expect(c.hasBomb).toBe(true);
        expect(player.cash).toBe(8000 - 7500);
    });

    it('export: payoutMul scales the payout and every Nth delivery is a sting that pays nothing', async () => {
        const rules = {
            serviceRules: {
                s: { when: FLAG, target: { kind: 'export' }, mode: 'export', payoutMul: 0.5, stingEveryN: 2 }
            }
        };
        const first = await inBay('export', rules);
        first.on();
        first.c.hp = first.c.maxHp;
        first.player.cash = 0;
        expect(until(first.sim, () => !first.sim.state.cars.includes(first.c))).toBe(true);
        expect(first.player.cash).toBe(4000); // 8000 x 100% x 0.5
        expect(first.sim.state.story.counters['export:bay:export-harbor']).toBe(1);

        const second = await inBay('export', rules);
        second.on();
        second.sim.state.story.counters['export:bay:export-harbor'] = 1; // the previous delivery
        second.player.cash = 0;
        expect(until(second.sim, () => !second.sim.state.cars.includes(second.c))).toBe(true);
        expect(second.player.cash).toBe(0); // the 2nd delivery was the sting
        expect(second.player.wanted).toBe(2);
        expect(second.sim.state.story.counters['export:bay:export-harbor']).toBe(2);
    });
});

describe('gun shop and safehouse rules', () => {
    it('a supply rule reprices a rack and an empty shelf says so', async () => {
        const { sim, on } = await setup({
            serviceRules: {
                s: { when: FLAG, target: { id: 'shop:gun-w' }, mode: 'supply', priceMul: 2, lockedItems: ['rocket'] }
            }
        });
        const interiors = await import('../src/interiors.js');
        const upd = await import('../src/interiors-update.js');
        const shop = interiors.INTERIORS.find((s) => s.id === 'gun-w');
        const zone = (key) => shop.zones.find((z) => z.kind === 'buy' && z.key === key);
        expect(upd.promptText(shop, zone('pistol'), false)).toContain('$250');
        on();
        expect(upd.promptText(shop, zone('pistol'), false)).toContain('$500');
        expect(upd.promptText(shop, zone('rocket'), false)).toContain('NOT IN STOCK');
        // the other gun shop is untouched
        const east = interiors.INTERIORS.find((s) => s.id === 'gun-e');
        expect(
            upd.promptText(
                east,
                east.zones.find((z) => z.kind === 'buy' && z.key === 'pistol'),
                false
            )
        ).toContain('$250');
        void sim;
    });

    it('a seized safehouse cannot be bought, and says why', async () => {
        const { sim, on } = await setup({
            serviceRules: { s: { when: FLAG, target: { id: 'safehouse:sh-harbor' }, mode: 'seized' } }
        });
        const { player } = sim.state;
        const sh = await import('../src/safehouses.js');
        const upd = await import('../src/safehouse-update.js');
        const house = sh.SAFEHOUSES.find((h) => h.id === 'sh-harbor');
        const zone = house.zones.find((z) => z.kind === 'buy');
        const other = sh.SAFEHOUSES.find((h) => h.id === 'sh-midtown');
        const otherZone = other.zones.find((z) => z.kind === 'buy');
        on();
        player.cash = 99999;
        player.x = zone.x;
        player.y = zone.y;
        expect(upd.houseLock(house)).toBe('seized');
        expect(upd.safehousePrompt()).toMatch(/SEIZED/);
        expect(upd.safehouseContextAction()).toBe(true);
        expect(house.owned).toBe(false);
        expect(player.cash).toBe(99999);
        // an unrelated house still sells
        player.x = otherZone.x;
        player.y = otherZone.y;
        expect(upd.houseLock(other)).toBeNull();
        upd.safehouseContextAction();
        expect(other.owned).toBe(true);
    });

    it('a burned safehouse reads differently from a seized one', async () => {
        const { sim, on } = await setup({
            serviceRules: { s: { when: FLAG, target: { kind: 'safehouse', borough: 'all' }, mode: 'burned' } }
        });
        const sh = await import('../src/safehouses.js');
        const upd = await import('../src/safehouse-update.js');
        const house = sh.SAFEHOUSES[0];
        const zone = house.zones.find((z) => z.kind === 'buy');
        on();
        sim.state.player.x = zone.x;
        sim.state.player.y = zone.y;
        expect(upd.safehousePrompt()).toMatch(/BURNED/);
    });
});

describe('APBs', () => {
    async function driving(model, rules = {}) {
        const ctx = await setup(rules);
        const { sim } = ctx;
        const cop = withWitness(sim);
        const c = sim.entities.createCar(model, sim.state.player.x, sim.state.player.y, 0, 'player');
        sim.entities.addCar(c);
        sim.state.player.inCar = c;
        const enforcement = await import('../src/sim/consequences/enforcement.js');
        const look = (seconds) => {
            for (let i = 0; i < seconds * 4; i++) enforcement.updateEnforcement(0.25);
        };
        return { ...ctx, c, cop, look };
    }

    it('add_apb / clear_apb effects set and drop an APB on a model', async () => {
        const { sim } = await setup();
        const dlg = await import('../src/sim/missions/dialogue.js');
        const cw = await import('../src/sim/consequences/world.js');
        dlg.applyEffects([{ type: 'add_apb', model: 'blitz', durationHours: 6 }]);
        expect(cw.activeApb('blitz')).toBe(true);
        expect(cw.activeApb('hellcrab')).toBe(false);
        dlg.applyEffects([
            { type: 'add_apb', model: 'hellcrab', durationHours: 1 },
            { type: 'clear_apb', model: 'blitz' }
        ]);
        expect(cw.activeApbs()).toEqual(['hellcrab']);
        dlg.applyEffects([{ type: 'clear_apb' }]);
        expect(cw.activeApbs()).toEqual([]);
        void sim;
    });

    it('an APB lapses after its duration in world hours (skips count)', async () => {
        const { sim, cw } = await setup();
        const { worldClock } = await import('../src/sim/worldclock.js');
        cw.addApb('blitz', 6);
        worldClock.advanceHours(5);
        expect(cw.activeApb('blitz')).toBe(true);
        worldClock.advanceHours(2);
        expect(cw.activeApb('blitz')).toBe(false);
        void sim;
    });

    it('a patrol that sees a listed model builds heat steadily, capped below SWAT', async () => {
        const { sim, cw, look } = await driving('blitz');
        cw.addApb('blitz', 6);
        look(2);
        expect(sim.state.player.wanted).toBeGreaterThan(0.5);
        look(30);
        expect(sim.state.player.wanted).toBeLessThan(3);
        expect(sim.state.player.wanted).toBeGreaterThan(2);
    });

    it('does nothing for another model, an unseen car, a clean car or a lapsed APB', async () => {
        const other = await driving('hellcrab');
        other.cw.addApb('blitz', 6);
        other.look(10);
        expect(other.sim.state.player.wanted).toBe(0);

        const unseen = await driving('blitz');
        unseen.cw.addApb('blitz', 6);
        unseen.cop.hp = 0;
        unseen.look(10);
        expect(unseen.sim.state.player.wanted).toBe(0);

        const clean = await driving('blitz');
        clean.cw.addApb('blitz', 6);
        clean.c.clean = true;
        clean.look(10);
        expect(clean.sim.state.player.wanted).toBe(0);

        const lapsed = await driving('blitz');
        lapsed.cw.addApb('blitz', 1);
        const { worldClock } = await import('../src/sim/worldclock.js');
        worldClock.advanceHours(3);
        lapsed.look(10);
        expect(lapsed.sim.state.player.wanted).toBe(0);
    });
});

describe('conditional NPC schedules', () => {
    it('npcLocationAt takes the first entry that matches the hour AND the story', async () => {
        const { sim } = await setup();
        const { npcLocationAt } = await import('../src/sim/npcs.js');
        const club = { type: 'tile', tx: 10, ty: 10 };
        const motel = { type: 'tile', tx: 20, ty: 20 };
        const roster = {
            dj: {
                defaultLocation: { type: 'tile', tx: 1, ty: 1 },
                schedule: [
                    { startHour: 0, endHour: 0, location: motel, when: { type: 'mission_completed', id: 'blown-up' } },
                    { startHour: 20, endHour: 4, location: club }
                ]
            }
        };
        const done = new Set(['blown-up']);
        const after = { done: (id) => done.has(id), flags: {} };
        const before = { done: () => false, flags: {} };
        expect(npcLocationAt('dj', 22, roster, before)).toBe(club);
        expect(npcLocationAt('dj', 22, roster, after)).toBe(motel);
        expect(npcLocationAt('dj', 12, roster, before)).toEqual({ type: 'tile', tx: 1, ty: 1 });
        expect(npcLocationAt('dj', 12, roster, after)).toBe(motel); // the branch covers the whole day
        expect(npcLocationAt('dj', 22, roster)).toBe(club); // no ctx: conditional entries never match
        void sim;
    });
});

describe('story save: APBs, favor cooldowns and counters', () => {
    it('saves absolute clocks as time left and rebases them on a later session', async () => {
        const a = await setup();
        const { worldClock } = await import('../src/sim/worldclock.js');
        a.sim.clock.simClock.now = 500;
        a.cw.addApb('blitz', 6);
        a.cw.addApb('hellcrab', 0.5);
        a.sim.state.story.favorCooldowns = { f1: 500 + 90, f2: 400 }; // f2 already ready
        a.sim.state.story.counters = { 'export:bay:export-harbor': 3 };
        const saved = JSON.parse(JSON.stringify(a.story.storySave()));
        expect(saved.apbs.map((x) => x.model)).toEqual(['blitz', 'hellcrab']);
        expect(saved.apbs[0].hoursLeft).toBeCloseTo(6, 5);
        expect(saved.favorCooldowns).toEqual({ f1: 90 });
        expect(saved.counters).toEqual({ 'export:bay:export-harbor': 3 });
        void worldClock;

        const b = await setup(); // a new session: the clocks restart from zero
        expect(b.sim.clock.simClock.now).toBe(0);
        b.story.storyLoad(saved);
        expect(b.cw.activeApb('blitz')).toBe(true);
        const { worldClock: wc } = await import('../src/sim/worldclock.js');
        expect(b.sim.state.story.apbs.find((x) => x.model === 'blitz').until - wc.absHours()).toBeCloseTo(6, 5);
        expect(b.sim.state.story.favorCooldowns).toEqual({ f1: 90 });
        expect(b.sim.state.story.counters['export:bay:export-harbor']).toBe(3);
    });

    it('an older save without any of them loads as empty', async () => {
        const { sim, story, cw } = await setup();
        expect(story.storyLoad({ v: 1, flags: { a: 1 }, rep: {}, completed: ['m'], seenNodes: {} })).toBe(true);
        expect(sim.state.story.apbs).toEqual([]);
        expect(sim.state.story.favorCooldowns).toEqual({});
        expect(sim.state.story.counters).toEqual({});
        expect(cw.activeApbs()).toEqual([]);
    });

    it('a new run forgets them', async () => {
        const { sim, story, cw } = await setup();
        cw.addApb('blitz', 6);
        sim.state.story.counters.x = 1;
        story.resetStory();
        expect(sim.state.story.apbs).toEqual([]);
        expect(sim.state.story.counters).toEqual({});
    });
});
