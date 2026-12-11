import { describe, expect, it } from 'vitest';
import { MAP_SIZE, TILE } from '../src/config.js';
import { evalCondition } from '../src/sim/missions/conditions.js';
import { buildCampaign } from '../src/sim/missions/load.js';
import { mockFixtureCampaign, readFixture } from './helpers/campaign-fixture.js';
import { boot } from './harness.js';

// the frozen placeholder campaign (tests/fixtures/campaign), never src/data
mockFixtureCampaign();
const factions = readFixture('factions.json');
const flags = readFixture('flags.json');
const npcs = readFixture('npcs.json');

async function open() {
    const sim = await boot(1997, { populate: false });
    const missions = await import('../src/sim/missions/index.js');
    const stunts = await import('../src/stunts.js');
    return { sim, missions, stunts, ...sim.state };
}

// Puts the player behind the wheel of `car` at the car's own position.
function drive(player, car) {
    player.inCar = car;
    player.x = car.x;
    player.y = car.y;
    player.level = car.level ?? 0;
}

describe('tow_vehicle', () => {
    it('spawns a wrecker and a hookable armored van, and completes when the van is dragged to the yard', async () => {
        const { sim, missions, mission, player } = await open();
        expect(missions.startMission('act1.hookline')).toBe(true);
        missions.dialogueClose();
        sim.tick(1);
        const truck = mission.entities.truck;
        const van = mission.entities.van;
        expect(truck.typeKey).toBe('towtruck');
        expect(van.typeKey).toBe('armored_van');
        expect(van.towableTarget).toBe(true);
        expect(van.missionCar).toBe(true);
        expect(mission.pins).toContain(truck);
        expect(mission.pins).toContain(van);

        // Park the van right behind the hitch (no body overlap, so collision cannot shove it out of reach) and press T:
        // the real attach() path runs.
        drive(player, truck);
        truck.vx = truck.vy = 0;
        van.vx = van.vy = 0;
        van.x = truck.x - 74;
        van.y = truck.y;
        sim.state.keys.KeyT = true;
        sim.tick(2);
        expect(van.towedBy).toBe(truck);
        sim.state.keys.KeyT = false;
        sim.tick(2);
        expect(mission.stage).toBe(1); // towed into the yard: the survive_wanted stage is live
    });

    it('still refuses a plain mission car (tow.test.js contract)', async () => {
        const { sim, missions, mission, player } = await open();
        missions.startMission('act1.pinkslip');
        missions.dialogueClose();
        sim.tick(1);
        const van = sim.entities.createCar('armored_van', 800, 800, 0, 'parked');
        van.missionCar = true; // no towableTarget
        const truck = sim.entities.createCar('towtruck', 800, 830, 0, 'parked');
        sim.entities.addCar(van);
        sim.entities.addCar(truck);
        drive(player, truck);
        sim.state.keys.KeyT = true;
        sim.tick(2);
        expect(van.towedBy).toBeFalsy();
        expect(mission.targetEntity).toBeDefined();
    });
});

describe('level-aware go_to and stunt_jump (act1.skyrun)', () => {
    it('only reaches the top-deck goal when the player is actually on level 2', async () => {
        const { sim, missions, mission, player } = await open();
        missions.startMission('act1.skyrun');
        missions.dialogueClose();
        sim.tick(1);
        const bike = mission.entities.bike;
        expect(bike.typeKey).toBe('streetbike');
        drive(player, bike);
        const deck = missions.resolveSpot('garage:financial:2');
        bike.x = player.x = deck.x;
        bike.y = player.y = deck.y;
        bike.level = player.level = 0; // on the street below
        sim.tick(2);
        expect(mission.stage).toBe(1); // acquire_car done, go_to NOT done
        expect(mission.targetLevel).toBe(2);
        bike.level = player.level = 2; // climb the ramps
        sim.tick(2);
        expect(mission.stage).toBe(2);
    });

    it('completes stunt_jump only for a real deck landing inside the radius', async () => {
        const { sim, missions, stunts, mission, player } = await open();
        missions.startMission('act1.skyrun');
        missions.dialogueClose();
        sim.tick(1);
        const bike = mission.entities.bike;
        drive(player, bike);
        const deck = missions.resolveSpot('garage:financial:2');
        bike.x = deck.x;
        bike.y = deck.y;
        bike.z = player.z = 80; // standing on the top-deck surface, not hovering over it
        bike.level = player.level = 2;
        sim.tick(2);
        expect(mission.stage).toBe(2);
        const plaza = missions.resolveSpot('financial-plaza');
        // A street landing is not enough: fromDeck is required.
        stunts.lastStunt.x = plaza.x;
        stunts.lastStunt.y = plaza.y;
        stunts.lastStunt.dist = 200;
        stunts.lastStunt.fromDeck = false;
        stunts.lastStunt.at = sim.clock.simClock.now;
        sim.tick(1);
        expect(mission.stage).toBe(2);
        // The kicker landing counts.
        stunts.lastStunt.fromDeck = true;
        stunts.lastStunt.at = sim.clock.simClock.now;
        sim.tick(1);
        expect(mission.stage).toBe(3);
    });

    it('fails a timed stage when the clock runs out', async () => {
        const { sim, missions, mission } = await open();
        missions.startMission('act1.skyrun');
        missions.dialogueClose();
        sim.tick(1);
        mission.deadline = sim.clock.simClock.now - 1;
        sim.tick(2);
        expect(mission.phase).toBe('failed');
        expect(mission.active).toBe(false);
        expect(sim.state.story.retry).toEqual({ id: 'act1.skyrun', step: 'bike', path: ['bike'] });
    });
});

describe('reach_wanted / lose_wanted', () => {
    it('banks the wanted time, then completes the mission when the step has no next', async () => {
        const { sim, missions, mission, player } = await open();
        const runner = await import('../src/sim/missions/runner.js');
        missions.startMission('act1.hookline');
        missions.dialogueClose();
        sim.tick(1);
        // Skip the tow step: the tow job is covered above.
        runner.advanceStep();
        expect(mission.stage).toBe(1);
        expect(mission.stageDef.type).toBe('reach_wanted');
        player.wanted = 2;
        mission.stageHold = 11.98;
        sim.tick(2);
        expect(sim.state.story.completed).toContain('act1.hookline');
        expect(mission.active).toBe(false);
    });
});

// ======================================================================================================================
// PHASE 4: the primitives that used to be `implemented: false`
// ======================================================================================================================
const tl = (tx, ty) => ({ type: 'tile', tx, ty });
const wx = (t) => (t + 0.5) * TILE;
const fx = (id, steps, extra = {}) => ({
    schemaVersion: 1,
    id,
    title: id.toUpperCase(),
    giverId: 'mama-volta',
    unlockConditions: { type: 'mission_completed', id: 'act1.pinkslip' },
    startTrigger: { type: 'auto_chain', after: 'act1.pinkslip' },
    steps: { entry: Object.keys(steps)[0], nodes: steps },
    ...extra
});

// First open east-west run of ground (every 40 px clear for `len` px), so walkers are never boxed in by a wall.
function openRun(city, len = 900) {
    for (let ty = 8; ty < MAP_SIZE - 8; ty++) {
        for (let tx = 8; tx < MAP_SIZE - 20; tx++) {
            const x0 = tx * TILE;
            const y = (ty + 0.5) * TILE;
            let ok = true;
            for (let k = 0; k <= len && ok; k += 40) ok = !city.isSolidAt(x0 + k, y, 14);
            if (ok) return { x: x0, y };
        }
    }
    throw new Error('no open run');
}
// The tile `dx` px east of the run's start.
const at = (run, dx = 0) => tl(Math.floor((run.x + dx) / TILE), Math.floor(run.y / TILE));

// A fresh sim with fixture missions registered. `build(run)` may return the fixtures (it gets the open run, so a fixture can
// place its entities somewhere walkable; the built missions are frozen, so positions must be known up front).
async function p4(build = []) {
    const sim = await boot(1997, { populate: false });
    const run = openRun(sim.city);
    const files = typeof build === 'function' ? build(run) : build;
    const registry = await import('../src/sim/missions/registry.js');
    const missions = await import('../src/sim/missions/index.js');
    const dialogue = await import('../src/sim/missions/dialogue.js');
    const storyMod = await import('../src/sim/missions/story.js');
    const calls = await import('../src/sim/missions/calls.js');
    const spawn = await import('../src/sim/missions/spawn.js');
    const npcMod = await import('../src/sim/npcs.js');
    const { worldClock } = await import('../src/sim/worldclock.js');
    const { simClock } = await import('../src/sim/clock.js');
    const campaign = buildCampaign({
        npcs,
        flags,
        factions,
        missions: Object.fromEntries(files.map((f) => [f.id, f]))
    });
    for (const mm of campaign.missions) {
        registry.MISSIONS.push(mm);
        registry.MISSION_BY_ID.set(mm.id, mm);
    }
    for (const d of campaign.dialogues) {
        registry.DIALOGUES.push(d);
        registry.DIALOGUE_BY_ID.set(d.id, d);
    }
    worldClock.override = null;
    return {
        sim,
        run,
        registry,
        missions,
        dialogue,
        storyMod,
        calls,
        spawn,
        npcMod,
        worldClock,
        simClock,
        ...sim.state
    };
}

function begin(c, id, from = c.run) {
    c.player.x = from.x;
    c.player.y = from.y;
    expect(c.missions.startMission(id)).toBe(true);
    c.missions.dialogueClose();
    c.sim.tick(1);
}

describe('time_window (wrap-aware) and npcLocationAt', () => {
    const night = { type: 'time_window', startHour: 22, endHour: 4 };
    it('holds across midnight and never in the day', () => {
        for (const [h, want] of [
            [21.99, false],
            [22, true],
            [23.5, true],
            [0, true],
            [3.99, true],
            [4, false],
            [12, false]
        ])
            expect([h, evalCondition(night, { hour: h })]).toEqual([h, want]);
        expect(evalCondition({ type: 'time_window', startHour: 5, endHour: 5 }, { hour: 13 })).toBe(true); // whole day
        expect(evalCondition(night, {})).toBe(false); // no clock in the ctx
    });

    it('gates real unlocks on worldClock.tod()', async () => {
        const c = await p4([
            fx(
                'fx.nightjob',
                { a: { type: 'go_to', at: tl(10, 10), next: null } },
                {
                    unlockConditions: night,
                    startTrigger: { type: 'payphone', at: { type: 'landmark', id: 'payphone:midtown' } }
                }
            )
        ]);
        const open = () => c.registry.availableMissions().some((m) => m.id === 'fx.nightjob');
        for (const [h, want] of [
            [23, true],
            [2, true],
            [12, false]
        ]) {
            c.worldClock.override = h;
            expect([h, open()]).toEqual([h, want]);
        }
    });

    it('npcLocationAt follows a schedule that wraps midnight, else the default location', async () => {
        const { npcMod } = await p4();
        const home = { type: 'landmark', id: 'hub:velvet-lounge' };
        const work = tl(40, 40);
        const roster = { gus: { defaultLocation: home, schedule: [{ startHour: 22, endHour: 6, location: work }] } };
        expect(npcMod.npcLocationAt('gus', 23, roster)).toBe(work);
        expect(npcMod.npcLocationAt('gus', 5.5, roster)).toBe(work);
        expect(npcMod.npcLocationAt('gus', 6, roster)).toBe(home);
        expect(npcMod.npcLocationAt('gus', 14, roster)).toBe(home);
        expect(npcMod.npcLocationAt('nobody', 14, roster)).toBeNull();
    });

    it('a { type: "npc" } location and an npc start trigger resolve through the schedule', async () => {
        const c = await p4();
        c.worldClock.override = 9;
        expect(c.missions.resolveLocation({ type: 'npc', id: 'the-dentist' })).toEqual(
            c.missions.resolveLocation({ type: 'landmark', id: 'safehouse:sh-midtown' })
        );
        expect(c.registry.triggerLocation({ startTrigger: { type: 'npc', npcId: 'the-dentist' } })).toEqual({
            type: 'npc',
            id: 'the-dentist'
        });
    });

    it('scheduled NPCs appear near the player and move on with the clock', async () => {
        const c = await p4();
        const roster = {
            gus: {
                color: '#33aa33',
                defaultLocation: at(c.run, 600),
                schedule: [{ startHour: 8, endHour: 20, location: at(c.run, 200) }]
            }
        };
        const before = c.peds.length;
        c.player.x = c.run.x;
        c.player.y = c.run.y;
        c.worldClock.override = 10;
        c.npcMod.updateScheduledNpcs(c.player, roster);
        expect(c.peds.length).toBe(before + 1);
        const gus = c.npcMod.scheduledNpcPed('gus');
        expect(gus.missionPed).toBe(true);
        expect(Math.hypot(gus.x - wx(at(c.run, 200).tx), gus.y - wx(at(c.run, 200).ty))).toBeLessThan(TILE);
        c.worldClock.override = 23; // the schedule lapses: gus is sent to the default spot
        c.npcMod.updateScheduledNpcs(c.player, roster);
        expect(gus.route[0].x).toBeCloseTo(wx(at(c.run, 600).tx), 0);
        c.player.x = 80 * TILE; // far away: despawned
        c.player.y = 80 * TILE;
        gus.x = 5 * TILE;
        gus.y = 5 * TILE;
        c.npcMod.updateScheduledNpcs(c.player, roster);
        expect(c.npcMod.scheduledNpcPed('gus')).toBeNull();
        expect(c.peds.length).toBe(before);
    });

    it('the real roster (no schedules, e.g. the-dentist) never adds a ped, whatever the clock says', async () => {
        const c = await p4();
        c.player.x = 50 * TILE;
        c.player.y = 50 * TILE;
        const before = c.peds.length;
        for (const h of [0, 6, 12, 18]) {
            c.worldClock.override = h;
            c.npcMod.updateScheduledNpcs(c.player);
        }
        expect(c.peds.length).toBe(before);
    });
});

describe('set_wanted', () => {
    it('sets the exact star level, and 0 clears the heat cleanly', async () => {
        const c = await p4();
        c.dialogue.applyEffects([{ type: 'set_wanted', stars: 3 }]);
        expect(c.player.wanted).toBe(3);
        c.dialogue.applyEffects([{ type: 'set_wanted', stars: 1 }]);
        expect(c.player.wanted).toBe(1); // lowers as well as raises
        c.player.probation = 5;
        c.dialogue.applyEffects([{ type: 'set_wanted', stars: 0 }]);
        expect(c.player.wanted).toBe(0);
        expect(c.player.probation).toBe(0);
        c.dialogue.applyEffects([{ type: 'set_wanted', stars: 9 }]);
        expect(c.player.wanted).toBe(4); // clamped
    });
});

describe('spawn_entity, ped spawns and kill_npc', () => {
    it('step.spawn places a ped; killing it completes kill_npc, and a vehicle target still works', async () => {
        const c = await p4((run) => [
            fx('fx.kill', {
                hit: {
                    type: 'kill_npc',
                    target: 'mark',
                    spawn: { mark: { entity: 'ped', model: 'boss', at: at(run, 300), aiMode: 'stationary' } },
                    next: 'car'
                },
                car: {
                    type: 'kill_npc', // the Phase 1 behaviour: a vehicle handle resolves when it is wrecked
                    target: 'ride',
                    spawn: { ride: { entity: 'vehicle', model: 'hellcrab', at: at(run, 500) } },
                    next: null
                }
            })
        ]);
        begin(c, 'fx.kill');
        const mark = c.mission.entities.mark;
        expect(mark.missionPed).toBe(true);
        expect(mark.role).toBe('boss');
        expect(c.peds).toContain(mark);
        c.sim.tick(5);
        expect(c.mission.step).toBe('hit'); // alive: not done
        c.sim.combat.damagePed(mark, 999);
        c.sim.tick(3);
        expect(c.mission.step).toBe('car');
        expect(c.peds).not.toContain(mark); // the street loop reaped the corpse
        c.mission.entities.ride.hp = 0;
        c.sim.tick(2);
        expect(c.mission.completedCount).toBe(1);
        expect(c.peds.filter((p) => p.missionOwned)).toHaveLength(0);
    });

    it('spawn_entity effects create a ped and a vehicle that a step can target; a failure takes both back', async () => {
        const c = await p4((run) => [
            fx('fx.fxspawn', {
                go: {
                    type: 'kill_npc',
                    target: 'thug',
                    onStart: [
                        {
                            type: 'spawn_entity',
                            handle: 'thug',
                            entity: 'ped',
                            model: 'gangster',
                            at: at(run, 300),
                            aiMode: 'stationary'
                        },
                        {
                            type: 'spawn_entity',
                            handle: 'wheels',
                            entity: 'vehicle',
                            model: 'hellcrab',
                            at: at(run, 500)
                        }
                    ],
                    next: null
                }
            })
        ]);
        begin(c, 'fx.fxspawn');
        expect(c.mission.entities.thug.role).toBe('gangster');
        expect(c.mission.entities.wheels.typeKey).toBe('hellcrab');
        c.missions.failMission('TEST');
        expect(c.peds.filter((p) => p.missionOwned)).toHaveLength(0);
        expect(c.cars.filter((p) => p.missionCar)).toHaveLength(0);
    });

    it('route peds walk their route, wanderers keep to a leash, stationary peds stay put', async () => {
        const c = await p4();
        c.player.x = c.run.x;
        c.player.y = c.run.y;
        const mk = (handle, spec) => c.spawn.spawnEntity(handle, { entity: 'ped', model: 'civilian', ...spec });
        const walker = mk('w', { at: at(c.run, 100), aiMode: 'route', route: [at(c.run, 400)] });
        const wander = mk('x', { at: at(c.run, 100), aiMode: 'wander' });
        const still = mk('s', { at: at(c.run, 100), aiMode: 'stationary' });
        const sx = still.x;
        c.sim.tick(600);
        expect(walker.routeDone).toBe(true);
        expect(Math.abs(walker.x - wx(at(c.run, 400).tx))).toBeLessThan(30);
        expect(Math.hypot(wander.x - wx(at(c.run, 100).tx), wander.y - c.run.y)).toBeLessThan(260);
        expect(still.x).toBe(sx);
    });

    it('placing and running mission peds draws nothing from the simulation PRNG', async () => {
        const c = await p4();
        c.player.x = c.run.x;
        c.player.y = c.run.y;
        const before = JSON.stringify(c.sim.rng.getState());
        for (const mode of ['stationary', 'wander', 'route', 'follow'])
            c.spawn.spawnEntity(mode, { entity: 'ped', model: 'civilian', at: at(c.run, 200), aiMode: mode });
        const { updateMissionPed } = await import('../src/sim/missions/peds.js');
        for (const p of c.peds.filter((x) => x.missionOwned)) for (let i = 0; i < 120; i++) updateMissionPed(p, 1 / 60);
        expect(JSON.stringify(c.sim.rng.getState())).toBe(before);
    });
});

describe('queue_call', () => {
    const call = (extra) => ({
        type: 'queue_call',
        callerId: 'cousin-ricky',
        dialogueId: 'ring',
        trigger: { afterDistanceTiles: 6, minDelaySec: 4, ...extra }
    });
    const ring = () =>
        fx(
            'fx.callme',
            { a: { type: 'go_to', at: tl(10, 10), next: null } },
            {
                dialogues: {
                    ring: {
                        mode: 'comms',
                        entry: 'n0',
                        nodes: { n0: { speaker: 'cousin-ricky', lines: ['PSST'], completes: true } }
                    }
                }
            }
        );
    const queued = async (extra) => {
        const c = await p4([ring()]);
        c.player.x = wx(30);
        c.player.y = wx(32);
        c.calls.queueCall({ ...call(extra), dialogueId: 'fx.callme.ring' });
        return c;
    };

    it('snapshots the PLAYER tile and the clock when queued, not the caller', async () => {
        const c = await p4([ring()]);
        c.player.x = wx(30);
        c.player.y = wx(32);
        c.sim.tick(3);
        const t0 = c.simClock.now;
        c.dialogue.applyEffects([call()]); // through the effect path
        expect(c.story.pendingCalls).toHaveLength(1);
        expect(c.story.pendingCalls[0]).toMatchObject({
            callerId: 'cousin-ricky',
            dialogueId: 'ring',
            originTx: 30,
            originTy: 32,
            queuedAt: t0
        });
    });

    it('rings only once the distance, the delay and a free screen all line up', async () => {
        const c = await queued();
        c.simClock.now += 10; // the delay has passed...
        c.sim.tick(1);
        expect(c.story.pendingCalls).toHaveLength(1); // ...but the player has not moved
        c.player.x = wx(37); // 7 tiles away
        c.dialogue.openDialogue('act1.pinkslip.intro'); // a dialogue is open: wait
        c.sim.tick(2);
        expect(c.story.pendingCalls).toHaveLength(1);
        c.missions.dialogueClose();
        c.sim.tick(1);
        expect(c.story.pendingCalls).toHaveLength(0);
        expect(c.game.dialogue?.graphId).toBe('fx.callme.ring');
        expect(c.game.dialogue?.mode).toBe('comms');
    });

    it('stays queued when the delay has not elapsed, even far away', async () => {
        const c = await queued({ minDelaySec: 600 });
        c.player.x = wx(60);
        c.sim.tick(5);
        expect(c.story.pendingCalls).toHaveLength(1);
    });

    it('survives a save and load (the sim clock restarts at 0 each session)', async () => {
        const c = await p4([ring()]);
        c.player.x = wx(30);
        c.player.y = wx(32);
        c.simClock.now = 100;
        c.calls.queueCall({ ...call({ minDelaySec: 50 }), dialogueId: 'fx.callme.ring' });
        c.simClock.now = 130; // 30 s have elapsed
        const saved = JSON.parse(JSON.stringify(c.storyMod.storySave()));
        c.simClock.now = 0; // a new session
        c.storyMod.storyLoad(saved);
        const [q] = c.sim.state.story.pendingCalls;
        expect(c.simClock.now - q.queuedAt).toBeCloseTo(30, 5);
        expect(q.originTx).toBe(30);
        c.storyMod.storyLoad({ flags: {}, rep: {}, completed: [], seenNodes: {} }); // an older save has none
        expect(c.sim.state.story.pendingCalls).toEqual([]);
    });
});

describe('spawn_entity atHour (wrap-safe) and cleanup', () => {
    const lateMission = (run) =>
        fx('fx.late', {
            a: {
                type: 'wait_until_time',
                hour: 5,
                onStart: [
                    {
                        type: 'spawn_entity',
                        handle: 'late',
                        entity: 'ped',
                        model: 'civilian',
                        at: at(run, 200),
                        atHour: 2
                    }
                ],
                next: null
            }
        });

    it('waits for the hour to be crossed: started at 22:00 with atHour 2, it fires at 02:00 and not before', async () => {
        const c = await p4((run) => [lateMission(run)]);
        c.worldClock.override = 22;
        begin(c, 'fx.late');
        expect(c.mission.scheduled).toHaveLength(1);
        for (const h of [23, 23.9, 0.5, 1.9]) {
            c.worldClock.override = h;
            c.sim.tick(1);
            expect(c.mission.entities.late).toBeUndefined();
        }
        c.worldClock.override = 2.1; // crossed 02:00
        c.sim.tick(1);
        expect(c.mission.entities.late?.missionPed).toBe(true);
        expect(c.mission.scheduled).toHaveLength(0);
    });

    it('a mission that fails drops its scheduled spawns, so nothing spawns after it ends', async () => {
        const c = await p4((run) => [lateMission(run)]);
        c.worldClock.override = 22;
        begin(c, 'fx.late');
        expect(c.mission.scheduled).toHaveLength(1);
        c.missions.failMission('TEST');
        expect(c.mission.scheduled).toHaveLength(0);
        for (const h of [1.9, 2.1, 2.5]) {
            c.worldClock.override = h;
            c.sim.tick(1);
        }
        expect(c.peds.filter((p) => p.missionOwned)).toHaveLength(0);
        // a retry starts clean: one fresh pending spawn, not two
        c.worldClock.override = 22;
        c.missions.retryMission();
        c.missions.dialogueClose();
        expect(c.mission.scheduled).toHaveLength(1);
    });

    it('crossedHour is an interval test, never a naive >=', async () => {
        const { crossedHour } = await import('../src/sim/missions/conditions.js');
        expect(crossedHour(23.9, 0.1, 0)).toBe(true);
        expect(crossedHour(22, 22.1, 2)).toBe(false); // 22 >= 2 would fire immediately if it were naive
        expect(crossedHour(1.9, 2.1, 2)).toBe(true);
        expect(crossedHour(2.1, 2.2, 2)).toBe(false);
        expect(crossedHour(5, 5, 5)).toBe(false);
        expect(crossedHour(21, 3, 23)).toBe(true); // a 6 h time skip
        expect(crossedHour(21, 3, 12)).toBe(false);
    });
});

describe('the new step archetypes', () => {
    const tail = (run, extra = {}) =>
        fx('fx.tail', {
            walk: {
                type: 'follow_npc',
                target: 'quarry',
                at: at(run, 700),
                radiusPx: 80,
                maxDistPx: 300,
                graceSec: 1,
                spawn: { quarry: { entity: 'ped', model: 'civilian', at: at(run, 100), aiMode: 'route' } },
                next: null,
                ...extra
            }
        });

    it('follow_npc: completes when the ped arrives with you in the tether', async () => {
        const c = await p4((run) => [tail(run)]);
        begin(c, 'fx.tail');
        const q = c.mission.entities.quarry;
        expect(q.aiMode).toBe('route'); // the runner gave it the route to `at`
        for (let i = 0; i < 900 && c.mission.active; i++) {
            c.sim.tick(1);
            c.player.x = q.x - 120;
            c.player.y = q.y;
        }
        expect(c.mission.completedCount).toBe(1);
    });

    it('follow_npc: fails when you fall behind, or (with minDistPx) when you spook them', async () => {
        let c = await p4((run) => [tail(run)]);
        begin(c, 'fx.tail');
        c.player.x = c.run.x - 3 * TILE;
        c.sim.tick(120);
        expect(c.mission.phase).toBe('failed');
        expect(c.mission.failReason).toBe('YOU LOST THEM');
        c = await p4((run) => [tail(run, { minDistPx: 90, maxDistPx: 900 })]);
        begin(c, 'fx.tail');
        const q = c.mission.entities.quarry;
        q.aiMode = 'stationary';
        c.player.x = q.x - 30;
        c.player.y = q.y;
        c.sim.tick(120);
        expect(c.mission.failReason).toBe('YOU SPOOKED THEM');
    });

    it('follow_npc by npcId: the NPC is placed at their scheduled spot and walks to the destination', async () => {
        const c = await p4((run) => [
            fx('fx.byid', {
                walk: { type: 'follow_npc', npcId: 'the-dentist', at: at(run, 600), radiusPx: 80, next: null }
            })
        ]);
        begin(c, 'fx.byid');
        const ped = c.mission.entities.npc;
        expect(ped?.missionPed).toBe(true);
        expect(ped.route).toHaveLength(1);
    });

    const shadow = (run) =>
        fx('fx.shadow', {
            tail: {
                type: 'follow_vehicle',
                target: 'mark',
                holdSec: 2,
                maxDistPx: 300,
                graceSec: 0.5,
                spawn: { mark: { entity: 'vehicle', model: 'hellcrab', at: at(run, 400), aiMode: 'parked' } },
                next: null
            }
        });

    it('follow_vehicle: hold the tether for holdSec to finish; lose it and the step fails', async () => {
        let c = await p4((run) => [shadow(run)]);
        begin(c, 'fx.shadow', { x: c.run.x + 300, y: c.run.y });
        c.sim.tick(60);
        expect(c.mission.step).toBe('tail');
        c.sim.tick(120);
        expect(c.mission.completedCount).toBe(1);
        c = await p4((run) => [shadow(run)]);
        begin(c, 'fx.shadow', { x: c.run.x - 2 * TILE, y: c.run.y });
        c.sim.tick(60);
        expect(c.mission.failReason).toBe('YOU LOST THEM');
    });

    const escort = (run) =>
        fx('fx.escort', {
            lead: {
                type: 'escort',
                target: 'vip',
                at: at(run, 600),
                radiusPx: 150,
                spawn: { vip: { entity: 'ped', model: 'civilian', at: at(run, 0) } },
                next: null
            }
        });

    it('escort: the ped follows you to the destination', async () => {
        const c = await p4((run) => [escort(run)]);
        begin(c, 'fx.escort', { x: c.run.x + 40, y: c.run.y });
        expect(c.mission.entities.vip.aiMode).toBe('follow');
        for (let i = 0; i < 500 && c.mission.active; i++) {
            c.player.x = Math.min(c.run.x + 600, c.player.x + 4);
            c.sim.tick(1);
        }
        expect(c.mission.completedCount).toBe(1);
    });

    it('escort: the ped dying fails the job', async () => {
        const c = await p4((run) => [escort(run)]);
        begin(c, 'fx.escort', { x: c.run.x + 40, y: c.run.y });
        c.sim.combat.damagePed(c.mission.entities.vip, 999);
        c.sim.tick(3);
        expect(c.mission.failReason).toBe('YOUR ESCORT DIED');
    });

    it('pickup_item: reached on the spot, and the item is recorded', async () => {
        const c = await p4([
            fx('fx.pick', {
                grab: { type: 'pickup_item', item: 'briefcase', at: tl(40, 40), radiusPx: 60, next: null }
            })
        ]);
        begin(c, 'fx.pick');
        c.player.x = wx(40) + 300;
        c.player.y = wx(40);
        c.sim.tick(2);
        expect(c.mission.active).toBe(true);
        c.player.x = wx(40) + 20;
        c.sim.tick(2);
        expect(c.mission.completedCount).toBe(1);
    });

    it('gather_money counts cash EARNED during the step, never the wallet it started with', async () => {
        const c = await p4([fx('fx.cash', { loot: { type: 'gather_money', amount: 500, next: null } })]);
        c.player.cash = 100000; // already rich: must not auto-complete
        begin(c, 'fx.cash');
        c.sim.tick(5);
        expect(c.mission.active).toBe(true);
        c.player.cash -= 300; // spending sets you back...
        c.player.cash += 499; // ...so +499 is only +199 net
        c.sim.tick(1);
        expect(c.mission.active).toBe(true);
        c.player.cash += 301; // now +500 over where the step started
        c.sim.tick(1);
        expect(c.mission.completedCount).toBe(1);
    });

    it('clear_turf: every ped the step spawned must be dead', async () => {
        const c = await p4((run) => [
            fx('fx.turf', {
                sweep: {
                    type: 'clear_turf',
                    at: at(run, 300),
                    radiusPx: 300,
                    spawn: {
                        a: { entity: 'ped', model: 'gangster', at: at(run, 250), aiMode: 'stationary' },
                        b: { entity: 'ped', model: 'gangster', at: at(run, 350), aiMode: 'stationary' }
                    },
                    next: null
                }
            })
        ]);
        begin(c, 'fx.turf');
        c.sim.combat.damagePed(c.mission.entities.a, 999);
        c.sim.tick(3);
        expect(c.mission.active).toBe(true);
        c.sim.combat.damagePed(c.mission.entities.b, 999);
        c.sim.tick(3);
        expect(c.mission.completedCount).toBe(1);
    });

    it('survive_area: hold the zone for holdSec; stepping out resets the clock', async () => {
        const c = await p4([
            fx('fx.hold', { stay: { type: 'survive_area', at: tl(40, 40), radiusPx: 100, holdSec: 2, next: null } })
        ]);
        begin(c, 'fx.hold');
        c.player.x = wx(40);
        c.player.y = wx(40);
        c.sim.tick(60);
        c.player.x += 400;
        c.sim.tick(5);
        expect(c.mission.stageHold).toBe(0);
        c.player.x = wx(40);
        c.sim.tick(90);
        expect(c.mission.active).toBe(true);
        c.sim.tick(60);
        expect(c.mission.completedCount).toBe(1);
    });

    it('wait_until_time: done when the clock crosses the hour, wrap-safe (22:00 -> 02:00)', async () => {
        const m = fx('fx.wait', { sleep: { type: 'wait_until_time', hour: 2, next: null } });
        const c = await p4([m]);
        c.worldClock.override = 22;
        begin(c, 'fx.wait');
        for (const h of [23, 23.99, 0.5, 1.99]) {
            c.worldClock.override = h;
            c.sim.tick(1);
            expect(c.mission.active).toBe(true);
        }
        c.worldClock.override = 2.01;
        c.sim.tick(1);
        expect(c.mission.completedCount).toBe(1);
        const d = await p4([m]); // already past the hour: it waits a whole day
        d.worldClock.override = 3;
        begin(d, 'fx.wait');
        d.worldClock.override = 3.5;
        d.sim.tick(1);
        expect(d.mission.active).toBe(true);
    });

    it('answer_payphone: the booth rings; answering on foot completes it (after the call, when one is set)', async () => {
        const phone = { type: 'landmark', id: 'payphone:midtown' };
        const c = await p4([
            fx('fx.ring', { pick: { type: 'answer_payphone', at: phone, next: null } }),
            fx(
                'fx.ring2',
                { pick: { type: 'answer_payphone', at: phone, dialogue: 'call', next: null } },
                {
                    dialogues: {
                        call: {
                            mode: 'comms',
                            entry: 'n0',
                            nodes: { n0: { speaker: 'mama-volta', lines: ['YO'], completes: true } }
                        }
                    }
                }
            )
        ]);
        const booth = c.missions.resolveLocation(phone);
        begin(c, 'fx.ring', { x: booth.x + 400, y: booth.y });
        c.sim.tick(2);
        expect(c.mission.active).toBe(true);
        c.player.x = booth.x + 10;
        c.player.y = booth.y;
        c.sim.tick(2);
        expect(c.mission.completedCount).toBe(1);
        begin(c, 'fx.ring2', { x: booth.x + 10, y: booth.y });
        c.sim.tick(2);
        expect(c.game.dialogue?.graphId).toBe('fx.ring2.call');
        c.missions.dialogueAdvance();
        c.sim.tick(2);
        expect(c.mission.completedCount).toBe(2);
    });
});
