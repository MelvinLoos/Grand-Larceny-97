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
        player.weaponIdx = 3;
        player.ammo[3] = 200;
        standAt(player, interiors.shopToWorld(shop, shop.L / 2, shop.D / 2));
        sim.tick(4);
        const clerk = shop.roster.find((s) => s.job === 'clerk');
        expect(clerk.entity).toBeTruthy();
        expect(clerk.entity.role).toBe('civilian');
        expect(shop.hostile).toBe(false);
        expect(player.lowReady).toBe(true);
        expect(player.weaponIdx).toBe(3);
        void ix;
    });

    it('sells every pad on the 3x3 showroom grid, honours ARMOR FULL and AMMO FULL', async () => {
        const { sim, interiors, ix } = await open();
        const shop = gun(interiors);
        const { player } = sim.state;
        const zone = (k) => shop.zones.find((z) => z.key === k);
        player.cash = 40000;
        player.weaponIdx = 0;
        player.ammo[1] = player.ammo[2] = player.ammo[3] = 0;

        standAt(player, zone('pistol'));
        const s0 = player.cash;
        ix.triggerContextAction();
        expect(player.ammo[1]).toBe(36);
        expect(player.cash).toBe(s0 - 250);

        standAt(player, zone('shotgun'));
        const s1 = player.cash;
        ix.triggerContextAction();
        expect(player.ammo[2]).toBe(16); // the pump gun is in stock at last
        expect(player.cash).toBe(s1 - 900);

        player.weaponIdx = 0; // back to fists: buying a gun equips it when nothing is in hand
        standAt(player, zone('uzi'));
        ix.triggerContextAction();
        expect(player.ammo[3]).toBe(60);
        expect(player.weaponIdx).toBe(3); // equips if empty

        standAt(player, zone('molotov'));
        ix.triggerContextAction();
        expect(player.ammo[4]).toBe(4);

        standAt(player, zone('grenade'));
        ix.triggerContextAction();
        expect(player.ammo[5]).toBe(4);

        standAt(player, zone('flame'));
        ix.triggerContextAction();
        expect(player.ammo[6]).toBe(100);

        standAt(player, zone('rocket'));
        ix.triggerContextAction();
        expect(player.ammo[7]).toBe(3);

        player.armor = 100;
        standAt(player, zone('vest'));
        const s2 = player.cash;
        ix.triggerContextAction();
        expect(player.armor).toBe(100);
        expect(player.cash).toBe(s2); // ARMOR FULL: no charge

        player.jailCards = 0;
        standAt(player, zone('bail'));
        ix.triggerContextAction();
        expect(player.jailCards).toBe(1);

        // AMMO FULL: at the pistol cap the pad must not take a cent
        player.ammo[1] = 150;
        standAt(player, zone('pistol'));
        const s3 = player.cash;
        ix.triggerContextAction();
        expect(player.cash).toBe(s3);
        expect(player.ammo[1]).toBe(150);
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
        const ammo = player.ammo[3];
        ix.triggerContextAction();
        expect(shop.looted).toBe(true);
        expect(player.cash).toBe(before + shop.take);
        expect(player.score).toBe(scoreBefore + shop.take); // larceny also awards PTS
        expect(player.ammo[3]).toBe(ammo + 120);

        player.x = shop.rect.x1 + 80; // step out: the shutter comes down
        sim.tick(2);
        expect(shop.state).toBe('robbed');
        expect(shop.robUntil).toBeGreaterThan(sim.clock.simClock.now);
    });
});
