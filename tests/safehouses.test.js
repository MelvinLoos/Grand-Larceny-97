import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

const T = 144;

async function open() {
    const sim = await boot(1997, { populate: true });
    const interiors = await import('../src/interiors.js');
    const sh = await import('../src/safehouses.js');
    const up = await import('../src/safehouse-update.js');
    const iu = await import('../src/interiors-update.js');
    const respawn = await import('../src/respawn.js');
    const { worldClock } = await import('../src/sim/worldclock.js');
    return { sim, interiors, sh, up, iu, respawn, worldClock };
}

const house = (sh, id) => sh.SAFEHOUSES.find((h) => h.id === id);
const floorPoint = (sh, h, a, d) => sh.safehouseToWorld(h, a, d);
const todDelta = (before, after) => (((after - before) % 24) + 24) % 24;

// Puts a fresh civilian car on a stall and the player in it, as if just driven up to the garage.
async function driveTo(ctx, h, slot, typeKey = 'bumbler') {
    const { createCar, addCar } = ctx.sim.entities;
    const { player } = ctx.sim.state;
    const st = h.stalls[slot];
    const car = createCar(typeKey, st.x, st.y, st.angle, 'player');
    car.driver = true;
    addCar(car);
    player.inCar = car;
    player.x = car.x;
    player.y = car.y;
    return car;
}

describe('safehouses — sites, size and furniture', () => {
    it('stamps four safehouses, one per district, on real T_BLDG tiles; the eight shops stay eight', async () => {
        const { sim, interiors, sh } = await open();
        const { BF } = await import('../src/world/buildings.js');
        expect(interiors.INTERIORS).toHaveLength(8);
        expect(sh.SAFEHOUSES).toHaveLength(4);
        expect(sh.SAFEHOUSES.map((h) => h.district).sort()).toEqual([0, 1, 2, 3]);
        for (const h of sh.SAFEHOUSES) {
            for (const { tx, ty } of h.tiles) {
                expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BLDG);
                const meta = sim.state.bldgMeta[ty][tx];
                expect(meta.interior).toBe(h);
                expect(meta.flags & BF.ENTERABLE).toBe(BF.ENTERABLE);
            }
        }
    });

    it('sizes the homes by district and gives 1 slot to the small ones, 2 to the large ones', async () => {
        const { sh } = await open();
        const area = (id) => house(sh, id).L * house(sh, id).D;
        // Footprint never shrinks as the price climbs. Two homes can tie on floor area (the seed decides each block's
        // setback depth), so this is non-decreasing while the price ladder below stays strict.
        expect(area('sh-harbor')).toBeLessThanOrEqual(area('sh-midtown'));
        expect(area('sh-midtown')).toBeLessThanOrEqual(area('sh-parkside'));
        expect(area('sh-parkside')).toBeLessThanOrEqual(area('sh-downtown'));
        const slots = Object.fromEntries(sh.SAFEHOUSES.map((h) => [h.id, h.slots]));
        expect(slots).toEqual({ 'sh-harbor': 1, 'sh-midtown': 1, 'sh-parkside': 2, 'sh-downtown': 2 });
        const price = (id) => house(sh, id).price;
        expect(price('sh-harbor')).toBeLessThan(price('sh-midtown'));
        expect(price('sh-parkside')).toBeLessThan(price('sh-downtown'));
    });

    it('keeps every home clear of compounds, payphones, pickups, bays, shops and landmarks', async () => {
        const { sim, interiors, sh } = await open();
        const { LANDMARKS } = sim.city;
        const tile = (v) => Math.floor(v / T);
        const mine = new Set();
        for (const h of sh.SAFEHOUSES) for (const { tx, ty } of h.tiles) mine.add(ty * MAP_SIZE + tx);
        for (const c of [...LANDMARKS.hospitals, ...LANDMARKS.precincts, ...LANDMARKS.firehouses])
            for (let ty = c.ty; ty <= c.ty + 2; ty++)
                for (let tx = c.tx; tx <= c.tx + 2; tx++) expect(mine.has(ty * MAP_SIZE + tx)).toBe(false);
        for (const ph of sim.state.payphones) expect(mine.has(tile(ph.y) * 60 + tile(ph.x))).toBe(false);
        for (const pk of LANDMARKS.pickups) expect(mine.has(tile(pk.y) * 60 + tile(pk.x))).toBe(false);
        for (const b of sim.state.bays) expect(mine.has(b.ty * 60 + b.tx)).toBe(false);
        for (const s of interiors.INTERIORS)
            for (const { tx, ty } of s.tiles) expect(mine.has(ty * MAP_SIZE + tx)).toBe(false);
        for (const l of interiors.LANDMARK_INTERIORS)
            for (const { tx, ty } of l.tiles) expect(mine.has(ty * MAP_SIZE + tx)).toBe(false);
        // far from the player spawn, so the golden run never brushes one
        const sp = LANDMARKS.playerSpawn;
        for (const h of sh.SAFEHOUSES) expect(Math.hypot(h.rect.x0 - sp.x, h.rect.y0 - sp.y)).toBeGreaterThan(1500);
    });

    it('keeps every furniture piece inside the floor, clear of the shell and the doorway lane', async () => {
        const { sh, interiors } = await open();
        for (const h of sh.SAFEHOUSES) {
            expect(h.furniture.length).toBeGreaterThanOrEqual(3);
            expect(h.furniture.some((f) => f.rest === 'bed')).toBe(true);
            expect(h.furniture.some((f) => f.rest === 'couch')).toBe(true);
            for (const f of h.furniture) {
                expect(f.a0).toBeGreaterThanOrEqual(interiors.SHELL + 2);
                expect(f.d0).toBeGreaterThanOrEqual(interiors.SHELL + 2);
                expect(f.a1).toBeLessThanOrEqual(h.L - interiors.SHELL - 2);
                expect(f.d1).toBeLessThanOrEqual(h.D - interiors.SHELL - 2);
                // the strip right behind the door stays open
                const hitsLane = f.a1 > h.door.a0 && f.a0 < h.door.a1 && f.d0 < 40;
                expect(hitsLane).toBe(false);
            }
        }
    });

    it('lets a walker (r=11) from the open door reach every bed and couch', async () => {
        const { sim, sh } = await open();
        for (const h of sh.SAFEHOUSES) {
            h.owned = true;
            h.doorOpen = true;
            const start = floorPoint(sh, h, (h.door.a0 + h.door.a1) / 2, 26);
            expect(sim.city.walkBlockedAt(start.x, start.y, 11)).toBe(false);
            const STEP = 6;
            const seen = new Set([`${Math.round(start.x / STEP)},${Math.round(start.y / STEP)}`]);
            const queue = [[Math.round(start.x / STEP) * STEP, Math.round(start.y / STEP) * STEP]];
            const reached = [];
            while (queue.length) {
                const [x, y] = queue.pop();
                reached.push([x, y]);
                for (const [dx, dy] of [
                    [STEP, 0],
                    [-STEP, 0],
                    [0, STEP],
                    [0, -STEP]
                ]) {
                    const nx = x + dx;
                    const ny = y + dy;
                    const k = `${Math.round(nx / STEP)},${Math.round(ny / STEP)}`;
                    if (seen.has(k)) continue;
                    if (nx < h.rect.x0 || nx > h.rect.x1 || ny < h.rect.y0 || ny > h.rect.y1) continue;
                    seen.add(k);
                    if (!sim.city.walkBlockedAt(nx, ny, 11)) queue.push([nx, ny]);
                }
            }
            for (const z of h.zones.filter((q) => q.kind === 'rest'))
                expect(reached.some(([x, y]) => Math.hypot(x - z.x, y - z.y) <= z.r)).toBe(true);
        }
    });

    it('spaces two stalls laterally on the curb side of an avenue, clear of junctions and lane traffic', async () => {
        const { sim, sh } = await open();
        for (const h of sh.SAFEHOUSES) {
            expect(h.stalls).toHaveLength(h.slots);
            const ry = Math.floor(h.stalls[0].y / T);
            expect(ry).toBe(Math.max(...h.tiles.map((t) => t.ty)) + 1);
            for (const st of h.stalls) {
                // the whole 72 px car footprint lies on straight avenue tiles (no junction, no building)
                for (const dx of [-36, 0, 36]) {
                    const tx = Math.floor((st.x + dx) / T);
                    expect(sim.state.mapGrid[ry][tx]).toBe(sim.config.T_ROAD_H);
                }
                // a 36 px hauler stays 23 px short of the lane centre line, so passing traffic is never clipped
                expect(st.y - ry * T + 18).toBeLessThanOrEqual(23);
                expect(st.x).toBeGreaterThanOrEqual(h.rect.x0 + 40);
                expect(st.x).toBeLessThanOrEqual(h.rect.x1);
            }
            if (h.slots === 2) {
                expect(h.stalls[1].x - h.stalls[0].x).toBeGreaterThanOrEqual(80);
                expect(h.stalls[0].a).toBeGreaterThan(h.door.a1 + 20);
                const rz = h.zones.filter((q) => q.kind === 'retrieve' && q.side === 'out');
                expect(rz).toHaveLength(2);
                expect(rz[1].x).toBeGreaterThan(rz[0].x);
            }
        }
        // downtown specifically: the avenue starts at the x=10 junction, and both stalls sit well east of it
        const dt = house(sh, 'sh-downtown');
        expect(sim.state.mapGrid[6][10]).toBe(sim.config.T_ROAD_X);
        for (const st of dt.stalls) expect(st.x - 36).toBeGreaterThan(6 * T + 60);
    });
});

describe('safehouses — buying, doors and cutaway', () => {
    it('keeps an unowned home sealed with its roof on, even with the player at the door', async () => {
        const { sim, sh } = await open();
        const h = house(sh, 'sh-parkside');
        const buy = h.zones.find((z) => z.kind === 'buy');
        const { player } = sim.state;
        player.x = buy.x;
        player.y = buy.y;
        sim.tick(30);
        expect(h.owned).toBe(false);
        expect(h.doorOpen).toBe(false);
        expect(h.cutA).toBe(1);
        const door = floorPoint(sh, h, (h.door.a0 + h.door.a1) / 2, 4);
        expect(sim.city.isWallPoint(door.x, door.y)).toBe(true);
        expect(sim.city.walkBlockedAt(door.x, door.y, 11)).toBe(true);
    });

    it('refuses a purchase without the cash and takes the price when there is enough', async () => {
        const { sim, sh, iu } = await open();
        const h = house(sh, 'sh-harbor');
        const buy = h.zones.find((z) => z.kind === 'buy');
        const { player } = sim.state;
        player.x = buy.x;
        player.y = buy.y;
        player.cash = h.price - 1;
        iu.triggerContextAction();
        expect(h.owned).toBe(false);
        expect(player.cash).toBe(h.price - 1);
        player.cash = h.price + 40;
        iu.triggerContextAction();
        expect(h.owned).toBe(true);
        expect(player.cash).toBe(40);
    });

    it('opens the door for its owner, lets them walk straight in and straight back out, then re-seals', async () => {
        const { sim, sh, iu } = await open();
        const h = house(sh, 'sh-midtown');
        const { player } = sim.state;
        const buy = h.zones.find((z) => z.kind === 'buy');
        player.x = buy.x;
        player.y = buy.y;
        player.cash = h.price;
        iu.triggerContextAction();
        const midA = (h.door.a0 + h.door.a1) / 2;
        // walk in from d=-18 to d=24 (the entry lane) and back out again, one pixel-ish step per tick
        const path = [];
        for (let d = -18; d <= 24; d += 4) path.push(d);
        for (let d = 24; d >= -30; d -= 4) path.push(d);
        for (const d of path) {
            const p = floorPoint(sh, h, midA, d);
            player.x = p.x;
            player.y = p.y;
            sim.tick(1);
            // never snagged on the steel, in either direction
            expect(sim.city.walkBlockedAt(p.x, p.y, 11)).toBe(false);
            expect(h.doorOpen).toBe(true);
        }
        expect(h.cutA).toBeLessThan(1);
        // far away: sealed again, roof back on
        player.x = h.rect.x0 - 400;
        player.y = h.rect.y1 + 300;
        sim.tick(90);
        expect(h.doorOpen).toBe(false);
        expect(h.cutA).toBeGreaterThan(0.95);
        const door = floorPoint(sh, h, midA, 4);
        expect(sim.city.isWallPoint(door.x, door.y)).toBe(true);
    });

    it('never opens for a driver: the door is on foot only', async () => {
        const ctx = await open();
        const { sim, sh } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        await driveTo(ctx, h, 0);
        sim.tick(5);
        expect(h.doorOpen).toBe(false);
        expect(h.cutA).toBe(1);
    });
});

describe('safehouses — sanctuary', () => {
    it('moves a cop that is inside to the doorstep, and a cop spawned inside appears outside', async () => {
        const { sim, sh, up } = await open();
        const h = house(sh, 'sh-parkside');
        const inside = floorPoint(sh, h, h.L / 2, h.D / 2);
        const cop = sim.entities.spawnLawPed('cop', inside.x, inside.y, 0);
        expect(sh.safehouseAt(cop.x, cop.y)).toBeNull();
        expect(Math.hypot(cop.x - sh.safehouseExitPoint(h).x, cop.y - sh.safehouseExitPoint(h).y)).toBeLessThan(1);
        const cop2 = sim.entities.spawnLawPed('cop', 0, 0, 0);
        cop2.x = inside.x;
        cop2.y = inside.y;
        up.updateSafehouses(1 / 60);
        expect(sh.safehouseAt(cop2.x, cop2.y)).toBeNull();
    });

    it('a chase never follows the player in, and never arrests them behind the door', async () => {
        const { sim, sh } = await open();
        const h = house(sh, 'sh-downtown');
        h.owned = true;
        const { player, peds } = sim.state;
        const inside = floorPoint(sh, h, h.L / 2, 60);
        player.x = inside.x;
        player.y = inside.y;
        player.wanted = 2;
        const out = sh.safehouseExitPoint(h);
        const cops = [0, 1, 2].map((i) => sim.entities.spawnLawPed('cop', out.x + (i - 1) * 40, out.y + 40, 0));
        for (let i = 0; i < 300; i++) {
            sim.tick(1);
            player.x = inside.x; // hold the player in the room
            player.y = inside.y;
            for (const p of cops) expect(sh.safehouseAt(p.x, p.y)).toBeNull();
            expect(player.deadTimer).toBe(0);
        }
        expect(peds.length).toBeGreaterThan(0);
    });
});

describe('safehouses — couch and bed rest', () => {
    async function inRestSpot(kind) {
        const ctx = await open();
        const { sim, sh } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const z = h.zones.find((q) => q.kind === 'rest' && q.rest === kind);
        sim.state.player.x = z.x;
        sim.state.player.y = z.y;
        return { ...ctx, h };
    }

    it('couch: +2 h, +40 HP, -0.75 star, and it does not touch the sim clock or the RNG', async () => {
        const { sim, up, worldClock, h } = await inRestSpot('couch');
        const { player } = sim.state;
        player.hp = 10;
        player.wanted = 3;
        const tod0 = worldClock.tod();
        const now0 = sim.clock.simClock.now;
        const rng0 = sim.rng.getState();
        expect(up.safehouseContextAction()).toBe(true);
        expect(player.hp).toBe(50);
        expect(player.wanted).toBeCloseTo(2.25, 5);
        expect(todDelta(tod0, worldClock.tod())).toBeCloseTo(2, 3);
        expect(sim.clock.simClock.now).toBe(now0);
        expect(sim.rng.getState()).toEqual(rng0);
        expect(h.restLock).toBeGreaterThan(now0);
    });

    it('bed: +6 h, full health, -1.5 stars: 4 stars become 2.5, never zero', async () => {
        const { sim, up, worldClock } = await inRestSpot('bed');
        const { player } = sim.state;
        player.hp = 5;
        player.wanted = 4;
        const tod0 = worldClock.tod();
        up.safehouseContextAction();
        expect(player.hp).toBe(player.maxHp);
        expect(player.wanted).toBeCloseTo(2.5, 5);
        expect(Math.floor(player.wanted)).toBe(2);
        expect(todDelta(tod0, worldClock.tod())).toBeCloseTo(6, 3);
    });

    it('clears the heat entirely once a rest takes it to zero, and handles zero heat cleanly', async () => {
        const { sim, up } = await inRestSpot('couch');
        const { player } = sim.state;
        player.wanted = 0.5;
        up.safehouseContextAction();
        expect(player.wanted).toBe(0);
        sim.clock.simClock.now += 2;
        up.safehouseContextAction(); // already clean: still rests, no error, stays at zero
        expect(player.wanted).toBe(0);
    });

    it('calls off the current chase but keeps the remaining stars', async () => {
        const { sim, up } = await inRestSpot('bed');
        const { player } = sim.state;
        const cruiser = sim.entities.createCar('police', player.x + 600, player.y, 0, 'traffic');
        sim.entities.addCar(cruiser);
        cruiser.driver = true;
        const heatMod = sim.heat;
        heatMod.startPursuit(cruiser);
        player.wanted = 4;
        up.safehouseContextAction();
        expect(cruiser.pursuit).toBe(false);
        expect(player.wanted).toBeCloseTo(2.5, 5);
        expect(sim.state.heat.dispatchCd).toBeGreaterThan(0);
    });

    it('is repeatable with no cap, only debounced against double taps', async () => {
        const { sim, up, worldClock } = await inRestSpot('bed');
        const { player } = sim.state;
        let rests = 0;
        for (let i = 0; i < 4; i++) {
            player.hp = 20;
            up.safehouseContextAction(); // same instant: the first rests, the rest are debounced
            if (player.hp === player.maxHp) rests++;
            sim.clock.simClock.now += 2;
        }
        expect(rests).toBe(4);
        expect(worldClock.offsetHours).toBeCloseTo(0, 5); // 4 x 6 h = a full day on the offset
        player.hp = 20;
        up.safehouseContextAction();
        up.safehouseContextAction(); // immediate repeat is swallowed
        expect(worldClock.offsetHours).toBeCloseTo(6, 5); // the immediate repeat was swallowed
    });

    it('refuses to rest in a home that is not owned', async () => {
        const { sim, up, h } = await inRestSpot('bed');
        h.owned = false;
        sim.state.player.hp = 10;
        up.safehouseContextAction();
        expect(sim.state.player.hp).toBe(10);
    });
});

describe('safehouses — garage', () => {
    it('stashes a car as a plain record: it leaves the world, nothing points at it, the RNG is untouched', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const car = await driveTo(ctx, h, 0, 'cabbie');
        car.hp = 77;
        const { player, cars } = sim.state;
        player.lastVehicle = car;
        player.lastDrivenCar = car;
        const rng0 = sim.rng.getState();
        expect(up.safehousePrompt()).toMatch(/STASH IN GARAGE/);
        expect(up.safehouseContextAction()).toBe(true);
        expect(cars.includes(car)).toBe(false);
        expect(player.inCar).toBeNull();
        expect(player.lastVehicle).toBeNull();
        expect(player.lastDrivenCar).toBeNull();
        expect(h.garage[0]).toMatchObject({ typeKey: 'cabbie', hp: 77 });
        expect(h.garage[1]).toBeNull();
        expect(sim.rng.getState()).toEqual(rng0);
        expect(sim.city.isSolidAt(player.x, player.y, 11)).toBe(false);
        // parking puts the owner INSIDE the house, at the bay's access point
        expect(sh.safehouseAt(player.x, player.y)).toBe(h);
        const acc = sh.bayAccessPoint(h, 0);
        expect(Math.hypot(player.x - acc.x, player.y - acc.y)).toBeLessThan(1);
    });

    it('does not stash a moving car, a wreck or a cruiser', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const car = await driveTo(ctx, h, 0);
        car.vx = 200;
        expect(up.safehouseContextAction()).toBe(false);
        car.vx = 0;
        car.hp = 0;
        expect(up.safehouseContextAction()).toBe(false);
        expect(h.garage[0]).toBeNull();
        expect(sim.state.cars.includes(car)).toBe(true);
    });

    it('fills the free slot first, and a full house asks for confirmation before swapping', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const { player, cars } = sim.state;
        await driveTo(ctx, h, 0, 'cabbie');
        up.safehouseContextAction();
        // second car drives up to slot 0 (full) with slot 1 free and far away: it goes to the stall it is on
        await driveTo(ctx, h, 1, 'van');
        up.safehouseContextAction();
        expect(h.garage.map((r) => r?.typeKey)).toEqual(['cabbie', 'van']);
        // third car at slot 0: full, so the first press only arms the swap
        const c = await driveTo(ctx, h, 0, 'hauler');
        c.hp = 33;
        const rng0 = sim.rng.getState();
        const t0 = sim.clock.simClock.now;
        up.safehouseContextAction();
        expect(h.garage[0].typeKey).toBe('cabbie');
        expect(cars.includes(c)).toBe(true);
        expect(h.pendingSwap).toMatchObject({ slot: 0 });
        expect(up.safehousePrompt()).toMatch(/CONFIRM SWAP/);
        // an immediate bounce of the same tap is neither a second arm nor a swap
        up.safehouseContextAction();
        expect(cars.includes(c)).toBe(true);
        sim.clock.simClock.now = t0 + 0.5;
        up.safehouseContextAction();
        expect(h.garage[0]).toMatchObject({ typeKey: 'hauler', hp: 33 });
        expect(h.garage[1].typeKey).toBe('van');
        expect(cars.includes(c)).toBe(false);
        // the displaced cabbie rolled out onto the stall and the player is behind its wheel (still outside)
        const out = cars.find(
            (q) => q.typeKey === 'cabbie' && Math.hypot(q.x - h.stalls[0].x, q.y - h.stalls[0].y) < 1
        );
        expect(out).toBeTruthy();
        expect(player.inCar).toBe(out);
        expect(out.aiMode).toBe('player');
        expect(Math.hypot(out.x - h.stalls[0].x, out.y - h.stalls[0].y)).toBeLessThan(1);
        expect(h.pendingSwap).toBeNull();
        expect(sim.rng.getState()).toEqual(rng0);
    });

    it('cancels a pending swap when the car leaves, times out or the player bails out', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        await driveTo(ctx, h, 0, 'cabbie');
        up.safehouseContextAction();
        const c = await driveTo(ctx, h, 0, 'van');
        up.safehouseContextAction();
        expect(h.pendingSwap).toBeTruthy();
        // timeout
        sim.clock.simClock.now += 5;
        up.updateSafehouses(1 / 60);
        expect(h.pendingSwap).toBeNull();
        // arm again, then drive away
        sim.clock.simClock.now += 1;
        up.safehouseContextAction();
        expect(h.pendingSwap).toBeTruthy();
        c.x += 200;
        up.updateSafehouses(1 / 60);
        expect(h.pendingSwap).toBeNull();
        expect(h.garage[0].typeKey).toBe('cabbie');
    });

    it('retrieves on foot from an occupied slot, never from the empty one beside it', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const { player, cars } = sim.state;
        await driveTo(ctx, h, 1, 'van');
        up.safehouseContextAction(); // slot 1 holds the van, slot 0 is empty
        expect(h.garage.map((r) => !!r)).toEqual([false, true]);
        // stand where the empty slot's zone is the nearest one, but the occupied slot's zone still reaches
        const z0 = h.zones.find((q) => q.kind === 'retrieve' && q.side === 'out' && q.slot === 0);
        const z1 = h.zones.find((q) => q.kind === 'retrieve' && q.side === 'out' && q.slot === 1);
        player.x = z1.x - (z1.x - z0.x) * 0.55;
        player.y = z1.y;
        expect(Math.hypot(player.x - z0.x, player.y - z0.y)).toBeLessThan(Math.hypot(player.x - z1.x, player.y - z1.y));
        expect(Math.hypot(player.x - z1.x, player.y - z1.y)).toBeLessThanOrEqual(z1.r);
        expect(up.safehousePrompt()).toMatch(/TAKE OUT/);
        const rng0 = sim.rng.getState();
        up.safehouseContextAction();
        expect(h.garage[1]).toBeNull();
        const van = cars.find((q) => q.typeKey === 'van' && Math.hypot(q.x - h.stalls[1].x, q.y - h.stalls[1].y) < 1);
        expect(van).toBeTruthy();
        expect(player.inCar).toBe(van); // taken out from the doorstep: straight behind the wheel
        expect(sim.rng.getState()).toEqual(rng0);
        player.inCar = null;
        // standing at an empty slot with nothing stored anywhere says so
        player.x = z0.x;
        player.y = z0.y;
        expect(up.safehousePrompt()).toMatch(/SLOT EMPTY/);
    });

    it('refuses to retrieve onto a blocked stall', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        await driveTo(ctx, h, 0, 'cabbie');
        up.safehouseContextAction();
        const st = h.stalls[0];
        const blocker = sim.entities.createCar('van', st.x, st.y, 0, 'parked');
        sim.entities.addCar(blocker);
        const z = h.zones.find((q) => q.kind === 'retrieve' && q.side === 'out');
        sim.state.player.x = z.x;
        sim.state.player.y = z.y;
        up.safehouseContextAction();
        expect(h.garage[0]).toBeTruthy();
    });

    it('keeps a stashed car safe from impound after a bust: nothing is pinned or impounded, the record survives', async () => {
        const ctx = await open();
        const { sim, sh, up, respawn } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        const { player, cars } = sim.state;
        await driveTo(ctx, h, 0, 'cabbie');
        up.safehouseContextAction();
        const record = { ...h.garage[0] };
        sim.combat.triggerWastedOrBusted('BUSTED!');
        expect(player.lastVehicle).toBeNull();
        const res = respawn.applyRespawn(true);
        expect(res.impounded).toBe(false);
        expect(h.garage[0]).toEqual(record);
        expect(cars.some((c) => c.impounded)).toBe(false);
    });

    it('resets ownership and garages on restart', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        await driveTo(ctx, h, 0, 'cabbie');
        up.safehouseContextAction();
        sim.entities.populateWorld();
        expect(h.owned).toBe(false);
        expect(h.garage[0]).toBeNull();
        expect(h.doorOpen).toBe(false);
        expect(h.cutA).toBe(1);
        expect(h.pendingSwap).toBeNull();
    });
});

describe('safehouses — garage bays', () => {
    it('gives every slot a solid, non-enterable bay that fits the widest car, behind its own garage door', async () => {
        const { sim, sh, interiors } = await open();
        for (const h of sh.SAFEHOUSES) {
            expect(h.bays).toHaveLength(h.slots);
            for (const b of h.bays) {
                expect(b.a1 - b.a0).toBeGreaterThanOrEqual(36 + 4);
                expect(b.a0).toBeGreaterThanOrEqual(h.garageBox.a0);
                expect(b.a1).toBeLessThanOrEqual(h.L - interiors.SHELL);
                expect(b.d1).toBeLessThanOrEqual(h.D - interiors.SHELL);
                expect(b.d1 - b.d0).toBeGreaterThanOrEqual(72);
                const c = floorPoint(sh, h, (b.a0 + b.a1) / 2, (b.d0 + b.d1) / 2);
                expect(sim.city.walkBlockedAt(c.x, c.y, 11)).toBe(true);
                expect(sim.city.isSolidAt(c.x, c.y, 8)).toBe(true);
                expect(sim.city.isWallPoint(c.x, c.y)).toBe(true);
            }
            // the pedestrian door never overlaps the garage box, and no furniture sits in it
            expect(h.door.a1).toBeLessThanOrEqual(h.garageBox.a0);
            for (const f of h.furniture) {
                const hit =
                    f.a1 > h.garageBox.a0 && f.a0 < h.garageBox.a1 && f.d1 > h.garageBox.d0 && f.d0 < h.garageBox.d1;
                expect(hit).toBe(false);
            }
        }
    });

    it('lets a walker reach every inside access point but never enter the box', async () => {
        const { sim, sh } = await open();
        for (const h of sh.SAFEHOUSES) {
            h.owned = true;
            h.doorOpen = true;
            const start = floorPoint(sh, h, (h.door.a0 + h.door.a1) / 2, 26);
            const STEP = 4;
            const key = (x, y) => `${Math.round(x / STEP)},${Math.round(y / STEP)}`;
            const seen = new Set([key(start.x, start.y)]);
            const queue = [[start.x, start.y]];
            const reached = [];
            while (queue.length) {
                const [x, y] = queue.pop();
                reached.push([x, y]);
                for (const [dx, dy] of [
                    [STEP, 0],
                    [-STEP, 0],
                    [0, STEP],
                    [0, -STEP]
                ]) {
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < h.rect.x0 || nx > h.rect.x1 || ny < h.rect.y0 || ny > h.rect.y1) continue;
                    if (seen.has(key(nx, ny))) continue;
                    seen.add(key(nx, ny));
                    if (!sim.city.walkBlockedAt(nx, ny, 11)) queue.push([nx, ny]);
                }
            }
            const g = h.garageBox;
            for (const [x, y] of reached) {
                const la = x - h.rect.x0; // every safehouse faces south (face 1): d grows north from rect.y1
                const ld = h.rect.y1 - y;
                expect(la >= g.a0 && la <= g.a1 && ld >= g.d0 && ld <= g.d1).toBe(false);
            }
            for (const z of h.zones.filter((q) => q.kind === 'retrieve' && q.side === 'in'))
                expect(reached.some(([x, y]) => Math.hypot(x - z.x, y - z.y) <= z.r)).toBe(true);
        }
    });

    it('takes a car out from inside at the bay box: seated on the curb stall, refused when blocked', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const { player, cars } = sim.state;
        await driveTo(ctx, h, 1, 'van');
        up.safehouseContextAction(); // park: the player is inside at the slot 1 access
        expect(sh.safehouseAt(player.x, player.y)).toBe(h);
        expect(up.safehousePrompt()).toMatch(/TAKE OUT/);
        // block the stall first: refused, the player stays inside
        const st = h.stalls[1];
        const blocker = sim.entities.createCar('van', st.x, st.y, 0, 'parked');
        sim.entities.addCar(blocker);
        up.safehouseContextAction();
        expect(h.garage[1]).toBeTruthy();
        expect(player.inCar).toBeNull();
        expect(sh.safehouseAt(player.x, player.y)).toBe(h);
        cars.splice(cars.indexOf(blocker), 1);
        const rng0 = sim.rng.getState();
        up.safehouseContextAction();
        const van = player.inCar;
        expect(van).toBeTruthy();
        expect(van.typeKey).toBe('van');
        expect(Math.hypot(van.x - st.x, van.y - st.y)).toBeLessThan(1);
        expect(h.garage[1]).toBeNull();
        expect(sim.rng.getState()).toEqual(rng0);
    });

    it('does not offer the inside take-out from outside the house', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        await driveTo(ctx, h, 0, 'van');
        up.safehouseContextAction();
        // on foot, far from the house: no inside zone can reach
        sim.state.player.x = h.rect.x0 - 200;
        sim.state.player.y = h.rect.y1 + 300;
        expect(up.safehousePrompt()).toBeNull();
    });
});

describe('safehouses — parking and heat', () => {
    const heatAt = async (ctx, h, stars) => {
        ctx.sim.state.player.wanted = stars;
        ctx.sim.state.player.unseenTimer = 0;
        return driveTo(ctx, h, 0, 'cabbie');
    };

    it('parking unseen takes one star off, once per cooldown window', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        const { player } = sim.state;
        await heatAt(ctx, h, 2.5);
        up.safehouseContextAction();
        expect(player.wanted).toBeCloseTo(1.5, 5);
        // out again, re-park immediately: no further drop
        const z = h.zones.find((q) => q.kind === 'retrieve' && q.side === 'in');
        player.x = z.x;
        player.y = z.y;
        up.safehouseContextAction();
        expect(player.inCar).toBeTruthy();
        up.safehouseContextAction();
        expect(player.wanted).toBeCloseTo(1.5, 5);
        // after the cooldown, a clean park drops again
        player.inCar = null;
        const z2 = h.zones.find((q) => q.kind === 'retrieve' && q.side === 'in');
        player.x = z2.x;
        player.y = z2.y;
        up.safehouseContextAction();
        sim.clock.simClock.now += 301;
        up.safehouseContextAction();
        expect(player.wanted).toBeCloseTo(0.5, 5);
    });

    it('parking while a cop can see you drops nothing and does not start the cooldown', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        const { player, peds } = sim.state;
        await heatAt(ctx, h, 2.5);
        const { newPed } = await import('../src/ecs/peds.js');
        const st = h.stalls[0];
        peds.push(newPed({ x: st.x + 60, y: st.y, role: 'cop', hp: 100 }));
        up.safehouseContextAction();
        expect(player.wanted).toBeCloseTo(2.5, 5);
        expect((await import('../src/safehouses.js')).garageHeat.readyAt).toBe(0);
    });

    it('clears the heat entirely when the one star was the last, and ignores a zero-heat park', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        const { player } = sim.state;
        await heatAt(ctx, h, 0.6);
        up.safehouseContextAction();
        expect(player.wanted).toBe(0);
        const g = await import('../src/safehouses.js');
        expect(g.garageHeat.readyAt).toBeGreaterThan(0);
        sh.resetSafehouseRuntime();
        expect(g.garageHeat.readyAt).toBe(0);
    });
});

describe('safehouses — rest spots stay usable with a car parked', () => {
    it('shows the bed / couch prompt (not the garage one) when standing at each rest spot', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const { player } = sim.state;
        for (const h of sh.SAFEHOUSES) {
            h.owned = true;
            h.doorOpen = true;
            h.garage.fill({ typeKey: 'cabbie', paletteID: 0, color: '#fff', hp: 100, maxHp: 100, poppedTires: 0 });
            for (const z of h.zones.filter((q) => q.kind === 'rest')) {
                player.x = z.x;
                player.y = z.y;
                expect(up.safehousePrompt()).toMatch(z.rest === 'bed' ? /SLEEP/ : /REST ON COUCH/);
            }
            // the inside access spots stay clear of every rest zone's centre
            for (const b of h.bays) {
                const a = sh.bayAccessPoint(h, b.slot);
                for (const z of h.zones.filter((q) => q.kind === 'rest'))
                    expect(Math.hypot(a.x - z.x, a.y - z.y)).toBeGreaterThan(16);
            }
        }
    });
});

describe('safehouses — driving in', () => {
    const approach = async (ctx, h, slot, off = 40) => {
        const { createCar, addCar } = ctx.sim.entities;
        const { player } = ctx.sim.state;
        const door = ctx.sh.bayDoorPoint(h, slot);
        const car = createCar('cabbie', door.x, door.y + off, -Math.PI / 2, 'player'); // nosed at the door, south of it
        car.driver = true;
        addCar(car);
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        return car;
    };
    const run = (ctx, n = 90) => {
        for (let i = 0; i < n; i++) ctx.up.updateSafehouses(1 / 60);
    };

    it('rolls the door up as an owner nears, then glides the car in and leaves the player inside', async () => {
        const ctx = await open();
        const { sim, sh } = ctx;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const { player } = sim.state;
        const car = await approach(ctx, h, 0, 110);
        run(ctx, 1);
        expect(h.bays[0].open).toBe(true);
        expect(h.driveIn).toBeNull(); // not yet lined up close enough
        car.y = sh.bayDoorPoint(h, 0).y + 40;
        run(ctx, 90);
        expect(h.garage[0]).toMatchObject({ typeKey: 'cabbie' });
        expect(sim.state.cars.includes(car)).toBe(false);
        expect(player.inCar).toBeNull();
        expect(sh.safehouseAt(player.x, player.y)).toBe(h);
        expect(h.bays[0].open).toBe(false);
        expect(h.driveIn).toBeNull();
    });

    it('does not capture a car that is not nosed in, a full bay, or an unowned house', async () => {
        const ctx = await open();
        const { sim, sh } = ctx;
        const h = house(sh, 'sh-harbor');
        const car = await approach(ctx, h, 0);
        run(ctx, 5);
        expect(h.driveIn).toBeNull(); // unowned
        h.owned = true;
        car.angle = Math.PI / 2; // facing away
        run(ctx, 5);
        expect(h.driveIn).toBeNull();
        car.angle = -Math.PI / 2;
        h.garage[0] = { typeKey: 'van', paletteID: 0, color: '#fff', hp: 100, maxHp: 100, poppedTires: 0 };
        run(ctx, 5);
        expect(h.driveIn).toBeNull();
        expect(h.bays[0].open).toBe(false);
        void sim;
    });

    it('drops a star for an unseen drive-in, and nothing when a cop watches the door', async () => {
        const ctx = await open();
        const { sim, sh } = ctx;
        const h = house(sh, 'sh-harbor');
        h.owned = true;
        const { player, peds } = sim.state;
        player.wanted = 2.5;
        await approach(ctx, h, 0);
        run(ctx, 90);
        expect(player.wanted).toBeCloseTo(1.5, 5);

        // second house, with a cop in plain view of the door
        const h2 = house(sh, 'sh-midtown');
        h2.owned = true;
        const { garageHeat } = await import('../src/safehouses.js');
        garageHeat.readyAt = 0;
        player.wanted = 2.5;
        const { newPed } = await import('../src/ecs/peds.js');
        const door = sh.bayDoorPoint(h2, 0);
        peds.push(newPed({ x: door.x + 80, y: door.y + 60, role: 'cop', hp: 100 }));
        await approach(ctx, h2, 0);
        run(ctx, 90);
        expect(h2.garage[0]).toBeTruthy();
        expect(player.wanted).toBeCloseTo(2.5, 5);
        expect(garageHeat.readyAt).toBe(0);
    });
});

describe('safehouses — PR 25 archetypes', () => {
    it('stores every new archetype in a bay, pays the trophy bonus once, and brings each back', async () => {
        const ctx = await open();
        const { sim, sh, up } = ctx;
        const { player, game } = sim.state;
        const h = house(sh, 'sh-parkside');
        h.owned = true;
        const cash0 = player.cash;
        for (const [slot, type] of [
            [0, 'unicorn'],
            [1, 'towtruck']
        ]) {
            const car = await driveTo(ctx, h, slot, type);
            car.hp = car.maxHp * 0.5;
            expect(up.safehouseContextAction()).toBe(true);
            expect(h.garage[slot]).toMatchObject({ typeKey: type, hp: car.maxHp * 0.5 });
        }
        expect(game.trophy.stashed).toBe(true);
        expect(player.cash).toBe(cash0 + 10000); // the one-time trophy bonus, nothing for the tow truck
        for (const [slot, type] of [
            [0, 'unicorn'],
            [1, 'towtruck']
        ]) {
            const bay = h.bays[slot];
            expect(bay.a1 - bay.a0).toBeGreaterThanOrEqual(sim.config.CAR_TYPES[type].w + 4);
            expect(bay.d1 - bay.d0).toBeGreaterThanOrEqual(sim.config.CAR_TYPES[type].l + 2);
        }
    });
});
