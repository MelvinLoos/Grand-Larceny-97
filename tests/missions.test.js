import { describe, expect, it } from 'vitest';
import { mockFixtureCampaign } from './helpers/campaign-fixture.js';
import { boot } from './harness.js';

mockFixtureCampaign(); // the frozen placeholder campaign (tests/fixtures/campaign), never src/data

// Boots a populated world and imports the mission modules from the same fresh module graph the sim uses.
async function open(populate = true) {
    const sim = await boot(1997, { populate });
    const missions = await import('../src/sim/missions/index.js');
    const registry = await import('../src/sim/missions/registry.js');
    const storyMod = await import('../src/sim/missions/story.js');
    return { sim, missions, registry, storyMod, state: sim.state, ...sim.state };
}

// Closes whatever graph the runner opened, then lets the runner leave the briefing phase.
function finishBriefing(sim, missions) {
    missions.dialogueClose();
    sim.tick(1);
}

describe('mission registry', () => {
    it('has unique ids, known givers and unlock conditions that only name real missions', async () => {
        const { missions, registry } = await open(false);
        const { unlockSummary } = await import('../src/sim/missions/conditions.js');
        const all = registry.missionList();
        expect(new Set(all.map((m) => m.id)).size).toBe(all.length);
        for (const m of all) {
            expect(missions.CONTACTS[m.giverId]).toBeDefined();
            const u = unlockSummary(m.unlockConditions);
            for (const id of [...u.requires, ...u.anyOf]) expect(registry.missionById(id)).toBeDefined();
        }
    });

    it('resolves every trigger and step location after buildCity()', async () => {
        const { missions, registry } = await open(false);
        for (const m of registry.missionList()) {
            const refs = [m.startTrigger.at];
            for (const s of Object.values(m.steps.nodes)) {
                refs.push(s.at, ...Object.values(s.spawn ?? {}).map((sp) => sp.at));
            }
            for (const ref of refs.filter(Boolean)) {
                expect([ref, missions.resolveLocation(ref)]).not.toEqual([ref, null]);
            }
        }
    });

    it('only offers the first mission until its requirement is completed', async () => {
        const { registry, storyMod, story } = await open(false);
        storyMod.resetStory();
        expect(registry.availableMissions().map((m) => m.id)).toEqual(['act1.pinkslip']);
        story.completed.push('act1.pinkslip');
        expect(registry.availableMissions().map((m) => m.id)).toEqual(['act1.hookline']);
    });

    it('supports anyOf / notFlags for faction branches', async () => {
        const { registry } = await open(false);
        const def = {
            unlockConditions: {
                type: 'all',
                of: [
                    {
                        type: 'any',
                        of: ['act1.pinkslip', 'act1.hookline'].map((id) => ({ type: 'mission_completed', id }))
                    },
                    { type: 'not', cond: { type: 'flag', key: 'faction.dentist' } }
                ]
            }
        };
        const done = () => false;
        expect(registry.requiresMet(def, { done, flags: {} })).toBe(false);
        expect(registry.requiresMet(def, { done: (id) => id === 'act1.hookline', flags: {} })).toBe(true);
        expect(
            registry.requiresMet(def, { done: (id) => id === 'act1.hookline', flags: { 'faction.dentist': 1 } })
        ).toBe(false);
    });
});

describe('mission runner lifecycle', () => {
    it('starts a payphone briefing and spawns + pins stage 0 before the modal opens', async () => {
        const { sim, missions, mission, game } = await open();
        const phone = sim.state.payphones.find((p) => p.label.includes('CENTRAL PARK NORTH'));
        expect(phone).toBeDefined();
        expect(missions.startMission('act1.pinkslip')).toBe(true);
        expect(mission.phase).toBe('briefing');
        expect(game.dialogue?.mode).toBe('modal');
        const car = mission.targetEntity;
        expect(car?.missionCar).toBe(true);
        expect(mission.pins).toContain(car);
        expect(car.typeKey).toBe('hellcrab');
        finishBriefing(sim, missions);
        expect(mission.phase).toBe('active');
    });

    it('a retry frees the previous target instead of stacking a second spawn', async () => {
        const { sim, missions, mission } = await open();
        expect(missions.startMission('act1.pinkslip')).toBe(true);
        const first = mission.targetEntity;
        expect(first.missionCar).toBe(true);
        expect(missions.startMission('act1.pinkslip')).toBe(true);
        expect(first.eid).toBe(0); // freed back to the pool
        expect(mission.targetEntity).not.toBe(first);
        expect(sim.state.cars.filter((c) => c.missionCar).length).toBe(1);
    });

    it('pins mission cars through a 6000 px tier scan', async () => {
        const { sim, missions, mission, player } = await open();
        missions.startMission('act1.pinkslip');
        const car = mission.targetEntity;
        player.x = car.x + 6000;
        player.y = car.y;
        sim.state.camera.x = player.x;
        sim.state.camera.y = player.y;
        sim.tick(30);
        expect(sim.state.cars.includes(car)).toBe(true);
        expect(car.eid).toBeGreaterThan(0);
    });

    it('applies briefing effects once and completes the delivery for cash', async () => {
        const { sim, missions, mission, player, story } = await open();
        missions.startMission('act1.pinkslip');
        // "HOT WHEELS" is choice 2: 1 star of heat, +$2,000
        missions.dialogueChoose(1);
        missions.dialogueAdvance(); // completes the `go` node
        expect(story.seenNodes['act1.pinkslip.intro']).toBe(1);
        expect(mission.params.heat).toBe(1);
        expect(mission.params.payout).toBe(2000);
        sim.tick(1);
        expect(mission.phase).toBe('active');
        const car = mission.targetEntity;
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        sim.tick(2);
        expect(mission.stage).toBe(1);
        const drop = missions.resolveSpot('harbor-drop');
        car.x = drop.x;
        car.y = drop.y;
        player.x = drop.x;
        player.y = drop.y;
        const cash = player.cash;
        sim.tick(2);
        expect(story.completed).toContain('act1.pinkslip');
        expect(player.cash).toBe(cash + 12000);
        expect(story.flags['faction.volta']).toBe(1);
        // the auto-chain fired: the next job is already active (or waiting on its briefing)
        expect(mission.id).toBe('act1.hookline');
    });

    it('always opens the briefing on a fresh start, even when a persisted save marks it seen', async () => {
        const { missions, mission, story } = await open();
        story.seenNodes['act1.pinkslip.intro'] = 1; // what loadStory() restores after a page reload
        missions.startMission('act1.pinkslip');
        expect(mission.phase).toBe('briefing');
        expect(missions.dlg.active).toBe(true);
        expect(missions.dlg.graphId).toBe('act1.pinkslip.intro');
    });

    it('skips a seen briefing on retry and resumes at the failed stage', async () => {
        const { sim, missions, mission, player, story } = await open();
        missions.startMission('act1.pinkslip');
        missions.dialogueChoose(0);
        missions.dialogueAdvance();
        sim.tick(1);
        const car = mission.targetEntity;
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        sim.tick(2);
        expect(mission.stage).toBe(1);
        car.hp = 0; // destroy the target: the delivery stage fails
        sim.tick(2);
        expect(mission.active).toBe(false);
        expect(story.retry).toEqual({ id: 'act1.pinkslip', step: 'deliver', path: ['steal', 'deliver'] });
        expect(missions.retryMission()).toBe(true);
        sim.tick(1);
        expect(mission.stage).toBe(1);
        expect(mission.active).toBe(true);
    });

    it('draws no RNG while a whole briefing is played', async () => {
        const { missions, sim } = await open();
        missions.startMission('act1.pinkslip'); // the spawn itself may draw; the dialogue must not
        const before = sim.rng.getState();
        missions.dialogueChoose(1);
        missions.dialogueAdvance();
        missions.dialogueAdvance();
        expect(sim.rng.getState()).toEqual(before);
    });
});

describe('fail, respawn and answer again', () => {
    // Regression: a death used to flag `phase = 'aborted'` while `mission.active` stayed true, so `updateMissions`
    // never reached the payphone loop again — the job line stuck, every booth went grey and no phone could be answered.
    it('clears a died-in mission and lets the next payphone hand the job back', async () => {
        const { sim, missions, mission, player, story } = await open();
        missions.startMission('act1.pinkslip');
        missions.dialogueClose();
        sim.tick(1);
        expect(mission.phase).toBe('active');

        sim.combat.damagePlayer(999); // WASTED! -> combat flags the mission aborted
        sim.tick(2);
        expect(mission.active).toBe(false);
        expect(mission.phase).toBe('failed');
        expect(mission.failReason).toBe('WASTED!');
        expect(story.retry).toEqual({ id: 'act1.pinkslip', step: 'steal', path: ['steal'] });

        // Respawned on foot somewhere else: answering the nearest ringing booth must start work again.
        player.deadTimer = 0;
        player.inCar = null;
        const phone = sim.state.payphones[2];
        player.x = phone.x;
        player.y = phone.y;
        sim.tick(2);
        expect(mission.active).toBe(true);
        expect(mission.targetEntity).toBeDefined();
        expect(mission.targetEntity.missionCar).toBe(true);
    });

    it('resumes the failed stage and re-spawns the car the delivery needs', async () => {
        const { sim, missions, mission, player, story } = await open();
        missions.startMission('act1.pinkslip');
        missions.dialogueClose();
        sim.tick(1);
        const car = mission.targetEntity;
        player.inCar = car;
        player.x = car.x;
        player.y = car.y;
        sim.tick(2);
        expect(mission.stage).toBe(1); // delivery stage, bound to stage 0's car
        sim.combat.damagePlayer(999);
        sim.tick(2);
        expect(mission.active).toBe(false);
        expect(story.retry).toEqual({ id: 'act1.pinkslip', step: 'deliver', path: ['steal', 'deliver'] });

        player.deadTimer = 0;
        player.inCar = null;
        const phone = sim.state.payphones[0];
        player.x = phone.x;
        player.y = phone.y;
        sim.tick(2);
        expect(mission.active).toBe(true);
        expect(mission.stage).toBe(1);
        expect(mission.entities.car).toBeDefined();
        expect(mission.entities.car.hp).toBeGreaterThan(0);
        expect(mission.targetEntity).toBe(mission.entities.car);
    });

    it('hands the available payphone job out at any booth, not just the one it names', async () => {
        const { sim, missions } = await open();
        const runner = await import('../src/sim/missions/runner.js');
        expect(missions.missionById('act1.pinkslip').startTrigger.at.id).toBe('payphone:central-park-north');
        // The park booth is the named one; the Financial Plaza booth has no job of its own but still answers.
        expect(runner.nextPayphoneMission(sim.state.payphones[0])?.id).toBe('act1.pinkslip');
        expect(runner.nextPayphoneMission(sim.state.payphones[2])?.id).toBe('act1.pinkslip');
        // With every payphone job done there is nothing to hand out, so no booth becomes answerable.
        sim.state.story.completed.push('act1.pinkslip');
        expect(runner.nextPayphoneMission(sim.state.payphones[2])).toBeNull();
    });
});
