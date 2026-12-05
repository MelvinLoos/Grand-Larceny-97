import { describe, expect, it } from 'vitest';
import { WORLD_SIZE } from '../src/config.js';
import { boot } from './harness.js';

// PR 20A: spendable $ CASH (player.cash) is split from arcade SCORE (player.score, PTS). This suite locks the split,
// the deterministic (zero-RNG) NPC cash drops, on-foot-only collection, armoured-van loot and the Wasted/Busted fee.

async function open() {
    const sim = await boot(1997, { populate: true });
    const loot = await import('../src/loot.js');
    const { newPed } = await import('../src/ecs/peds.js');
    return { sim, loot, newPed };
}

const makePed = (newPed, role, x, y, over = {}) =>
    newPed({ x, y, angle: 0, speed: 0, color: '#cccccc', role, hp: 30, ...over });

describe('cash vs score split', () => {
    it('a fresh game starts at $0 and 0 PTS', async () => {
        const { sim } = await open();
        expect(sim.state.player.cash).toBe(0);
        expect(sim.state.player.score).toBe(0);
        expect(sim.state.player.multiplier).toBe(1);
        expect(sim.state.player.comboTimer).toBe(0);
    });

    it('addScore awards PTS (×multiplier), never cash, and arms the 3.5 s drawer', async () => {
        const { sim } = await open();
        const feedback = await import('../src/feedback.js');
        const { player } = sim.state;
        player.multiplier = 3;
        feedback.addScore(100, 1000, 1000);
        expect(player.score).toBe(300);
        expect(player.cash).toBe(0);
        expect(player.comboTimer).toBeCloseTo(3.5, 5);
        player.multiplier = 1;
        feedback.addScore(50);
        expect(player.score).toBe(350);
    });

    it('populateWorld resets cash, score, multiplier and comboTimer to zero', async () => {
        const { sim } = await open();
        const { player } = sim.state;
        player.cash = 5000;
        player.score = 9999;
        player.multiplier = 7;
        player.comboTimer = 2;
        sim.entities.populateWorld();
        expect(player.cash).toBe(0);
        expect(player.score).toBe(0);
        expect(player.multiplier).toBe(1);
        expect(player.comboTimer).toBe(0);
    });
});

describe('physical NPC cash drops (deterministic, zero simRand)', () => {
    it('rolls the exact per-district citizen range', async () => {
        const { loot, newPed } = await open();
        const W = WORLD_SIZE;
        // One sample point well inside each quadrant, derived from the world size so a bigger map keeps the same probe.
        const ranges = {
            downtown: [[18, 110], W * 0.25, W * 0.25],
            parkside: [[10, 60], W * 0.75, W * 0.25],
            midtown: [[6, 38], W * 0.25, W * 0.75],
            harbor: [[4, 28], W * 0.75, W * 0.75]
        };
        for (const [[lo, hi], x, y] of Object.values(ranges)) {
            const ped = makePed(newPed, 'civilian', x, y);
            const amount = loot.cashAmountFor(ped);
            expect(amount).toBeGreaterThanOrEqual(lo);
            expect(amount).toBeLessThanOrEqual(hi);
        }
    });

    it('gangsters $45-$165, guards/bosses $85-$250, law & medics $0', async () => {
        const { loot, newPed } = await open();
        for (let i = 0; i < 8; i++) {
            const g = loot.cashAmountFor(makePed(newPed, 'gangster', 2000 + i * 90, 2000));
            expect(g).toBeGreaterThanOrEqual(Math.round(45 * 0.9)); // lowest district bump floor
            expect(g).toBeLessThanOrEqual(Math.round(165 * 1.15));
            const guard = loot.cashAmountFor(makePed(newPed, 'guard', 2000 + i * 90, 2000));
            expect(guard).toBeGreaterThanOrEqual(85);
            expect(guard).toBeLessThanOrEqual(250);
            const boss = loot.cashAmountFor(makePed(newPed, 'boss', 2000 + i * 90, 2000));
            expect(boss).toBeGreaterThanOrEqual(85);
            expect(boss).toBeLessThanOrEqual(250);
        }
        expect(loot.cashAmountFor(makePed(newPed, 'cop', 2000, 2000))).toBe(0);
        expect(loot.cashAmountFor(makePed(newPed, 'swat', 2000, 2000))).toBe(0);
        expect(loot.cashAmountFor(makePed(newPed, 'fed', 2000, 2000))).toBe(0);
        expect(loot.cashAmountFor(makePed(newPed, 'medic', 2000, 2000))).toBe(0);
    });

    it('dropPedCash consumes zero simRand draws and leaves a cash wad', async () => {
        const { sim, loot, newPed } = await open();
        const ped = makePed(newPed, 'civilian', 2000, 2000);
        const before = sim.rng.getState();
        loot.dropPedCash(ped);
        expect(sim.rng.getState()).toBe(before); // no gameplay RNG consumed
        const wads = sim.state.pickups.filter((p) => p.kind === 'cash');
        expect(wads).toHaveLength(1);
        expect(wads[0].amount).toBeGreaterThan(0);
        expect(wads[0].ttl).toBeCloseTo(22, 5);
    });

    it('a player kill always drops a cash wad; law/medic kills do not', async () => {
        const { sim, newPed } = await open();
        const civ = makePed(newPed, 'civilian', 2000, 2000);
        sim.state.peds.push(civ);
        sim.combat.damagePed(civ, 999, true);
        expect(sim.state.pickups.some((p) => p.kind === 'cash')).toBe(true);

        const cop = makePed(newPed, 'cop', 2200, 2000);
        sim.state.peds.push(cop);
        const cashBefore = sim.state.pickups.filter((p) => p.kind === 'cash').length;
        sim.combat.damagePed(cop, 999, true);
        expect(sim.state.pickups.filter((p) => p.kind === 'cash').length).toBe(cashBefore);
    });
});

describe('cash wad collection is on-foot only', () => {
    it('collects within 28 px on foot, crediting cash (not score)', async () => {
        const { sim, newPed } = await open();
        const { player } = sim.state;
        const ped = makePed(newPed, 'civilian', player.x + 200, player.y);
        sim.state.peds.push(ped);
        sim.combat.damagePed(ped, 999, true);
        const wad = sim.state.pickups.find((p) => p.kind === 'cash');
        expect(wad).toBeTruthy();
        player.inCar = null;
        player.deadTimer = 0;
        player.x = wad.x;
        player.y = wad.y;
        const cashBefore = player.cash;
        const scoreBefore = player.score;
        sim.tick(1);
        expect(player.cash).toBe(cashBefore + wad.amount);
        expect(player.score).toBe(scoreBefore); // cash pickup adds NO PTS
        expect(sim.state.pickups.includes(wad)).toBe(false);
    });

    it('does NOT collect while driving a car', async () => {
        const { sim, newPed } = await open();
        const { player } = sim.state;
        const ped = makePed(newPed, 'civilian', player.x + 300, player.y);
        sim.state.peds.push(ped);
        sim.combat.damagePed(ped, 999, true);
        const wad = sim.state.pickups.find((p) => p.kind === 'cash');
        const car = sim.entities.createCar('bumbler', wad.x, wad.y, 0, 'player');
        sim.entities.addCar(car);
        player.inCar = car;
        player.x = wad.x;
        player.y = wad.y;
        const cashBefore = player.cash;
        sim.tick(1);
        expect(player.cash).toBe(cashBefore); // roadkill gives $0 automatic cash
        expect(sim.state.pickups.includes(wad)).toBe(true);
    });

    it('despawns an uncollected wad after its ~22 s lifetime', async () => {
        const { sim, newPed } = await open();
        const { player } = sim.state;
        const ped = makePed(newPed, 'civilian', 2000, 2000);
        sim.state.peds.push(ped);
        sim.combat.damagePed(ped, 999, true);
        const wad = sim.state.pickups.find((p) => p.kind === 'cash');
        wad.ttl = 0.02;
        player.x = 100;
        player.y = 100; // far away: it cannot be collected, only expires
        sim.tick(3);
        expect(sim.state.pickups.includes(wad)).toBe(false);
    });
});

describe('armoured van loot bags', () => {
    it('a wrecked armoured van bursts 3-4 $500 cash bags', async () => {
        const { sim } = await open();
        const { player } = sim.state;
        const van = sim.entities.createCar('van', player.x + 320, player.y, 0, 'parked');
        van.armoredLoot = true;
        sim.entities.addCar(van);
        sim.combat.destroyCar(van, true);
        const bags = sim.state.pickups.filter((p) => p.kind === 'cash');
        expect(bags.length === 3 || bags.length === 4).toBe(true);
        const total = bags.reduce((n, b) => n + b.amount, 0);
        expect(total).toBe(bags.length * 500);
        expect(total).toBeGreaterThanOrEqual(1500);
        expect(total).toBeLessThanOrEqual(2000);
    });
});

describe('stores spend cash, larceny earns cash AND PTS', () => {
    it('an Ammo-Rama purchase deducts cash, never score', async () => {
        const { sim } = await open();
        const interiors = await import('../src/interiors.js');
        const ix = await import('../src/interiors-update.js');
        const shop = interiors.INTERIORS.find((s) => s.kind === 'gun_shop');
        const { player } = sim.state;
        const zone = shop.zones.find((z) => z.key === 'pistol');
        player.cash = 5000;
        player.score = 0;
        player.weaponIdx = 0;
        player.ammo[1] = 0;
        player.inCar = null;
        player.x = zone.x;
        player.y = zone.y;
        ix.triggerContextAction();
        expect(player.cash).toBe(4750); // -$250 (PR 21 pistol pad price)
        expect(player.ammo[1]).toBe(36); // a full pistol pack
        expect(player.score).toBe(0); // no PTS for spending
    });
});

describe('Wasted/Busted fee from the wallet', () => {
    it('10% of cash, capped at $1,000, floored at $0', async () => {
        const cases = [
            [20000, 19000], // 10% = 2000, capped at 1000
            [1200, 1080], // 120 fee
            [50, 45], // 5 fee
            [5, 5] // floor(0.5)=0: always respawnable
        ];
        for (const [start, after] of cases) {
            const sim = await boot(1997);
            const { player } = sim.state;
            player.cash = start;
            sim.combat.triggerWastedOrBusted('WASTED!');
            sim.tick(200);
            expect(player.cash).toBe(after);
        }
    });

    it('a Bail Bond Card waives the fee and keeps the guns on BUSTED!', async () => {
        const sim = await boot(1997);
        const { player } = sim.state;
        player.cash = 20000;
        player.jailCards = 1;
        sim.combat.triggerWastedOrBusted('BUSTED!');
        sim.tick(200);
        expect(player.cash).toBe(20000);
        expect(player.jailCards).toBe(0);
        expect(player.weaponIdx).toBe(1); // weapons kept
    });
});
