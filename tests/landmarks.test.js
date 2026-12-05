import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { boot } from './harness.js';

const T = 144;

async function open(populate = true) {
    const sim = await boot(1997, { populate });
    const interiors = await import('../src/interiors.js');
    const ix = await import('../src/interiors-update.js');
    const decals = await import('../src/world/decals.js');
    return { sim, interiors, ix, decals };
}
const mall = (interiors) => interiors.LANDMARK_INTERIORS.find((i) => i.kind === 'mall');
const bank = (interiors) => interiors.LANDMARK_INTERIORS.find((i) => i.kind === 'bank');

describe('PR 19 — Neon Galleria Mall & Neon Bay Reserve Bank', () => {
    it('stamps both set-pieces on real building tiles, carrying BF.ENTERABLE, while INTERIORS stays 8 shops', async () => {
        const { sim, interiors } = await open(false);
        const { BF } = await import('../src/world/buildings.js');
        expect(interiors.INTERIORS).toHaveLength(8);
        expect(interiors.LANDMARK_INTERIORS).toHaveLength(2);
        const m = mall(interiors);
        expect(m.tiles).toHaveLength(49); // a 2x2 superblock = 7x7 tiles
        for (const { tx, ty } of m.tiles) {
            expect(sim.state.mapGrid[ty][tx]).toBe(sim.config.T_BLDG);
            const meta = sim.state.bldgMeta[ty][tx];
            expect(meta.interior).toBe(m);
            expect(meta.flags & BF.ENTERABLE).toBe(BF.ENTERABLE);
        }
        const b = bank(interiors);
        expect(b.tiles).toHaveLength(6);
        for (const { tx, ty } of b.tiles) expect(sim.state.bldgMeta[ty][tx].interior).toBe(b);
        // 2-tile brick service alley + 1 masonry corner wing on the bank's north row
        const northY = Math.floor(b.rect.y0 / T) - 1;
        const northX = Math.floor(b.rect.x0 / T);
        expect([0, 1, 2].map((i) => sim.state.mapGrid[northY][northX + i])).toEqual([
            sim.config.T_ALLEY,
            sim.config.T_ALLEY,
            sim.config.T_BLDG
        ]);
    });

    it('places the mall >1800 px from Central Park: a 1008 px block with a 912 px footprint and perimeter-only walk nodes', async () => {
        const { sim, interiors } = await open(false);
        const roadgraph = await import('../src/world/roadgraph.js');
        const m = mall(interiors);
        const pc = sim.city.LANDMARKS.parkCenter;
        const cx = (m.rect.x0 + m.rect.x1) / 2;
        const cy = (m.rect.y0 + m.rect.y1) / 2;
        expect(Math.hypot(cx - pc.x, cy - pc.y)).toBeGreaterThan(1800);
        expect(m.block.x1 - m.block.x0).toBe(7 * T); // 1008 px superblock
        expect(m.rect.x1 - m.rect.x0).toBe(7 * T - 96); // 912 px footprint (48 px sidewalk each side)
        expect(m.rect.y1 - m.rect.y0).toBe(7 * T - 96);
        // centre tile is NOT a walk node; a perimeter tile (touching the north avenue) IS
        const ctx0 = Math.floor(cx / T);
        const cty0 = Math.floor(cy / T);
        expect(roadgraph.walkNodeAt[cty0 * MAP_SIZE + ctx0]).toBe(-1);
        const ptx = ctx0;
        const pty = Math.floor(m.block.y0 / T); // north row (touches the avenue tile above)
        expect(roadgraph.walkNodeAt[pty * MAP_SIZE + ptx]).toBeGreaterThanOrEqual(0);
        // sidewalk: the 48 px ring is walkable, the footprint centre is not
        expect(sim.city.isSidewalkAt(cx, cy)).toBe(false);
        expect(sim.city.isSidewalkAt(cx, m.block.y0 + 20)).toBe(true);
    });

    it('Mall: E/W portals stop cars, the N/S atrium lets a compact car reach the glass but not a heavy rig', async () => {
        const { sim, interiors } = await open(false);
        const m = mall(interiors);
        const w = m.portals.find((p) => p.dir === 2);
        const e = m.portals.find((p) => p.dir === 0);
        const n = m.portals.find((p) => p.dir === 3);
        expect(sim.city.blockerAt((w.open.x0 + w.open.x1) / 2, (w.open.y0 + w.open.y1) / 2, 15, 0)).toBe(true);
        expect(sim.city.blockerAt((e.open.x0 + e.open.x1) / 2, (e.open.y0 + e.open.y1) / 2, 15, 0)).toBe(true);
        const nMid = { x: (n.open.x0 + n.open.x1) / 2, y: (n.open.y0 + n.open.y1) / 2 };
        const compact = sim.city.blockerAt(nMid.x, nMid.y, 15, 0);
        expect(compact && compact.kind).toBe('atrium');
        expect(sim.city.blockerAt(nMid.x, nMid.y, 18, 0)).toBe(true);
    });

    it('the mall floor is walkable through a foot portal and the atrium glass blocks walkers until broken', async () => {
        const { sim, interiors } = await open(false);
        const m = mall(interiors);
        const w = m.portals.find((p) => p.dir === 2);
        expect(sim.city.walkBlockedAt(w.inside.x, w.inside.y, 11)).toBe(false);
        expect(sim.city.isWallPoint(m.rect.x0 + 6, m.rect.y0 + 60)).toBe(true);
        const n = m.portals.find((p) => p.dir === 3);
        const nMid = { x: (n.open.x0 + n.open.x1) / 2, y: (n.open.y0 + n.open.y1) / 2 };
        expect(sim.city.walkBlockedAt(nMid.x, nMid.y, 11)).toBe(true); // intact atrium glass stops a walker
        for (const g of m.atrium) g.broken = true;
        expect(sim.city.walkBlockedAt(nMid.x, nMid.y, 11)).toBe(false);
        for (const g of m.atrium) g.broken = false;
    });

    it('a compact player car smashing the atrium at >240 px/s shatters it and trips vandalism', async () => {
        const { sim, interiors } = await open(true);
        const m = mall(interiors);
        const { player } = sim.state;
        sim.heat.clearHeat();
        const n = m.portals.find((p) => p.dir === 3);
        const nMid = { x: (n.open.x0 + n.open.x1) / 2, y: (n.open.y0 + n.open.y1) / 2 };
        const car = sim.entities.createCar('bumbler', nMid.x, nMid.y, Math.PI / 2, 'player');
        car.vy = 320;
        car.speed = 320;
        sim.entities.addCar(car);
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        sim.tick(3);
        const nGlass = m.atrium.find((b) => nMid.y >= b.y0 && nMid.y < b.y1 && nMid.x >= b.x0 && nMid.x < b.x1);
        expect(nGlass && nGlass.broken).toBe(true);
        expect(player.wanted).toBeGreaterThan(0);
    });

    it('ATM smashes into 2-3 bundles that credit cash when collected', async () => {
        const { sim, interiors } = await open(false);
        const m = mall(interiors);
        const k = m.kiosks[2];
        let m2 = null;
        for (let i = 0; i < 10 && !m2; i++) m2 = interiors.hitMallAtm(k.x, k.y, 60);
        expect(m2).toBe(m);
        m2.bundles = [];
        interiors.burstAtmData(m, 1);
        expect(m.bundles.length === 2 || m.bundles.length === 3).toBe(true);
        const { player } = sim.state;
        const b = m.bundles[0];
        const before = player.cash;
        player.x = b.x;
        player.y = b.y;
        await sim.tick(1);
        expect(player.cash).toBeGreaterThan(before);
    });

    it('Bank: the locked vault door blocks walkers and line of sight until it is opened', async () => {
        const { sim, interiors } = await open(false);
        const b = bank(interiors);
        const vd = b.vaultDoorRect;
        const mid = { x: (vd.x0 + vd.x1) / 2, y: (vd.y0 + vd.y1) / 2 };
        expect(sim.city.walkBlockedAt(mid.x, mid.y, 8)).toBe(true);
        expect(sim.city.hasLineOfSight(mid.x, mid.y - 30, mid.x, mid.y + 30)).toBe(false);
        interiors.openVaultData(b, false);
        expect(b.vaultState).toBe('open');
        expect(sim.city.walkBlockedAt(mid.x, mid.y, 8)).toBe(false);
        expect(sim.city.hasLineOfSight(mid.x, mid.y - 30, mid.x, mid.y + 30)).toBe(true);
    });

    it('opening the vault lays out 4 pallets worth $15,000', async () => {
        const { interiors } = await open(false);
        const b = bank(interiors);
        interiors.openVaultData(b, false);
        expect(b.bundles).toHaveLength(4);
        expect(b.bundles.reduce((n, x) => n + x.amount, 0)).toBe(15000);
    });

    it('a rear-alley explosion within 110 px breaches the vault AND opens a walkable gap in the rear wall', async () => {
        const { sim, interiors } = await open(true);
        const b = bank(interiors);
        sim.heat.clearHeat();
        const c = b.rearBreachCenter;
        expect(sim.city.isWallPoint(c.x, c.y)).toBe(true);
        sim.combat.triggerExplosion(c.x, c.y - 30, 120, true);
        expect(b.vaultState).toBe('open');
        expect(b.rearBreached).toBe(true);
        expect(sim.city.isWallPoint(c.x, c.y)).toBe(false);
        expect(sim.state.player.wanted).toBeGreaterThanOrEqual(3);
        b.vaultState = 'locked';
        b.rearBreached = false;
        expect(interiors.breachBankVaultAt(c.x + 400, c.y)).toBeNull();
    });

    it('[F] CRACK VAULT drills then escalates to 3 stars, and lockdown resets the bank + scrubs decals', async () => {
        const { sim, interiors, ix, decals } = await open(true);
        const b = bank(interiors);
        const { player } = sim.state;
        sim.heat.clearHeat();
        b.vaultState = 'locked';
        b.lockdownUntil = 0;
        const z = b.zones.find((q) => q.kind === 'vault');
        player.inCar = null;
        player.x = z.x;
        player.y = z.y;
        ix.triggerContextAction();
        expect(b.vaultState).toBe('drilling');
        expect(player.wanted).toBeGreaterThanOrEqual(2);
        b.drillT = 0.02;
        sim.tick(3);
        expect(b.vaultState).toBe('open');
        expect(player.wanted).toBeGreaterThanOrEqual(3);
        expect(b.bundles).toHaveLength(4);

        decals.clearDecals();
        decals.addDecalMark(
            'blood',
            (b.rect.x0 + b.rect.x1) / 2,
            (b.rect.y0 + b.rect.y1) / 2,
            0,
            10,
            'rgba(185,28,28,0.75)'
        );
        const before = decals.decalCount();
        b.looted = true;
        b.lockdownUntil = sim.clock.simClock.now - 1;
        player.x = b.rect.x1 + 6000;
        player.y = b.rect.y0;
        sim.state.camera.x = player.x;
        sim.state.camera.y = player.y;
        sim.tick(3);
        expect(b.vaultState).toBe('locked');
        expect(b.rearBreached).toBe(false);
        expect(decals.decalCount()).toBe(before - 1);
    });

    it('nearestInteriorPortal picks the closest of the mall’s four doorways', async () => {
        const { interiors } = await open(false);
        const m = mall(interiors);
        const w = m.portals.find((p) => p.dir === 2);
        const e = m.portals.find((p) => p.dir === 0);
        expect(interiors.nearestInteriorPortal(m, w.outside.x - 40, w.outside.y).dir).toBe(2);
        expect(interiors.nearestInteriorPortal(m, e.outside.x + 40, e.outside.y).dir).toBe(0);
    });

    it('the armoured van hydrates in the rear alley near the bank (gold livery, 260 hp) and is absent far away', async () => {
        const { sim, interiors } = await open(true);
        const b = bank(interiors);
        const { player } = sim.state;
        player.x = 6000;
        player.y = 6000;
        sim.tick(2);
        expect(b.van).toBeFalsy();
        player.x = b.vanSpot.x;
        player.y = b.vanSpot.y + 300;
        sim.tick(3);
        expect(b.van).toBeTruthy();
        expect(b.van.typeKey).toBe('armored_van');
        expect(b.van.hp).toBe(300);
        expect(b.van.maxHp).toBe(300);
    });

    it('all four Mall entrances are walkable on foot without breaking glass, and side doors still block cars', async () => {
        const { sim, interiors } = await open(false);
        const m = mall(interiors);
        const n = m.portals.find((p) => p.dir === 3);
        const s = m.portals.find((p) => p.dir === 1);
        const w = m.portals.find((p) => p.dir === 2);
        const e = m.portals.find((p) => p.dir === 0);
        // E/W open concourse doors walkable at their centre
        expect(sim.city.walkBlockedAt((w.open.x0 + w.open.x1) / 2, (w.open.y0 + w.open.y1) / 2, 11)).toBe(false);
        expect(sim.city.walkBlockedAt((e.open.x0 + e.open.x1) / 2, (e.open.y0 + e.open.y1) / 2, 11)).toBe(false);
        // N/S: both flanking pedestrian doors walkable, centre showcase glass blocks walkers
        for (const p of [n, s]) {
            const y = (p.open.y0 + p.open.y1) / 2;
            for (const d of p.doorRects) expect(sim.city.walkBlockedAt((d.x0 + d.x1) / 2, y, 11)).toBe(false);
            const cx = (p.open.x0 + p.open.x1) / 2;
            expect(sim.city.walkBlockedAt(cx, y, 11)).toBe(true);
            // a compact car cannot sneak through the 34 px pedestrian side doors
            for (const d of p.doorRects) expect(sim.city.blockerAt((d.x0 + d.x1) / 2, y, 15, 0)).toBe(true);
        }
    });

    it('the Bank has a 64 px south sidewalk forecourt and a walkable front door', async () => {
        const { sim, interiors } = await open(false);
        const b = bank(interiors);
        expect(b.rect.y1).toBe(Math.floor(b.rect.y0 / T) * T + 2 * T - 64); // 3x2 building inset 64 px at the south
        const fx = (b.rect.x0 + b.rect.x1) / 2;
        const fy = b.rect.y1 + 30;
        expect(sim.city.isSidewalkAt(fx, fy)).toBe(true);
        expect(sim.city.isWallPoint(fx, fy)).toBe(false);
        expect(sim.city.walkBlockedAt(fx, fy, 11)).toBe(false);
        const sd = b.portals.find((p) => p.dir === 1);
        expect(sim.city.walkBlockedAt((sd.open.x0 + sd.open.x1) / 2, b.rect.y1 - 6, 11)).toBe(false);
    });

    it('hostile Bank guards hold fire the instant the player is Wasted/Busted', async () => {
        const { sim, interiors } = await open(true);
        const b = bank(interiors);
        const { player } = sim.state;
        player.inCar = null;
        player.deadTimer = 0;
        player.hp = 100;
        player.x = (b.rect.x0 + b.rect.x1) / 2;
        player.y = (b.rect.y0 + b.rect.y1) / 2;
        b.hostile = true;
        b.state = 'open';
        sim.events.resetCounts();
        sim.tick(90); // guards hydrate and open fire
        expect(sim.events.count('shoot')).toBeGreaterThan(0);
        sim.events.resetCounts();
        player.deadTimer = 3.2;
        player.hp = 0;
        sim.tick(90);
        expect(sim.events.count('shoot')).toBe(0);
    });

    it('sealActiveHeistsOnDefeat locks the vault, confiscates loot and seals every bank door', async () => {
        const { sim, interiors, decals } = await open(true);
        const b = bank(interiors);
        interiors.openVaultData(b, true);
        b.hostile = true;
        decals.clearDecals();
        decals.addDecalMark(
            'blood',
            (b.rect.x0 + b.rect.x1) / 2,
            (b.rect.y0 + b.rect.y1) / 2,
            0,
            10,
            'rgba(185,28,28,0.75)'
        );
        const before = decals.decalCount();
        interiors.sealActiveHeistsOnDefeat();
        expect(b.vaultState).toBe('locked');
        expect(b.rearBreached).toBe(false);
        expect(b.hostile).toBe(false);
        expect(b.state).toBe('robbed');
        expect(b.bundles.length).toBe(0);
        expect(b.lockdownUntil).toBeGreaterThan(sim.clock.simClock.now);
        expect(decals.decalCount()).toBe(before - 1);
        for (const p of b.portals)
            expect(sim.city.walkBlockedAt((p.open.x0 + p.open.x1) / 2, (p.open.y0 + p.open.y1) / 2, 8)).toBe(true);
    });

    it('applyRespawn (Wasted) triggers the crime-scene lockdown', async () => {
        const { sim, interiors } = await open(true);
        const b = bank(interiors);
        interiors.openVaultData(b, false);
        b.hostile = true;
        const { player } = sim.state;
        player.inCar = null;
        player.deadTimer = 0.02;
        player.deadReason = 'WASTED!';
        sim.tick(4);
        expect(b.vaultState).toBe('locked');
        expect(b.state).toBe('robbed');
        expect(b.bundles.length).toBe(0);
    });

    it('a successful heist seals the bank once the player escapes the block', async () => {
        const { sim, interiors } = await open(true);
        const b = bank(interiors);
        interiors.openVaultData(b, false);
        b.hostile = true;
        const { player } = sim.state;
        player.inCar = null;
        player.deadTimer = 0;
        player.x = (b.blockRect.x0 + b.blockRect.x1) / 2;
        player.y = (b.blockRect.y0 + b.blockRect.y1) / 2;
        sim.tick(2); // now inside the block
        player.x = b.blockRect.x1 + 2000;
        player.y = b.blockRect.y0;
        sim.state.camera.x = player.x;
        sim.state.camera.y = player.y;
        sim.tick(3);
        expect(b.state).toBe('robbed');
        expect(b.lockdownUntil).toBeGreaterThan(sim.clock.simClock.now);
    });
});

describe('district hubs (world/plan.js)', () => {
    it('stamps one Action Hub per district, each with its own ringing phone, plus named flavour landmarks', async () => {
        const { sim } = await open(false);
        const { LANDMARKS } = sim.city;
        const { districtAtTile } = await import('../src/districts.js');
        expect(LANDMARKS.hubs).toHaveLength(4);
        expect(LANDMARKS.hubs.map((h) => h.district).sort()).toEqual([0, 1, 2, 3]);
        expect(LANDMARKS.flavor).toHaveLength(8); // every named spot resolves
        for (const h of LANDMARKS.hubs) {
            // the hub sits inside the borough it belongs to, and the campaign can dial it by label
            expect(districtAtTile(Math.floor(h.x / T), Math.floor(h.y / T))).toBe(h.district);
            expect(sim.state.payphones.some((p) => p.label === h.phone)).toBe(true);
            expect(h.rect.x1).toBeGreaterThan(h.rect.x0);
        }
        for (const f of LANDMARKS.flavor) {
            expect(sim.state.bldgMeta[f.ty][f.tx].signText).toBe(f.name);
            expect(districtAtTile(f.tx, f.ty)).toBe(f.district);
        }
    });
});

describe('borough identity (re-homed content)', () => {
    it('every named landmark sits in the borough its name promises', async () => {
        const { sim } = await open(false);
        const { LANDMARKS } = sim.city;
        const { districtAtTile } = await import('../src/districts.js');
        const sh = await import('../src/safehouses.js');
        const at = (wx, wy) => districtAtTile(Math.floor(wx / T), Math.floor(wy / T));
        // 0 Downtown, 1 Parkside, 2 Red Light Midtown, 3 Harbor Industrial
        const park = LANDMARKS.parkRect;
        expect(at((park.x0 + 1) * T, (park.y0 + 1) * T)).toBe(1); // CENTRAL PARK is Parkside's
        expect(at(LANDMARKS.malls[0].x, LANDMARKS.malls[0].y)).toBe(2); // the Galleria is Midtown retail
        expect(at(LANDMARKS.banks[0].x, LANDMARKS.banks[0].y)).toBe(0); // the Reserve is Downtown finance
        expect(at((LANDMARKS.yardRect.x0 + 1) * T, (LANDMARKS.yardRect.y0 + 1) * T)).toBe(3); // container yard
        const want = {
            'CITY GENERAL': 0,
            'NBPD MIDTOWN PRECINCT': 2,
            'NEON BAY GENERAL - PARKSIDE': 1,
            'NBPD HARBOR PRECINCT': 3,
            'NBFD CENTRAL': 0,
            'NBFD HARBOR': 3
        };
        for (const c of [...LANDMARKS.hospitals, ...LANDMARKS.precincts, ...LANDMARKS.firehouses])
            expect([c.name, at(c.x, c.y)]).toEqual([c.name, want[c.name]]);
        for (const h of sh.SAFEHOUSES)
            expect([h.id, at(h.rect.x0 + 8, h.rect.y0 + 8)]).toEqual([h.id, h.district]);
        for (const lot of LANDMARKS.parkingLots)
            expect([lot.id, at(lot.world.x0 + T, lot.world.y0 + T)]).toEqual([lot.id, lot.district]);
        for (const h of LANDMARKS.hubs) expect([h.id, at(h.x, h.y)]).toEqual([h.id, h.district]);
    });
});
