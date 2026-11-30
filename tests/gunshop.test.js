import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open() {
    const sim = await boot(1997, { populate: true });
    const interiors = await import('../src/interiors.js');
    const ix = await import('../src/interiors-update.js');
    return { sim, interiors, ix };
}

const gun = (interiors) => interiors.INTERIORS.find((s) => s.kind === 'gun_shop');
function standAt(player, zone) {
    player.inCar = null;
    player.x = zone.x;
    player.y = zone.y;
}

describe('AMMO-RAMA gun store', () => {
    it('lets an armed player browse peacefully in a lowered stance without touching weaponIdx', async () => {
        const { sim, interiors, ix } = await open();
        const shop = gun(interiors);
        const { player } = sim.state;
        player.weaponIdx = 2;
        player.ammo[2] = 200;
        standAt(player, interiors.shopToWorld(shop, shop.L / 2, shop.D / 2));
        sim.tick(4);
        const clerk = shop.roster.find((s) => s.job === 'clerk');
        expect(clerk.entity).toBeTruthy();
        expect(clerk.entity.role).toBe('civilian');
        expect(shop.hostile).toBe(false);
        expect(player.lowReady).toBe(true);
        expect(player.weaponIdx).toBe(2);
        void ix;
    });

    it('sells each rack item, honours ARMOR FULL, and shows the shotgun as out of stock', async () => {
        const { sim, interiors, ix } = await open();
        const shop = gun(interiors);
        const { player } = sim.state;
        const zone = (k) => shop.zones.find((z) => z.key === k);
        player.cash = 20000;
        player.weaponIdx = 0;
        player.ammo[1] = player.ammo[2] = player.ammo[3] = 0;

        standAt(player, zone('pistol'));
        const s0 = player.cash;
        ix.triggerContextAction();
        expect(player.ammo[1]).toBe(45);
        expect(player.cash).toBe(s0 - 300);

        standAt(player, zone('uzi'));
        ix.triggerContextAction();
        expect(player.ammo[2]).toBe(120);
        expect(player.weaponIdx).toBe(2); // equips if empty

        standAt(player, zone('rocket'));
        ix.triggerContextAction();
        expect(player.ammo[3]).toBe(6);

        player.armor = 100;
        standAt(player, zone('vest'));
        const s1 = player.cash;
        ix.triggerContextAction();
        expect(player.armor).toBe(100);
        expect(player.cash).toBe(s1); // ARMOR FULL: no charge

        player.jailCards = 0;
        standAt(player, zone('bail'));
        ix.triggerContextAction();
        expect(player.jailCards).toBe(1);

        standAt(player, zone('shotgun'));
        const s2 = player.cash;
        ix.triggerContextAction();
        expect(player.cash).toBe(s2); // OUT OF STOCK
    });

    it('goes hostile at 2 stars if you fire inside, and drops the lowered stance', async () => {
        const { sim, interiors } = await open();
        const shop = gun(interiors);
        const { player } = sim.state;
        sim.heat.clearHeat();
        shop.state = 'open';
        shop.hostile = false;
        shop.alarmT = 0;
        standAt(player, interiors.shopToWorld(shop, shop.L / 2, shop.D / 2));
        player.weaponIdx = 1;
        player.ammo[1] = 99;
        sim.combat.fireWeapon(player.x, player.y, 0, 1, true);
        sim.tick(2);
        expect(shop.hostile).toBe(true);
        expect(player.wanted).toBeGreaterThanOrEqual(2);
        expect(player.lowReady).toBe(false);
    });

    it('loots the register for $1,500 + an Uzi pack once the staff are down, then shutters on exit', async () => {
        const { sim, interiors, ix } = await open();
        const shop = gun(interiors);
        const { player } = sim.state;
        const { peds } = sim.state;
        const { freePed } = await import('../src/ecs/peds.js');
        shop.state = 'open';
        shop.hostile = true;
        shop.looted = false;
        shop.needsShut = false;
        for (const slot of shop.roster) {
            slot.alive = false;
            slot.hp = 0;
            if (slot.entity) {
                const k = peds.indexOf(slot.entity);
                if (k >= 0) peds.splice(k, 1);
                freePed(slot.entity);
                slot.entity = null;
            }
        }
        const rob = shop.zones.find((z) => z.kind === 'rob');
        standAt(player, rob);
        player.weaponIdx = 1;
        const before = player.cash;
        const scoreBefore = player.score;
        const ammo = player.ammo[2];
        ix.triggerContextAction();
        expect(shop.looted).toBe(true);
        expect(player.cash).toBe(before + shop.take);
        expect(player.score).toBe(scoreBefore + shop.take); // larceny also awards PTS
        expect(player.ammo[2]).toBe(ammo + 120);

        player.x = shop.rect.x1 + 80; // step out: the shutter comes down
        sim.tick(2);
        expect(shop.state).toBe('robbed');
        expect(shop.robUntil).toBeGreaterThan(sim.clock.simClock.now);
    });
});
