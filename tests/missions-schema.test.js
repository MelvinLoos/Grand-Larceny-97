import { describe, expect, it } from 'vitest';
import { MAP_SIZE, TILE } from '../src/config.js';
import { evalCondition, inTimeWindow, nextTargets, routeNext, unlockSummary } from '../src/sim/missions/conditions.js';
import { buildCampaign, stepOrder } from '../src/sim/missions/load.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';
import { evalStep } from '../src/sim/missions/stages.js';
import { validateCampaign } from '../src/sim/missions/validate.js';
import { fixtureMissions, mockFixtureCampaign, readFixture } from './helpers/campaign-fixture.js';
import { boot } from './harness.js';

// the frozen placeholder campaign (tests/fixtures/campaign), never src/data
mockFixtureCampaign();
const factions = readFixture('factions.json');
const flags = readFixture('flags.json');
const npcs = readFixture('npcs.json');
const real = () =>
    structuredClone({
        npcs,
        flags,
        factions,
        missions: fixtureMissions()
    });
const WORLD = {
    spotIds: SPOT_IDS,
    portraitKeys: { bishop: ['neutral', 'angry'] },
    handlerIds: ['known'],
    mapSize: MAP_SIZE
};
const codes = (raw) => validateCampaign(raw, WORLD).map((i) => `${i.severity}:${i.code}`);

describe('conditions', () => {
    const ctx = {
        done: (id) => id === 'a',
        flags: { f: 2 },
        rep: { mama: 5 },
        cash: 100,
        hour: 23,
        params: { heat: 1 }
    };

    it('evaluates every leaf type and the all / any / not combinators', () => {
        expect(evalCondition({ type: 'mission_completed', id: 'a' }, ctx)).toBe(true);
        expect(evalCondition({ type: 'mission_completed', id: 'b' }, ctx)).toBe(false);
        expect(evalCondition({ type: 'flag', key: 'f' }, ctx)).toBe(true); // truthy
        expect(evalCondition({ type: 'flag', key: 'f', equals: 2 }, ctx)).toBe(true);
        expect(evalCondition({ type: 'flag', key: 'f', equals: 1 }, ctx)).toBe(false);
        expect(evalCondition({ type: 'flag', key: 'nope' }, ctx)).toBe(false);
        expect(evalCondition({ type: 'respect', npcId: 'mama', min: 5 }, ctx)).toBe(true);
        expect(evalCondition({ type: 'respect', npcId: 'mama', min: 6 }, ctx)).toBe(false);
        expect(evalCondition({ type: 'money', min: 100 }, ctx)).toBe(true);
        expect(evalCondition({ type: 'money', min: 101 }, ctx)).toBe(false);
        expect(evalCondition({ type: 'mission_param', key: 'heat', equals: 1 }, ctx)).toBe(true);
        expect(evalCondition({ type: 'mission_param', key: 'heat', min: 2 }, ctx)).toBe(false);
        expect(evalCondition({ type: 'all', of: [] }, ctx)).toBe(true);
        expect(evalCondition({ type: 'any', of: [] }, ctx)).toBe(false);
        expect(evalCondition({ type: 'not', cond: { type: 'flag', key: 'nope' } }, ctx)).toBe(true);
        expect(evalCondition(undefined, ctx)).toBe(true);
    });

    it('time_window wraps midnight, and start === end means the whole day', () => {
        // night only: 22 -> 4
        for (const [h, want] of [
            [21.9, false],
            [22, true],
            [23.5, true],
            [0, true],
            [3.99, true],
            [4, false],
            [12, false]
        ]) {
            expect([h, inTimeWindow(h, 22, 4)]).toEqual([h, want]);
        }
        // plain day window: 9 -> 17
        for (const [h, want] of [
            [8.99, false],
            [9, true],
            [16.99, true],
            [17, false]
        ]) {
            expect([h, inTimeWindow(h, 9, 17)]).toEqual([h, want]);
        }
        expect(inTimeWindow(13, 6, 6)).toBe(true);
        expect(inTimeWindow(25, 22, 4)).toBe(true); // 25 -> 01:00
        expect(evalCondition({ type: 'time_window', startHour: 22, endHour: 4 }, { hour: 23 })).toBe(true);
        expect(evalCondition({ type: 'time_window', startHour: 22, endHour: 4 }, {})).toBe(false); // no clock, no window
    });

    it('routes edges first-match-wins and flattens unlock conditions', () => {
        expect(routeNext('x', {})).toBe('x');
        expect(routeNext(null, {})).toBeNull();
        const edges = [{ to: 'night', when: { type: 'time_window', startHour: 22, endHour: 4 } }, { to: 'day' }];
        expect(routeNext(edges, { hour: 23 })).toBe('night');
        expect(routeNext(edges, { hour: 12 })).toBe('day');
        expect(nextTargets(edges)).toEqual(['night', 'day']);
        const u = unlockSummary({
            type: 'all',
            of: [
                { type: 'mission_completed', id: 'a' },
                { type: 'any', of: [{ type: 'mission_completed', id: 'b' }] },
                { type: 'not', cond: { type: 'flag', key: 'k' } }
            ]
        });
        expect(u).toMatchObject({ requires: ['a'], anyOf: ['b'], notFlags: ['k'] });
    });
});

describe('campaign loader', () => {
    it('is deterministic, freezes its output and never touches the input', () => {
        const raw = real();
        const before = JSON.stringify(raw);
        const a = buildCampaign(raw);
        const b = buildCampaign(real());
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
        expect(JSON.stringify(raw)).toBe(before);
        expect(Object.isFrozen(a.missions[0].steps.nodes)).toBe(true);
        expect(Object.isFrozen(raw.missions['act1.pinkslip'])).toBe(false);
    });

    it('orders missions by unlock dependency, flattens dialogues to global ids and strips ui', () => {
        const raw = real();
        raw.missions['act1.pinkslip'].ui = { x: 1, y: 2 };
        raw.missions['act1.pinkslip'].steps.nodes.steal.ui = { x: 3, y: 4 };
        const c = buildCampaign(raw);
        expect(c.missions.map((m) => m.id)).toEqual(['act1.pinkslip', 'act1.hookline', 'act1.skyrun']);
        expect(c.dialogues.map((d) => d.id)).toContain('act1.pinkslip.intro');
        expect(c.missions[0].briefing).toBe('act1.pinkslip.intro');
        expect(JSON.stringify(c)).not.toContain('"ui"');
        expect(c.dialogues[0].nodes.open.id).toBe('open');
        expect(stepOrder(c.missions[2])).toEqual(['bike', 'deck', 'jump', 'lose_heat']);
    });
});

describe('validator', () => {
    it('accepts the shipped campaign with no errors', () => {
        expect(validateCampaign(real(), WORLD).filter((i) => i.severity === 'error')).toEqual([]);
    });

    const m = (r, id = 'act1.pinkslip') => r.missions[id];
    const CASES = [
        [
            'a bare step radius (pixels vs tiles must be explicit)',
            (r) => (m(r).steps.nodes.deliver.radius = 95),
            'error:bare-radius'
        ],
        ['a bare location radius', (r) => (m(r).steps.nodes.deliver.at.radius = 1), 'error:bare-radius'],
        [
            'a tile outside the 96x96 map',
            (r) => (m(r).steps.nodes.deliver.at = { type: 'tile', tx: 96, ty: 0 }),
            'error:tile-out-of-bounds'
        ],
        [
            'an inverted rect',
            (r) => (m(r).steps.nodes.deliver.at = { type: 'rect', x0: 9, y0: 1, x1: 2, y1: 5 }),
            'error:bad-rect'
        ],
        ['an unknown landmark', (r) => (m(r).steps.nodes.deliver.at.id = 'nowhere'), 'error:unknown-landmark'],
        ['an unknown flag key', (r) => (m(r).rewards.effects[0].key = 'faction.typo'), 'error:unknown-flag'],
        ['an unknown speaker', (r) => (m(r).dialogues.intro.nodes.open.speaker = 'ghost'), 'error:unknown-npc'],
        ['an unknown giver', (r) => (m(r).giverId = 'ghost'), 'error:unknown-npc'],
        ['an unknown next step', (r) => (m(r).steps.nodes.steal.next = 'missing'), 'error:unknown-step'],
        ['an unreachable step', (r) => (m(r).steps.nodes.orphan = { type: 'lose_wanted' }), 'error:unreachable-step'],
        ['a step cycle', (r) => (m(r).steps.nodes.deliver.next = 'steal'), 'error:step-cycle'],
        [
            'a removed dialogue goto',
            (r) => (m(r).dialogues.intro.nodes.open.choices[2].goto = 'tip'),
            'error:goto-removed'
        ],
        [
            'an unreachable dialogue node',
            (r) => (m(r).dialogues.intro.nodes.lonely = { speaker: 'mama-volta', lines: ['x'] }),
            'error:unreachable-node'
        ],
        [
            'a conditional edge list with no default',
            (r) => (m(r).steps.nodes.steal.next = [{ to: 'deliver', when: { type: 'money', min: 1 } }]),
            'error:edges-no-default'
        ],
        [
            'an hour outside 0..23',
            (r) => m(r).unlockConditions.of.push({ type: 'time_window', startHour: 24, endHour: 3 }),
            'error:bad-hour'
        ],
        [
            'an unknown custom handler',
            (r) => (m(r).steps.nodes.deliver = { type: 'custom', handlerId: 'nope', next: null }),
            'error:unknown-handler'
        ],
        [
            'an unlock cycle',
            (r) => m(r).unlockConditions.of.push({ type: 'mission_completed', id: 'act1.hookline' }),
            'error:unlock-cycle'
        ],
        ['a file name that differs from the id', (r) => (m(r).id = 'act1.other'), 'error:id-mismatch'],
        ['a missing schemaVersion', (r) => delete m(r).schemaVersion, 'error:bad-schema-version'],
        [
            'more than four choices',
            (r) =>
                (m(r).dialogues.intro.nodes.open.choices = [1, 2, 3, 4, 5].map((n) => ({
                    id: `c${n}`,
                    label: 'X',
                    next: 'go'
                }))),
            'error:too-many-choices'
        ],
        ['an unknown portrait key', (r) => (r.npcs.npcs['mama-volta'].portrait = 'nobody'), 'error:unknown-portrait'],
        [
            'overlapping NPC schedules',
            (r) =>
                (r.npcs.npcs['the-dentist'].schedule = [
                    { startHour: 0, endHour: 12, location: r.npcs.npcs['the-dentist'].defaultLocation, activity: 'a' },
                    { startHour: 6, endHour: 18, location: r.npcs.npcs['the-dentist'].defaultLocation, activity: 'b' }
                ]),
            'error:schedule-overlap'
        ],
        [
            'a schedule gap',
            (r) =>
                (r.npcs.npcs['the-dentist'].schedule = [
                    {
                        startHour: 9,
                        endHour: 21,
                        location: r.npcs.npcs['the-dentist'].defaultLocation,
                        activity: 'work'
                    }
                ]),
            'warning:schedule-gap'
        ],
        [
            'an onFail on a step that is not optional',
            (r) => (m(r).steps.nodes.steal.onFail = 'deliver'),
            'warning:onfail-not-optional'
        ]
    ];
    for (const [name, mutate, code] of CASES) {
        it(`flags ${name}`, () => {
            const raw = real();
            mutate(raw);
            expect(codes(raw)).toContain(code);
        });
    }

    // Every archetype is implemented now; the `implemented` flag is still the mechanism for the next one, so exercise it.
    it('rejects a not-yet-implemented step in a live mission, but lets a draft use it', async () => {
        const { STEP_ARCHETYPES } = await import('../src/sim/missions/schema.js');
        STEP_ARCHETYPES.escort.implemented = false;
        try {
            const raw = real();
            raw.missions['act1.pinkslip'].steps.nodes.deliver.type = 'escort';
            expect(codes(raw)).toContain('error:unimplemented-step');
            raw.missions['act1.pinkslip'].status = 'draft';
            expect(codes(raw)).not.toContain('error:unimplemented-step');
            raw.missions['act1.pinkslip'].steps.nodes.deliver.at.id = 'nowhere';
            expect(codes(raw)).toContain('error:unknown-landmark');
        } finally {
            STEP_ARCHETYPES.escort.implemented = true;
        }
    });

    it('has no unimplemented primitive left (Phase 4 shipped them all)', async () => {
        const s = await import('../src/sim/missions/schema.js');
        for (const table of [s.STEP_ARCHETYPES, s.EFFECT_TYPES, s.CONDITION_TYPES, s.LOCATION_TYPES])
            for (const [name, d] of Object.entries(table)) expect([name, d.implemented]).toEqual([name, true]);
    });

    it('points every issue at a JSON pointer inside the campaign', () => {
        const raw = real();
        raw.missions['act1.pinkslip'].steps.nodes.deliver.at.id = 'nowhere';
        const hit = validateCampaign(raw, WORLD).find((i) => i.code === 'unknown-landmark');
        expect(hit.path).toBe('/missions/act1.pinkslip/steps/nodes/deliver/at/id');
    });
});

describe('step modifiers (pure evaluator)', () => {
    const api = (player) => ({
        player,
        mission: {},
        now: 0,
        dt: 1,
        loc: (ref) => ({ x: ref.tx * TILE, y: ref.ty * TILE, level: 0 }),
        entity: () => null,
        fail: () => {}
    });
    const step = { type: 'go_to', at: { type: 'tile', tx: 5, ty: 5 }, radiusPx: 50 };

    it('radiusPx is a pixel distance', () => {
        const near = { x: 5 * TILE + 49, y: 5 * TILE, inCar: null };
        const far = { x: 5 * TILE + 51, y: 5 * TILE, inCar: null };
        expect(evalStep(step, api(near))).toBe(true);
        expect(evalStep(step, api(far))).toBe(false);
    });

    it('requiredVehicle gates completion: any, none, or a model', () => {
        const foot = { x: 5 * TILE, y: 5 * TILE, inCar: null };
        const bike = { ...foot, inCar: { typeKey: 'streetbike' } };
        expect(evalStep({ ...step, requiredVehicle: 'any' }, api(foot))).toBe(false);
        expect(evalStep({ ...step, requiredVehicle: 'any' }, api(bike))).toBe(true);
        expect(evalStep({ ...step, requiredVehicle: 'none' }, api(bike))).toBe(false);
        expect(evalStep({ ...step, requiredVehicle: 'none' }, api(foot))).toBe(true);
        expect(evalStep({ ...step, requiredVehicle: 'streetbike' }, api(bike))).toBe(true);
        expect(evalStep({ ...step, requiredVehicle: 'sedan' }, api(bike))).toBe(false);
    });
});

describe('locations', () => {
    it('resolves tile, rect and npc refs to world pixels', async () => {
        await boot(1997, { populate: false });
        await import('../src/sim/npcs.js'); // registers the npc lookup
        const { resolveLocation } = await import('../src/sim/missions/spots.js');
        expect(resolveLocation({ type: 'tile', tx: 4, ty: 6 })).toMatchObject({ x: 4.5 * TILE, y: 6.5 * TILE });
        expect(resolveLocation({ type: 'rect', x0: 2, y0: 2, x1: 3, y1: 5 })).toMatchObject({
            x: 3 * TILE,
            y: 4 * TILE
        });
        expect(resolveLocation({ type: 'landmark', id: 'harbor-drop' })).not.toBeNull();
        expect(resolveLocation({ type: 'npc', id: 'the-dentist' })).toEqual(
            resolveLocation({ type: 'landmark', id: 'safehouse:sh-midtown' })
        ); // no schedule: the default location
        expect(resolveLocation({ type: 'npc', id: 'nobody' })).toBeNull();
        expect(resolveLocation(null)).toBeNull();
    });
});

// ---- runtime: fixture missions registered into a freshly booted sim ----------------------------------------------
const tile = (tx, ty) => ({ type: 'tile', tx, ty });
const fixture = (id, extra) => ({
    schemaVersion: 1,
    id,
    title: id.toUpperCase(),
    giverId: 'mama-volta',
    unlockConditions: { type: 'mission_completed', id: 'act1.pinkslip' },
    startTrigger: { type: 'auto_chain', after: 'act1.pinkslip' },
    ...extra
});

async function openWith(files) {
    const sim = await boot(1997, { populate: false });
    const registry = await import('../src/sim/missions/registry.js');
    const missions = await import('../src/sim/missions/index.js');
    const runner = await import('../src/sim/missions/runner.js');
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
    return { sim, registry, missions, runner, ...sim.state };
}

describe('runner: step graph', () => {
    it('resolves a conditional entry after the briefing, from what the briefing choice set', async () => {
        const fork = fixture('fx.fork', {
            briefing: 'intro',
            steps: {
                entry: [{ to: 'night', when: { type: 'mission_param', key: 'heat', equals: 1 } }, { to: 'day' }],
                nodes: {
                    day: { type: 'go_to', at: tile(10, 10), objective: 'DAY ROUTE', next: null },
                    night: { type: 'go_to', at: tile(20, 20), objective: 'NIGHT ROUTE', next: null }
                }
            },
            dialogues: {
                intro: {
                    entry: 'a',
                    nodes: {
                        a: {
                            speaker: 'mama-volta',
                            lines: ['PICK'],
                            choices: [
                                {
                                    id: 'q',
                                    label: 'QUIET',
                                    effects: [{ type: 'mission_param', key: 'heat', value: 1 }],
                                    next: 'z'
                                },
                                { id: 'l', label: 'LOUD', next: 'z' }
                            ]
                        },
                        z: { speaker: 'mama-volta', lines: ['GO'], completes: true }
                    }
                }
            }
        });
        for (const [choice, want] of [
            [0, 'night'],
            [1, 'day']
        ]) {
            const { sim, missions, mission } = await openWith([fork]);
            missions.startMission('fx.fork');
            expect(mission.phase).toBe('briefing');
            expect(mission.stageDef).toBeNull(); // nothing is prepared until the choices are in
            missions.dialogueChoose(choice);
            missions.dialogueAdvance();
            sim.tick(1);
            expect(mission.step).toBe(want);
            expect(mission.objective).toBe(`${want.toUpperCase()} ROUTE`);
            expect(mission.path).toEqual([want]);
        }
    });

    it('an optional step that times out follows onFail, or next when there is no onFail', async () => {
        const base = (onFail) =>
            fixture(onFail ? 'fx.opt' : 'fx.skip', {
                steps: {
                    entry: 'bonus',
                    nodes: {
                        bonus: {
                            type: 'go_to',
                            at: tile(10, 10),
                            optional: true,
                            timerSec: 5,
                            next: 'finish',
                            ...(onFail && { onFail })
                        },
                        consolation: { type: 'go_to', at: tile(12, 12), next: null },
                        finish: { type: 'go_to', at: tile(14, 14), next: null }
                    }
                }
            });
        const { sim, missions, mission } = await openWith([base('consolation'), base(null)]);
        for (const [id, want] of [
            ['fx.opt', 'consolation'],
            ['fx.skip', 'finish']
        ]) {
            missions.startMission(id);
            expect(mission.phase).toBe('active');
            mission.deadline = sim.clock.simClock.now - 1;
            sim.tick(2);
            expect(mission.active).toBe(true);
            expect(mission.step).toBe(want);
            expect(mission.path).toEqual(['bonus', want]);
        }
    });

    it('a step that is not optional fails the mission on timeout, and maxWanted / minHealthPct fail it too', async () => {
        const f = (id, mods) =>
            fixture(id, {
                steps: { entry: 'a', nodes: { a: { type: 'go_to', at: tile(10, 10), next: null, ...mods } } }
            });
        const { sim, missions, mission, player, story } = await openWith([
            f('fx.t', { timerSec: 5 }),
            f('fx.w', { maxWanted: 1 }),
            f('fx.h', { minHealthPct: 50 })
        ]);
        missions.startMission('fx.t');
        mission.deadline = sim.clock.simClock.now - 1;
        sim.tick(2);
        expect([mission.phase, mission.failReason]).toEqual(['failed', 'TIME UP']);
        expect(story.retry).toEqual({ id: 'fx.t', step: 'a', path: ['a'] });

        missions.startMission('fx.w');
        player.wanted = 2;
        sim.tick(1);
        expect([mission.phase, mission.failReason]).toEqual(['failed', 'TOO MUCH HEAT']);

        missions.startMission('fx.h');
        player.hp = 10;
        sim.tick(1);
        expect([mission.phase, mission.failReason]).toEqual(['failed', 'TOO BADLY HURT']);
    });

    it('runs a custom handler: start once, update every tick, done advances', async () => {
        const { sim, missions, mission, story } = await openWith([
            fixture('fx.custom', {
                steps: { entry: 'set', nodes: { set: { type: 'custom', handlerId: 'fx', next: null } } }
            })
        ]);
        const { HANDLERS } = await import('../src/sim/missions/handlers/index.js');
        let started = 0;
        let updates = 0;
        HANDLERS.fx = { start: () => started++, update: () => (++updates >= 3 ? 'done' : null) };
        missions.startMission('fx.custom');
        sim.tick(2);
        expect([started, updates, mission.active]).toEqual([1, 2, true]);
        sim.tick(1);
        expect(story.completed).toContain('fx.custom');
    });

    it('applies reward effects: set_flag and add_money join the payout', async () => {
        const { sim, missions, player, story } = await openWith([
            fixture('fx.pay', {
                rewards: {
                    cash: 100,
                    effects: [
                        { type: 'set_flag', key: 'faction.volta', value: 1 },
                        { type: 'add_money', amount: 50 }
                    ]
                },
                steps: { entry: 'a', nodes: { a: { type: 'lose_wanted', next: null } } }
            })
        ]);
        const before = player.cash;
        missions.startMission('fx.pay');
        sim.tick(2);
        expect(story.flags['faction.volta']).toBe(1);
        expect(player.cash - before).toBe(150);
    });
});

describe('time-gated content', () => {
    it('hides a time-gated dialogue choice and keeps the visible indexes consistent', async () => {
        const gated = fixture('fx.gate', {
            briefing: 'intro',
            steps: { entry: 'a', nodes: { a: { type: 'lose_wanted', next: null } } },
            dialogues: {
                intro: {
                    entry: 'a',
                    nodes: {
                        a: {
                            speaker: 'mama-volta',
                            lines: ['HI'],
                            choices: [
                                {
                                    id: 'n',
                                    label: 'NIGHT ONLY',
                                    when: { type: 'time_window', startHour: 22, endHour: 4 },
                                    next: 'night'
                                },
                                { id: 'a', label: 'ANYTIME', next: 'any' }
                            ]
                        },
                        night: { speaker: 'mama-volta', lines: ['NIGHT'], completes: true },
                        any: { speaker: 'mama-volta', lines: ['ANY'], completes: true }
                    }
                }
            }
        });
        const { missions } = await openWith([gated]);
        const { worldClock } = await import('../src/sim/worldclock.js');
        worldClock.override = 12;
        missions.startMission('fx.gate');
        expect(missions.dialogueNode().choices.map((c) => c.id)).toEqual(['a']);
        missions.dialogueChoose(0);
        expect(missions.dialogueNode().id).toBe('any');
        missions.dialogueClose();

        worldClock.override = 23;
        missions.startMission('fx.gate');
        expect(missions.dialogueNode().choices.map((c) => c.id)).toEqual(['n', 'a']);
        missions.dialogueChoose(0);
        expect(missions.dialogueNode().id).toBe('night');
        worldClock.override = null;
    });

    it('hides a night-only mission from availableMissions in the daytime', async () => {
        const night = fixture('fx.night', {
            unlockConditions: { type: 'time_window', startHour: 22, endHour: 4 },
            startTrigger: { type: 'payphone', at: { type: 'landmark', id: 'payphone:harbor-yard' } },
            steps: { entry: 'a', nodes: { a: { type: 'lose_wanted', next: null } } }
        });
        const { registry, storyMod } = await openWith([night]).then(async (o) => ({
            ...o,
            storyMod: await import('../src/sim/missions/story.js')
        }));
        const { worldClock } = await import('../src/sim/worldclock.js');
        storyMod.resetStory();
        worldClock.override = 12;
        expect(registry.availableMissions().map((m) => m.id)).not.toContain('fx.night');
        worldClock.override = 23;
        expect(registry.availableMissions().map((m) => m.id)).toContain('fx.night');
        worldClock.override = null;
    });
});

describe('story save', () => {
    it('defaults pendingCalls to [] when loading a save that predates it', async () => {
        const { missions, story } = await openWith([]);
        const old = { v: 1, flags: { 'faction.volta': 1 }, rep: {}, completed: ['act1.pinkslip'], seenNodes: {} };
        expect(missions.storyLoad(old)).toBe(true);
        expect(story.pendingCalls).toEqual([]);
        expect(missions.storySave().pendingCalls).toEqual([]);
        expect(story.flags['faction.volta']).toBe(1);
    });
});
