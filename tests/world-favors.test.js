import { describe, expect, it } from 'vitest';
import { RIVER } from '../src/river.js';
import { TILE } from '../src/config.js';
import { mockFixtureCampaign } from './helpers/campaign-fixture.js';
import { boot } from './harness.js';

mockFixtureCampaign(); // the favors here are synthetic but name the fixture contact `the-dentist`

// Phase 6B: the payphone Rolodex (favors.json) and the hostile bridge lift of a revoked favor.

const UNLOCK = { type: 'flag', key: 'x' };
const REVOKE = { type: 'flag', key: 'betrayed' };
const SPOT = 'payphone:central-park-north';
const favor = (action, over = {}) => ({
    title: 'Favor',
    contactId: 'the-dentist',
    description: 'd',
    unlockWhen: UNLOCK,
    cost: 500,
    cooldownSec: 60,
    action,
    ...over
});

async function setup(favors) {
    const sim = await boot(1997, { populate: false });
    const data = await import('../src/sim/consequences/data.js');
    const story = await import('../src/sim/missions/story.js');
    const fv = await import('../src/sim/consequences/favors.js');
    const cw = await import('../src/sim/consequences/world.js');
    const rolo = await import('../src/sim/consequences/rolodex.js');
    const dlg = await import('../src/sim/missions/dialogue.js');
    const runner = await import('../src/sim/missions/runner.js');
    data.setWorldDefs(
        { schemaVersion: 1, boroughRules: {}, serviceRules: {}, patches: {}, gates: {}, checkpoints: {} },
        { schemaVersion: 1, favors }
    );
    sim.state.player.cash = 5000;
    const phone = sim.state.payphones.find((p) => p.label.toUpperCase().includes('CENTRAL PARK NORTH'));
    return { sim, story, fv, cw, rolo, dlg, runner, phone, on: () => story.setFlag('x', 1) };
}

describe('favorsAtPhone and useFavor', () => {
    it('offers nothing until the story unlocks a favor, and respects a phone list', async () => {
        const t = await setup({
            f: favor({ type: 'clear_apb' }),
            g: favor({ type: 'clear_apb' }, { phones: ['payphone:midtown'] })
        });
        expect(t.fv.favorsAtPhone(SPOT)).toEqual([]);
        t.on();
        expect(t.fv.favorsAtPhone(SPOT).map((x) => x.id)).toEqual(['f']);
        expect(t.fv.favorsAtPhone('payphone:midtown').map((x) => x.id)).toEqual(['f', 'g']);
    });

    it('lift_bridge raises the nearest bascule, charges once, and then cools down', async () => {
        const t = await setup({ f: favor({ type: 'lift_bridge', durationSec: 30 }) });
        t.on();
        const { player } = t.sim.state;
        player.y = (RIVER.bridges[1] + 2) * TILE; // nearest to the second bascule
        const bg = await import('../src/sim/barge.js');
        expect(t.fv.useFavor('f')).toBe(true);
        expect(bg.bridgeByRowAt(RIVER.bridges[1]).phase).toBe(bg.BRIDGE_PHASE.WARNING);
        expect(player.cash).toBe(4500);
        expect(t.fv.useFavor('f')).toBe(false); // cooling down
        expect(player.cash).toBe(4500);
        expect(t.fv.favorsAtPhone(SPOT)[0].reason).toMatch(/COOLING DOWN/);
        t.sim.clock.simClock.now += 61;
        expect(t.fv.favorsAtPhone(SPOT)[0].ready).toBe(true);
    });

    it('refuses without the cash and charges nothing', async () => {
        const t = await setup({ f: favor({ type: 'clear_apb' }, { cost: 9000 }) });
        t.on();
        t.cw.addApb('blitz', 6);
        expect(t.fv.useFavor('f')).toBe(false);
        expect(t.cw.activeApb('blitz')).toBe(true);
        expect(t.sim.state.player.cash).toBe(5000);
    });

    it('clear_apb clears a model, or says there is nothing to clear', async () => {
        const t = await setup({ f: favor({ type: 'clear_apb', model: 'blitz' }, { cost: 0 }) });
        t.on();
        expect(t.fv.useFavor('f')).toBe(false);
        t.cw.addApb('blitz', 6);
        expect(t.fv.useFavor('f')).toBe(true);
        expect(t.cw.activeApb('blitz')).toBe(false);
    });

    it('drop_clean_car parks an untraceable car at the nearest lot and pings it', async () => {
        const t = await setup({ f: favor({ type: 'drop_clean_car', model: 'blitz' }) });
        t.on();
        const lot = t.sim.city.LANDMARKS.parkingLots[0];
        t.sim.state.player.x = (lot.world.x0 + lot.world.x1) / 2;
        t.sim.state.player.y = (lot.world.y0 + lot.world.y1) / 2;
        const before = t.sim.state.cars.length;
        expect(t.fv.useFavor('f')).toBe(true);
        const car = t.sim.state.cars.find((c) => c.clean);
        expect(t.sim.state.cars.length).toBe(before + 1);
        expect(car.typeKey).toBe('blitz');
        expect(Math.hypot(car.x - t.sim.state.player.x, car.y - t.sim.state.player.y)).toBeLessThan(900);
        // a clean car is exempt from an APB on its model
        t.cw.addApb('blitz', 6);
        t.sim.state.player.inCar = car;
        const enforcement = await import('../src/sim/consequences/enforcement.js');
        const cop = t.sim.entities.spawnLawPed('cop', car.x + 100, car.y);
        t.sim.state.peds.push(cop);
        for (let i = 0; i < 40; i++) enforcement.updateEnforcement(0.25);
        expect(t.sim.state.player.wanted).toBe(0);
    });

    it('bribe_dispatch freezes heat for its borough and drops stars', async () => {
        const t = await setup({ f: favor({ type: 'bribe_dispatch', borough: 'all', freezeSec: 30, dropStars: 1 }) });
        t.on();
        const { player } = t.sim.state;
        player.wanted = 2.6;
        expect(t.fv.useFavor('f')).toBe(true);
        expect(player.wanted).toBe(1);
        t.sim.heat.addCrime('robbery');
        expect(player.wanted).toBe(1); // frozen
        t.sim.clock.simClock.now += 31;
        t.sim.heat.addCrime('robbery');
        expect(player.wanted).toBeGreaterThan(1.5);
    });
});

describe('betrayal: hostile bridge lift', () => {
    const passive = {
        type: 'hostile_bridge_lift',
        borough: 'harbor',
        minWanted: 2,
        radiusTiles: 10,
        cooldownSec: 120,
        durationSec: 20
    };
    const base = { f: favor({ type: 'clear_apb' }, { revokedWhen: REVOKE, onRevokedPassive: passive }) };

    it('raises a Harbor bridge against a wanted player near it, once per cooldown', async () => {
        const t = await setup(base);
        t.on();
        const bg = await import('../src/sim/barge.js');
        const { player } = t.sim.state;
        const row = RIVER.bridges[1]; // the Harbor-side bascule
        player.x = 48.5 * TILE;
        player.y = (row + 4) * TILE;
        player.wanted = 3;
        t.fv.updateFavors();
        expect(bg.bridgeByRowAt(row).phase).toBe(bg.BRIDGE_PHASE.CLOSED); // not betrayed yet
        t.story.setFlag('betrayed', 1);
        t.fv.updateFavors();
        expect(bg.bridgeByRowAt(row).phase).toBe(bg.BRIDGE_PHASE.WARNING);
        const cd = t.sim.state.story.favorCooldowns['passive:f'];
        expect(cd).toBeGreaterThan(t.sim.clock.simClock.now + 100);
        t.fv.updateFavors();
        expect(t.sim.state.story.favorCooldowns['passive:f']).toBe(cd);
    });

    it('does nothing under two stars, far away, or in another borough', async () => {
        const t = await setup(base);
        t.on();
        t.story.setFlag('betrayed', 1);
        const bg = await import('../src/sim/barge.js');
        const { player } = t.sim.state;
        const row = RIVER.bridges[1];
        player.x = 48.5 * TILE;
        player.y = (row + 4) * TILE;
        player.wanted = 1;
        t.fv.updateFavors();
        player.wanted = 3;
        player.y = (row + 30) * TILE;
        t.fv.updateFavors();
        expect(bg.bridgeByRowAt(row).phase).toBe(bg.BRIDGE_PHASE.CLOSED);
        expect(bg.bridgeByRowAt(RIVER.bridges[0]).phase).toBe(bg.BRIDGE_PHASE.CLOSED);
    });

    it('a revoked favor is no longer offered', async () => {
        const t = await setup(base);
        t.on();
        expect(t.fv.favorsAtPhone(SPOT)).toHaveLength(1);
        t.story.setFlag('betrayed', 1);
        expect(t.fv.favorsAtPhone(SPOT)).toEqual([]);
    });
});

describe('the Rolodex menu', () => {
    it('is an ordinary modal dialogue: choices run the favor, "answer briefing" queues the job', async () => {
        const t = await setup({ f: favor({ type: 'clear_apb' }, { cost: 0 }) });
        t.on();
        const job = t.runner.nextPayphoneMission(t.phone);
        expect(job).toBeTruthy();
        expect(t.rolo.openRolodex(SPOT, job)).toBe(true);
        const node = t.dlg.dialogueNode();
        expect(node.choices.map((c) => c.label)).toEqual(['ANSWER BRIEFING', 'Favor', 'HANG UP']);
        t.cw.addApb('blitz', 6);
        t.dlg.dialogueChoose(1);
        expect(t.cw.activeApbs()).toEqual([]);
        expect(t.dlg.dlg.active).toBe(false);

        t.rolo.openRolodex(SPOT, job);
        t.dlg.dialogueChoose(0);
        expect(t.rolo.rolodex.pending).toBe(job.id);
        t.runner.updateMissions(1 / 60); // the dialogue has closed: the briefing starts
        expect(t.rolo.rolodex.pending).toBeNull();
        expect(t.sim.state.mission.active).toBe(true);
    });

    it('pages more than three entries', async () => {
        const many = Object.fromEntries(
            [1, 2, 3, 4, 5].map((n) => [`f${n}`, favor({ type: 'clear_apb' }, { title: `F${n}`, cost: 0 })])
        );
        const t = await setup(many);
        t.on();
        t.rolo.openRolodex(SPOT, null);
        expect(t.dlg.dialogueNode().choices.map((c) => c.label)).toEqual(['F1', 'F2', 'F3', 'MORE...']);
        t.dlg.dialogueChoose(3);
        expect(t.dlg.dialogueNode().choices.map((c) => c.label)).toEqual(['F4', 'F5', 'HANG UP']);
    });

    it('a booth with a job and favors waits for the player; a booth with only a job still auto-answers', async () => {
        const t = await setup({ f: favor({ type: 'clear_apb' }, { cost: 0 }) });
        const { player, mission } = t.sim.state;
        player.x = t.phone.x;
        player.y = t.phone.y;
        t.runner.updateMissions(1 / 60);
        expect(mission.active).toBe(true); // no favor unlocked: the old behaviour, untouched
        t.runner.resetMissions();
        t.on();
        t.runner.updateMissions(1 / 60);
        expect(mission.active).toBe(false); // favors unlocked: the player decides
        expect(t.runner.missionPrompt(false)).toMatch(/USE PAYPHONE/);
        expect(t.runner.storyContextAction()).toBe(true);
        expect(t.dlg.dlg.active).toBe(true);
    });
});
