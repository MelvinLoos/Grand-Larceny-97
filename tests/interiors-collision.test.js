import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open(populate = true) {
    const sim = await boot(1997, { populate });
    const interiors = await import('../src/interiors.js');
    const decals = await import('../src/world/decals.js');
    const emergency = await import('../src/emergency.js');
    const { newPed } = await import('../src/ecs/peds.js');
    return { sim, interiors, decals, emergency, newPed };
}
const shop = (interiors, kind) => interiors.INTERIORS.find((s) => s.kind === kind);

describe('PR18 collision & routing regressions', () => {
    it('depenetration resolves realistic wall/jamb/counter penetrations', async () => {
        const { interiors } = await open(false);
        for (const s of interiors.INTERIORS) {
            const probes = [];
            // a solid stretch of the front shell, entered 4 px too deep
            const solidA = (() => {
                for (let t = interiors.SHELL + 4; t < s.L - interiors.SHELL - 4; t += 2) {
                    const inDoor = t >= s.door.a0 && t <= s.door.a1;
                    const inWin = s.windows.some((w) => t >= w.a0 && t <= w.a1);
                    if (!inDoor && !inWin) return t;
                }
                return s.L / 2;
            })();
            probes.push(interiors.shopToWorld(s, solidA, interiors.SHELL - 4)); // front wall
            probes.push(interiors.shopToWorld(s, 6, s.D / 2)); // left wall
            probes.push(interiors.shopToWorld(s, (s.counter.a0 + s.counter.a1) / 2, (s.counter.d0 + s.counter.d1) / 2)); // counter
            probes.push(interiors.shopToWorld(s, s.door.a0, interiors.SHELL - 4)); // door jamb
            for (const p of probes) {
                const ent = { x: p.x, y: p.y };
                interiors.depenetrateInterior(ent, 11);
                expect(interiors.interiorBlocksCircle(ent.x, ent.y, 11, true)).toBe(false);
            }
        }
    });

    it('a point-blank shot at a 12 px shell wall never spawns a bullet through it', async () => {
        const { sim, interiors, newPed } = await open(true);
        const s = shop(interiors, 'gun_shop');
        const { player, peds } = sim.state;
        // find a solid stretch of the front band (outside the door and both windows)
        let a = -1;
        for (let t = interiors.SHELL + 4; t < s.L - interiors.SHELL - 4; t += 2) {
            const inDoor = t >= s.door.a0 && t <= s.door.a1;
            const inWin = s.windows.some((w) => t >= w.a0 && t <= w.a1);
            if (!inDoor && !inWin) {
                a = t;
                break;
            }
        }
        expect(a).toBeGreaterThan(0);
        const inside = interiors.shopToWorld(s, a, interiors.SHELL + 10);
        player.inCar = null;
        player.weaponIdx = 1;
        player.ammo[1] = 99;
        player.x = inside.x;
        player.y = inside.y;
        const outside = interiors.shopToWorld(s, a, -40);
        const victim = newPed({ x: outside.x, y: outside.y, angle: 0, speed: 0, role: 'civilian', hp: 100 });
        peds.push(victim);
        const before = sim.state.bullets.length;
        // face South (outward) — the shot must die on the wall, not cross it
        sim.combat.fireWeapon(player.x, player.y, Math.PI / 2, 1, true);
        expect(sim.state.bullets.length).toBe(before);
        expect(victim.hp).toBe(100);
    });

    it('a cop enters via the doorway (not the glass) and exits again when the player runs out', async () => {
        const { sim, interiors, newPed } = await open(true);
        const s = shop(interiors, 'gun_shop');
        const { player, peds } = sim.state;
        const doorA = (s.door.a0 + s.door.a1) / 2;
        const inside = interiors.shopToWorld(s, doorA, interiors.SHELL + 22);
        player.inCar = null;
        player.deadTimer = 0;
        player.exitGrace = 999; // never let the cop actually arrest during the routing test
        player.x = inside.x;
        player.y = inside.y;
        sim.heat.clearHeat();
        sim.heat.addCrime('scripted', { amount: 2 });
        const out = interiors.shopToWorld(s, doorA, -50);
        const cop = newPed({
            x: out.x,
            y: out.y,
            angle: 0,
            speed: 118,
            role: 'cop',
            hp: 200,
            panicTimer: 0,
            shootTimer: 9
        });
        peds.push(cop);
        sim.tick(220);
        expect(interiors.shopAt(cop.x, cop.y)).toBe(s); // walked in through the door
        expect(s.glass.every((g) => !g.broken)).toBe(true); // never smashed the window
        // run back outside: the cop must route back OUT through the doorway
        const away = interiors.shopToWorld(s, doorA, -70);
        player.x = away.x;
        player.y = away.y;
        sim.tick(220);
        expect(interiors.shopAt(cop.x, cop.y)).toBeNull();
        expect(s.glass.every((g) => !g.broken)).toBe(true);
    });

    it('shop staff deaths never summon medics, and a casualty in a shuttered shop turns a medic back', async () => {
        const { sim, interiors, emergency, newPed } = await open(true);
        const s = interiors.INTERIORS.find((x) => x.kind === 'store') || interiors.INTERIORS[0];
        const { player, peds } = sim.state;
        const inside = interiors.shopToWorld(s, s.L / 2, s.D / 2);
        player.inCar = null;
        player.x = inside.x;
        player.y = inside.y;
        sim.tick(3); // hydrate the crew
        const staff = s.roster.find((r) => r.entity)?.entity;
        expect(staff).toBeTruthy();
        const sx = staff.x;
        const sy = staff.y;
        sim.combat.damagePed(staff, 999, true);
        expect(sim.state.emergency.casualties.some((q) => q.x === sx && q.y === sy)).toBe(false);

        // a stray casualty inside a now-shuttered shop: a medic walking to it is turned back to the rig
        const q = {
            x: (s.rect.x0 + s.rect.x1) / 2,
            y: (s.rect.y0 + s.rect.y1) / 2,
            age: 0,
            decal: null,
            claimed: false
        };
        s.state = 'robbed';
        const medic = newPed({
            x: q.x + 120,
            y: q.y,
            angle: 0,
            speed: 96,
            role: 'medic',
            hp: 40,
            job: { target: q, state: 'walk', t: 0, ttl: 40, car: { x: q.x + 200, y: q.y } }
        });
        peds.push(medic);
        emergency.updateMedic(medic, 1 / 60);
        expect(medic.job.state).toBe('return');
        s.state = 'open';
    });

    it('reopening scrubs decals inside the shop only', async () => {
        const { sim, interiors, decals } = await open(true);
        const s = interiors.INTERIORS.find((x) => x.kind === 'store') || interiors.INTERIORS[0];
        const { player } = sim.state;
        decals.clearDecals();
        const mid = interiors.shopCenter(s);
        decals.addDecalMark('blood', mid.x, mid.y, 0, 10, 'rgba(185,28,28,0.75)');
        decals.addDecalMark('blood', s.rect.x0 + 20, s.rect.y0 + 20, 0, 10, 'rgba(185,28,28,0.75)');
        const outsideX = mid.x + 6000;
        decals.addDecalMark('blood', outsideX, mid.y, 0, 10, 'rgba(185,28,28,0.75)');
        const before = decals.decalCount();
        s.state = 'robbed';
        s.robUntil = -1;
        player.inCar = null;
        player.x = outsideX;
        player.y = mid.y;
        sim.state.camera.x = player.x;
        sim.state.camera.y = player.y;
        sim.tick(3);
        expect(s.state).toBe('open');
        expect(decals.decalCount()).toBe(before - 2); // both in-shop blood pools gone, the street one stays
    });
});
