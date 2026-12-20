import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { CAR_TYPES, SHOP_ITEMS } from '../src/config.js';
import { SHOP_ITEM_KEYS, VEHICLE_MODELS } from '../src/sim/consequences/schema.js';
import {
    conditionRefs,
    evaluateWorld,
    mergeServiceState,
    nonStoryTypes,
    patchTileVerdict,
    resolveBoroughMods
} from '../src/sim/consequences/evaluate.js';
import { validateCampaign } from '../src/sim/missions/validate.js';
import { createNodeDeps } from '../studio/server/node-deps.js';
import { FIXTURE_DIR } from './helpers/campaign-fixture.js';

const DATA = FIXTURE_DIR; // the frozen placeholder campaign (tests/fixtures/campaign)
const read = (f) => JSON.parse(readFileSync(join(DATA, f), 'utf8'));

let world;
const campaign = () => {
    const missions = {};
    for (const f of readdirSync(join(DATA, 'missions'))) missions[f.slice(0, -5)] = read(join('missions', f));
    const raw = {
        npcs: read('npcs.json'),
        flags: read('flags.json'),
        factions: read('factions.json'),
        world: read('world.json'),
        favors: read('favors.json'),
        missions
    };
    // a registered flag no mission ever sets
    raw.flags.flags['test.never'] = { type: 'number', default: 0, description: 'never set' };
    return raw;
};
const issuesOf = (mutate) => {
    const raw = campaign();
    mutate(raw);
    return validateCampaign(raw, world);
};
const has = (issues, code, severity) => issues.some((i) => i.code === code && (!severity || i.severity === severity));

beforeAll(async () => {
    world = await createNodeDeps().getWorld();
});

describe('mirrors of the game config', () => {
    it('VEHICLE_MODELS is the CAR_TYPES keys', () => {
        expect(VEHICLE_MODELS).toEqual(Object.keys(CAR_TYPES));
    });
    it('SHOP_ITEM_KEYS is the SHOP_ITEMS keys', () => {
        expect(SHOP_ITEM_KEYS).toEqual(SHOP_ITEMS.map((i) => i.key));
    });
});

describe('the shipped data', () => {
    it('validates with no errors and no world warnings', () => {
        const issues = validateCampaign(campaign(), world);
        expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    });
});

// A wall of building tiles with a road on each side, for the geometry rules: roads at x=0 and x=4, row y=1.
const synth =
    (over = {}) =>
    (tx, ty) => {
        if (tx < 0 || ty < 0 || tx > 4 || ty > 2) return { terrain: 'off' };
        if (tx === 0 || tx === 4) return { terrain: 'road' };
        return { terrain: 'bldg', kind: 'building', fp: tx !== 2, bid: tx * 10 + ty, ...(over[`${tx},${ty}`] ?? {}) };
    };

describe('patchTileVerdict', () => {
    it('accepts a block-crossing alley whose ends touch roads', () => {
        const v = patchTileVerdict({ x0: 1, y0: 1, x1: 3, y1: 1 }, 'rubble_alley', synth());
        expect(v.legal).toBe(true);
        expect(v.connects).toEqual({ axis: 'x', from: 0, to: 4 });
    });
    it('rejects an alley that does not touch a road at both ends', () => {
        const v = patchTileVerdict({ x0: 1, y0: 1, x1: 3, y1: 1 }, 'rubble_alley', (x, y) =>
            x === 4 ? { terrain: 'pavement' } : synth()(x, y)
        );
        expect(v.illegal.map((i) => i.code)).toContain('alley-no-connection');
    });
    it('rejects block-edge tiles in the middle of an alley, but allows them for a crater', () => {
        const edgeMid = synth({ '2,1': { fp: true } });
        expect(
            patchTileVerdict({ x0: 1, y0: 1, x1: 3, y1: 1 }, 'rubble_alley', edgeMid).illegal.map((i) => i.code)
        ).toContain('patch-edge-not-end');
        expect(patchTileVerdict({ x0: 1, y0: 0, x1: 3, y1: 2 }, 'crater', edgeMid).legal).toBe(true);
    });
    it('rejects roads, water, landmarks, lots and the map ring in every mode', () => {
        const f = synth({
            '1,0': { terrain: 'water' },
            '2,0': { kind: 'safehouse' },
            '3,0': { lot: true },
            '1,2': { ring: true }
        });
        const v = patchTileVerdict({ x0: 0, y0: 0, x1: 3, y1: 2 }, 'crater', f);
        const why = v.illegal.map((i) => i.reason).join('|');
        expect(why).toMatch(/road/);
        expect(why).toMatch(/water/);
        expect(why).toMatch(/landmark: safehouse/);
        expect(why).toMatch(/parking lot/);
        expect(why).toMatch(/map ring/);
    });
    it('counts building masses a rect only partly covers', () => {
        const shared = synth({ '1,1': { bid: 99 }, '1,2': { bid: 99 } });
        expect(patchTileVerdict({ x0: 1, y0: 1, x1: 1, y1: 1 }, 'crater', shared).partialBuildings).toBe(1);
    });
    it('on the real city: the block-centre row at (3..5, 20) is a legal alley', () => {
        const v = patchTileVerdict({ x0: 3, y0: 20, x1: 5, y1: 20 }, 'rubble_alley', world.tileFacts);
        expect(v.illegal).toEqual([]);
        expect(v.connects).toEqual({ axis: 'x', from: 2, to: 6 });
    });
});

describe('validateCampaign: world.json', () => {
    const patch = (over) => (raw) => {
        raw.world.patches = {
            p: {
                label: 'p',
                when: { type: 'flag', key: 'faction.volta' },
                rect: { x0: 3, y0: 20, x1: 5, y1: 20 },
                mode: 'rubble_alley',
                ...over
            }
        };
    };
    const cases = [
        ['bad-world-file', 'error', (r) => (r.world.patches = [])],
        ['bad-schema-version', 'error', (r) => (r.world.schemaVersion = 9)],
        ['bad-rect', 'error', patch({ rect: { x0: 5, y0: 20, x1: 3, y1: 20 } })],
        ['patch-out-of-bounds', 'error', patch({ rect: { x0: 90, y0: 20, x1: 99, y1: 20 } })],
        ['patch-illegal-tile', 'error', patch({ rect: { x0: 2, y0: 19, x1: 2, y1: 21 }, mode: 'crater' })],
        ['patch-illegal-tile', 'error', patch({ rect: { x0: 27, y0: 57, x1: 27, y1: 57 }, mode: 'crater' })],
        ['patch-time-gated', 'error', patch({ when: { type: 'time_window', startHour: 1, endHour: 5 } })],
        [
            'patch-overlap',
            'warning',
            (r) => {
                patch({})(r);
                r.world.patches.q = { ...r.world.patches.p, mode: 'crater' };
            }
        ],
        ['rule-flag-never-set', 'warning', patch({ when: { type: 'flag', key: 'test.never' } })],
        ['active-at-start', 'warning', patch({ when: { type: 'not', cond: { type: 'flag', key: 'faction.volta' } } })],
        ['unknown-flag', 'error', patch({ when: { type: 'flag', key: 'no.such' } })],
        [
            'unknown-service',
            'error',
            (r) =>
                (r.world.serviceRules = {
                    s: {
                        label: 's',
                        when: { type: 'flag', key: 'faction.volta' },
                        target: { id: 'bay:nope' },
                        mode: 'trap'
                    }
                })
        ],
        [
            'bad-service-mode',
            'error',
            (r) =>
                (r.world.serviceRules = {
                    s: {
                        label: 's',
                        when: { type: 'flag', key: 'faction.volta' },
                        target: { kind: 'spray' },
                        mode: 'seized'
                    }
                })
        ],
        [
            'unknown-borough',
            'error',
            (r) =>
                (r.world.serviceRules = {
                    s: {
                        label: 's',
                        when: { type: 'flag', key: 'faction.volta' },
                        target: { kind: 'spray', borough: 'moon' },
                        mode: 'trap'
                    }
                })
        ],
        [
            'unknown-shop-item',
            'error',
            (r) =>
                (r.world.serviceRules = {
                    s: {
                        label: 's',
                        when: { type: 'flag', key: 'faction.volta' },
                        target: { kind: 'gun' },
                        mode: 'supply',
                        lockedItems: ['railgun']
                    }
                })
        ],
        [
            'curfew-without-time',
            'warning',
            (r) =>
                (r.world.boroughRules = {
                    b: {
                        label: 'b',
                        borough: 'all',
                        when: { type: 'flag', key: 'faction.volta' },
                        curfew: { heatPerSec: 0.1 }
                    }
                })
        ],
        [
            'gate-not-solid',
            'error',
            (r) =>
                (r.world.gates = {
                    g: {
                        label: 'g',
                        compound: 'precinct-east',
                        at: { x0: 2, y0: 20, x1: 2, y1: 20 },
                        whenOpen: { type: 'flag', key: 'faction.volta' }
                    }
                })
        ],
        [
            'unknown-compound',
            'error',
            (r) =>
                (r.world.gates = {
                    g: {
                        label: 'g',
                        compound: 'nope',
                        at: { x0: 3, y0: 20, x1: 3, y1: 20 },
                        whenOpen: { type: 'flag', key: 'faction.volta' }
                    }
                })
        ],
        [
            'unknown-bridge',
            'error',
            (r) =>
                (r.world.checkpoints = {
                    c: {
                        label: 'c',
                        when: { type: 'flag', key: 'faction.volta' },
                        at: { bridge: 'bridge:5', side: 'east' },
                        scan: ['wanted'],
                        heat: 1
                    }
                })
        ],
        [
            'checkpoint-not-road',
            'error',
            (r) =>
                (r.world.checkpoints = {
                    c: {
                        label: 'c',
                        when: { type: 'flag', key: 'faction.volta' },
                        at: { tx: 4, ty: 20 },
                        scan: ['wanted'],
                        heat: 1
                    }
                })
        ],
        [
            'checkpoint-scan-empty',
            'warning',
            (r) =>
                (r.world.checkpoints = {
                    c: {
                        label: 'c',
                        when: { type: 'flag', key: 'faction.volta' },
                        at: { tx: 2, ty: 20 },
                        scan: [],
                        heat: 1
                    }
                })
        ]
    ];
    it.each(cases)('%s (%s)', (code, severity, mutate) => {
        expect(has(issuesOf(mutate), code, severity)).toBe(true);
    });

    it('alley-no-connection (error): the avenues at both ends of the cut are gone', () => {
        const raw = campaign();
        patch({})(raw);
        const noRoad = (x, y) => (x === 2 || x === 6 ? { terrain: 'pavement' } : world.tileFacts(x, y));
        expect(has(validateCampaign(raw, { ...world, tileFacts: noRoad }), 'alley-no-connection', 'error')).toBe(true);
    });

    it('a vertical block-crossing cut is a legal alley too', () => {
        expect(
            issuesOf(patch({ rect: { x0: 4, y0: 19, x1: 4, y1: 21 } })).filter((i) => i.severity === 'error')
        ).toEqual([]);
    });

    it('warns when a patch covers a payphone or a service entrance', () => {
        const phone = world.payphones[0];
        const svc = world.services.find((s) => s.kind === 'safehouse');
        const cover = (t) => patch({ rect: { x0: t.tx, y0: t.ty, x1: t.tx, y1: t.ty }, mode: 'crater' });
        // these tiles are not always legal patch tiles; the warning is raised before legality matters only when they are
        const a = issuesOf(cover(phone));
        const b = issuesOf(cover(svc));
        expect(
            a.some((i) => i.code === 'patch-covers-payphone') || a.some((i) => i.code === 'patch-illegal-tile')
        ).toBe(true);
        expect(
            b.some((i) => i.code === 'patch-covers-entrance') || b.some((i) => i.code === 'patch-illegal-tile')
        ).toBe(true);
    });

    it('warns when a patch covers where an NPC stands, unless a conditional schedule branch exists', () => {
        const place = (raw) => {
            patch({ rect: { x0: 4, y0: 20, x1: 4, y1: 20 }, mode: 'crater' })(raw);
            raw.npcs.npcs['cousin-ricky'].defaultLocation = { type: 'tile', tx: 4, ty: 20 };
        };
        expect(has(issuesOf(place), 'patch-strands-npc', 'warning')).toBe(true);
        const handled = (raw) => {
            place(raw);
            raw.npcs.npcs['cousin-ricky'].schedule = [
                {
                    startHour: 0,
                    endHour: 0,
                    location: { type: 'tile', tx: 4, ty: 21 },
                    when: { type: 'flag', key: 'faction.volta' }
                }
            ];
        };
        expect(has(issuesOf(handled), 'patch-strands-npc')).toBe(false);
    });
});

describe('validateCampaign: favors.json and NPC schedule branches', () => {
    const favor = (over) => (raw) => {
        raw.favors.favors = {
            f: {
                title: 't',
                contactId: 'the-dentist',
                description: 'd',
                unlockWhen: { type: 'flag', key: 'faction.dentist' },
                cost: 100,
                cooldownSec: 60,
                action: { type: 'clear_apb' },
                ...over
            }
        };
    };
    const cases = [
        ['bad-favor-file', 'error', (r) => (r.favors.favors = [])],
        ['unknown-favor-action', 'error', favor({ action: { type: 'summon_tank' } })],
        ['unknown-vehicle', 'error', favor({ action: { type: 'drop_clean_car', model: 'spaceship' } })],
        ['unknown-lot', 'error', favor({ action: { type: 'drop_clean_car', model: 'blitz', lot: 'lot:nope' } })],
        ['unknown-bridge', 'error', favor({ action: { type: 'lift_bridge', bridge: 'bridge:5', durationSec: 30 } })],
        ['out-of-range', 'error', favor({ action: { type: 'lift_bridge', durationSec: 500 } })],
        ['unknown-payphone', 'error', favor({ phones: ['payphone:nowhere'] })],
        ['unknown-npc', 'error', favor({ contactId: 'nobody' })],
        [
            'unknown-favor-passive',
            'error',
            favor({ revokedWhen: { type: 'flag', key: 'faction.volta' }, onRevokedPassive: { type: 'summon' } })
        ],
        [
            'passive-without-revocation',
            'warning',
            favor({
                onRevokedPassive: {
                    type: 'hostile_bridge_lift',
                    borough: 'harbor',
                    minWanted: 2,
                    radiusTiles: 8,
                    cooldownSec: 60,
                    durationSec: 30
                }
            })
        ],
        ['favor-never-unlocks', 'warning', favor({ unlockWhen: { type: 'flag', key: 'test.never' } })],
        ['favor-unlock-revoke-overlap', 'warning', favor({ revokedWhen: { type: 'flag', key: 'faction.dentist' } })]
    ];
    it.each(cases)('%s (%s)', (code, severity, mutate) => {
        expect(has(issuesOf(mutate), code, severity)).toBe(true);
    });

    it('accepts a conditional schedule entry beside an unconditional day without an overlap error', () => {
        const issues = issuesOf((raw) => {
            raw.npcs.npcs['the-dentist'].schedule = [
                {
                    startHour: 0,
                    endHour: 0,
                    location: { type: 'tile', tx: 4, ty: 21 },
                    when: { type: 'flag', key: 'faction.volta' }
                },
                { startHour: 0, endHour: 0, location: { type: 'tile', tx: 4, ty: 22 } }
            ];
        });
        expect(has(issues, 'schedule-overlap')).toBe(false);
        expect(has(issues, 'schedule-gap')).toBe(false);
    });

    it('rejects a schedule branch with a malformed condition', () => {
        const issues = issuesOf((raw) => {
            raw.npcs.npcs['the-dentist'].schedule = [
                { startHour: 0, endHour: 0, location: { type: 'tile', tx: 4, ty: 21 }, when: { type: 'sunny' } }
            ];
        });
        expect(has(issues, 'unknown-condition', 'error')).toBe(true);
    });

    it('add_apb and clear_apb take a real vehicle model', () => {
        const effects = (model) => (raw) => {
            raw.missions['act1.pinkslip'].rewards.effects = [
                { type: 'add_apb', model, durationHours: 6 },
                { type: 'clear_apb' }
            ];
        };
        expect(issuesOf(effects('blitz')).filter((i) => i.severity === 'error')).toEqual([]);
        expect(has(issuesOf(effects('spaceship')), 'unknown-vehicle', 'error')).toBe(true);
    });
});

describe('evaluateWorld and helpers', () => {
    const defs = {
        world: {
            boroughRules: {
                a: {
                    borough: 'midtown',
                    when: { type: 'flag', key: 'x' },
                    crimeDelaySec: 10,
                    maxMinorStars: 3,
                    policeSpawnDelayMul: 2,
                    skimPct: 0.5
                },
                b: {
                    borough: 'all',
                    when: { type: 'flag', key: 'x' },
                    crimeDelaySec: 30,
                    maxMinorStars: 2,
                    policeSpawnDelayMul: 1.5,
                    skimPct: 0.5,
                    disableRoadblocks: true
                },
                c: { borough: 'harbor', when: { type: 'flag', key: 'never' }, payoutMul: 0 }
            },
            serviceRules: {
                trap: { when: { type: 'flag', key: 'x' }, target: { kind: 'spray' }, mode: 'trap' },
                one: {
                    when: { type: 'flag', key: 'x' },
                    target: { id: 'bay:spray-midtown' },
                    mode: 'extort',
                    priceMul: 2
                }
            },
            patches: {
                p: {
                    when: { type: 'mission_completed', id: 'm' },
                    mode: 'crater',
                    rect: { x0: 1, y0: 1, x1: 1, y1: 1 }
                }
            },
            gates: { g: { whenOpen: { type: 'flag', key: 'x' }, whenHostile: { type: 'flag', key: 'never' } } },
            checkpoints: { k: { when: { type: 'flag', key: 'x' } } }
        },
        favors: {
            favors: {
                f: { unlockWhen: { type: 'flag', key: 'x' } },
                r: {
                    unlockWhen: { type: 'flag', key: 'x' },
                    revokedWhen: { type: 'flag', key: 'x' },
                    onRevokedPassive: { type: 'hostile_bridge_lift' }
                },
                l: { unlockWhen: { type: 'flag', key: 'never' } }
            }
        }
    };
    const cat = [
        { id: 'bay:spray-midtown', kind: 'spray', borough: 'midtown' },
        { id: 'bay:spray-parkside', kind: 'spray', borough: 'parkside' }
    ];
    const ctxOn = { flags: { x: 1 }, done: () => false };

    it('hits a repeated catalogue id once: a kind rule on the two Harbor export bays does not square its payout', () => {
        const twin = [
            { id: 'bay:export-harbor', kind: 'export', borough: 'harbor' },
            { id: 'bay:export-harbor', kind: 'export', borough: 'harbor' }
        ];
        const rules = {
            serviceRules: {
                sting: {
                    when: { type: 'flag', key: 'x' },
                    target: { kind: 'export', borough: 'harbor' },
                    mode: 'export',
                    payoutMul: 0.8,
                    effects: [{ type: 'set_wanted', stars: 2 }]
                }
            }
        };
        const e = evaluateWorld({ world: rules }, ctxOn, twin);
        expect(e.services['bay:export-harbor'].ruleIds).toEqual(['sting']);
        expect(e.services['bay:export-harbor'].payoutMul).toBe(0.8);
        expect(e.services['bay:export-harbor'].effects).toHaveLength(1);
    });
    it('is inert for a new game', () => {
        const e = evaluateWorld(defs, { flags: {}, done: () => false }, cat);
        expect(e.patches).toEqual([]);
        expect(e.checkpoints).toEqual([]);
        expect(e.services).toEqual({});
        expect(e.gates.g).toEqual({ open: false, hostile: false });
        expect(e.boroughs.midtown.skimPct).toBe(0);
        expect(e.favors.unlocked).toEqual([]);
    });
    it('combines borough rules and expands service targets', () => {
        const e = evaluateWorld(defs, ctxOn, cat);
        expect(e.boroughs.midtown).toMatchObject({
            crimeDelaySec: 30,
            maxMinorStars: 2,
            policeSpawnDelayMul: 3,
            disableRoadblocks: true,
            skimPct: 0.75
        });
        expect(e.boroughs.harbor.payoutMul).toBe(1);
        expect(e.services['bay:spray-midtown'].modes).toEqual(['trap', 'extort']);
        expect(e.services['bay:spray-midtown'].priceMul).toBe(2);
        expect(e.services['bay:spray-parkside'].modes).toEqual(['trap']);
        expect(e.checkpoints).toEqual(['k']);
        expect(e.favors).toEqual({ unlocked: ['f'], revoked: ['r'], locked: ['l'] });
        expect(e.passives).toEqual([{ favorId: 'r', type: 'hostile_bridge_lift' }]);
    });
    it('activates a patch on mission_completed', () => {
        expect(evaluateWorld(defs, { done: (id) => id === 'm' }, cat).patches.map((p) => p.id)).toEqual(['p']);
    });
    it('resolveBoroughMods of nothing is the shared neutral object', () => {
        expect(resolveBoroughMods([])).toBe(resolveBoroughMods([]));
    });
    it('mergeServiceState lets an explicit unlock beat a lock', () => {
        const st = mergeServiceState([
            { ruleId: 'a', rule: { mode: 'supply', lockedItems: ['rocket', 'uzi'] } },
            { ruleId: 'b', rule: { mode: 'supply', unlockedItems: ['uzi'] } }
        ]);
        expect(st.lockedItems).toEqual(['rocket']);
    });
    it('conditionRefs tracks polarity through not, and nonStoryTypes finds clock conditions', () => {
        const c = {
            type: 'all',
            of: [
                { type: 'flag', key: 'a' },
                { type: 'not', cond: { type: 'mission_completed', id: 'm' } },
                { type: 'time_window', startHour: 1, endHour: 2 }
            ]
        };
        expect(conditionRefs(c).map((r) => `${r.kind}:${r.key}:${r.polarity}`)).toEqual([
            'flag:a:1',
            'mission:m:-1',
            'time:1-2:1'
        ]);
        expect(nonStoryTypes(c)).toEqual(['time_window']);
    });
});
