import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open() {
    const sim = await boot(1997, { populate: true });
    const interiors = await import('../src/interiors.js');
    const ix = await import('../src/interiors-update.js');
    const worldClock = await import('../src/sim/worldclock.js');
    return { sim, interiors, ix, worldClock };
}

const store = (interiors) => interiors.INTERIORS.find((s) => s.kind === 'store' && !s.jeweler);
const standAt = (player, zone) => {
    player.inCar = null;
    player.x = zone.x;
    player.y = zone.y;
};

describe('liquor-store stick-up', () => {
    it('refuses a stick-up with fists and prompts for a weapon', async () => {
        const { sim, interiors, ix } = await open();
        const shop = store(interiors);
        const { player } = sim.state;
        player.weaponIdx = 0;
        standAt(
            player,
            shop.zones.find((z) => z.kind === 'rob')
        );
        ix.triggerContextAction();
        expect(shop.state).toBe('open');
    });

    it('drops three cash bundles, trips the alarm at 3 s, and adds wanted heat', async () => {
        const { sim, interiors, ix } = await open();
        const shop = store(interiors);
        const { player } = sim.state;
        sim.heat.clearHeat();
        shop.state = 'open';
        shop.hostile = false;
        shop.alarmT = 0;
        player.weaponIdx = 2;
        player.ammo[2] = 200;
        standAt(
            player,
            shop.zones.find((z) => z.kind === 'rob')
        );
        ix.triggerContextAction();
        expect(shop.state).toBe('robbery');
        expect(shop.needsShut).toBe(true);

        sim.tick(75); // ~1.25 s -> first bundle
        expect(shop.bundles.length).toBe(1);
        sim.tick(95); // ~2.83 s -> second bundle + alarm past 3 s soon
        expect(shop.bundles.length).toBe(2);
        sim.tick(100); // ~4.5 s -> third bundle
        expect(shop.bundles.length).toBe(3);
        const want = Math.round(shop.take * 0.25) + Math.round(shop.take * 0.35) + Math.round(shop.take * 0.4);
        const total = shop.bundles.reduce((n, b) => n + b.amount, 0);
        expect(total).toBe(want);
        expect(player.wanted).toBeGreaterThan(0); // robbery (+1.2 stars)
    });

    it('collects a bundle within 28 px (cash + score)', async () => {
        const { sim, interiors, ix } = await open();
        const shop = store(interiors);
        const { player } = sim.state;
        player.weaponIdx = 2;
        standAt(
            player,
            shop.zones.find((z) => z.kind === 'rob')
        );
        ix.triggerContextAction();
        // stand by the door (still inside) so the first bundle is NOT auto-collected
        const door = interiors.shopToWorld(shop, shop.L / 2, interiors.SHELL + 6);
        player.x = door.x;
        player.y = door.y;
        sim.tick(80); // first bundle dropped near the counter
        const b = shop.bundles[0];
        expect(b).toBeTruthy();
        expect(b.taken).toBe(false);
        const before = player.score;
        player.x = b.x;
        player.y = b.y;
        sim.tick(1);
        expect(b.taken).toBe(true);
        expect(player.score).toBe(before + b.amount);
    });

    it('shutters for one full in-game day when you leave, then reopens off-screen', async () => {
        const { sim, interiors, ix, worldClock } = await open();
        const shop = store(interiors);
        const { player } = sim.state;
        player.weaponIdx = 2;
        standAt(
            player,
            shop.zones.find((z) => z.kind === 'rob')
        );
        ix.triggerContextAction();
        sim.tick(20);
        expect(shop.state).toBe('robbery');

        player.x = shop.rect.x1 + 120; // step out of the footprint
        player.y = shop.rect.y0;
        sim.tick(2);
        expect(shop.state).toBe('robbed');
        const now = sim.clock.simClock.now;
        expect(shop.robUntil - now).toBeGreaterThan(worldClock.worldClock.daySec - 1);
        expect(shop.robUntil - now).toBeLessThanOrEqual(worldClock.worldClock.daySec + 0.5);

        // a day later, off-screen, the shutter rolls back up and the shop restaffs
        shop.robUntil = sim.clock.simClock.now - 1;
        player.x = shop.rect.x1 + 6000;
        player.y = shop.rect.y0;
        sim.state.camera.x = player.x;
        sim.state.camera.y = player.y;
        sim.tick(3);
        expect(shop.state).toBe('open');
        expect(shop.hostile).toBe(false);
        expect(shop.glass.every((g) => !g.broken)).toBe(true);
    });
});
