// --- WORLD CONSEQUENCE SCHEMA (descriptor tables) ---
// Describes src/data/world.json and src/data/favors.json the way src/sim/missions/schema.js describes missions: the
// validator, the runtime, the Studio forms and the MCP `studio://schema` resource all read these tables.
// Plain data only: nothing here touches the DOM, the game state or an RNG. Field kinds are the validator's
// (see missions/schema.js) plus `vehicle` (a CAR_TYPES key) and `borough`.

export const WORLD_SCHEMA_VERSION = 1;
export const FAVORS_SCHEMA_VERSION = 1;

export const BOROUGHS = ['downtown', 'parkside', 'midtown', 'harbor'];

/** Mirror of Object.keys(CAR_TYPES) in src/config.js; tests/world-schema.test.js pins the two together. */
export const VEHICLE_MODELS = [
    'hellcrab',
    'bumbler',
    'cabbie',
    'blitz',
    'van',
    'hauler',
    'police',
    'swat_van',
    'fbi_car',
    'ambulance',
    'firetruck',
    'tank',
    'streetbike',
    'armored_van',
    'towtruck',
    'unicorn'
];

/** Mirror of the SHOP_ITEMS keys in src/config.js (pinned by the same test). */
export const SHOP_ITEM_KEYS = ['pistol', 'shotgun', 'uzi', 'molotov', 'grenade', 'flame', 'rocket', 'vest', 'bail'];

export const PATCH_MODES = ['crater', 'rubble_alley', 'construction', 'restored'];
export const PATCH_DECALS = ['scorch', 'rubble', 'tape', 'hoarding'];

export const SERVICE_KINDS = ['spray', 'bomb', 'export', 'gun', 'safehouse'];
/** Which modes make sense for which kind of service. */
export const SERVICE_MODES_BY_KIND = {
    spray: ['trap', 'extort'],
    bomb: ['supply'],
    export: ['export'],
    gun: ['supply'],
    safehouse: ['seized', 'burned']
};
export const SERVICE_MODES = ['trap', 'extort', 'supply', 'export', 'seized', 'burned'];

export const CHECKPOINT_SCANS = ['damagedVehicle', 'apbModel', 'armedOnFoot', 'wanted'];
export const FAVOR_ACTIONS_LIST = ['lift_bridge', 'drop_clean_car', 'clear_apb', 'bribe_dispatch'];
export const FAVOR_PASSIVES_LIST = ['hostile_bridge_lift'];

/**
 * Patches and gate openings change tiles the player may already stand on, and the baked map. They are evaluated when the
 * story changes, not every tick, so a condition that varies with the clock or the wallet would leave them stale.
 */
export const STORY_ONLY_CONDITIONS = ['all', 'any', 'not', 'mission_completed', 'flag', 'respect'];

const when = { kind: 'cond', req: true, hint: 'Active while this condition holds' };

export const BOROUGH_RULE_FIELDS = {
    label: { kind: 'str', req: true },
    borough: { kind: 'enum', values: [...BOROUGHS, 'all'], req: true },
    when,
    crimeDelaySec: { kind: 'num', min: 0, max: 120, unit: 's', hint: 'Grace window before a street crime adds heat' },
    maxMinorStars: { kind: 'int', min: 0, max: 5, unit: 'stars', hint: 'Cap on heat from minor crimes' },
    policeSpawnDelayMul: { kind: 'num', min: 0.25, max: 4, hint: '>1 = slower dispatch' },
    disableRoadblocks: { kind: 'bool' },
    fireResponseDelayMul: { kind: 'num', min: 0.25, max: 6, hint: 'NBFD response delay multiplier' },
    payoutMul: { kind: 'num', min: 0, max: 2, hint: 'Mission cash multiplier (missions in this borough)' },
    skimPct: { kind: 'num', min: 0, max: 0.9, hint: 'Fraction of mission cash skimmed off' },
    curfew: {
        kind: 'json',
        hint: '{ heatPerSec: 0..1, speedingPx?: px/s, offroad?: bool, armedOnFoot?: bool }; pair `when` with a time_window'
    }
};
export const CURFEW_FIELDS = {
    heatPerSec: { kind: 'num', req: true, min: 0, max: 1, unit: 'heat/s' },
    speedingPx: { kind: 'num', min: 0, unit: 'px/s' },
    offroad: { kind: 'bool' },
    armedOnFoot: { kind: 'bool' }
};

export const SERVICE_RULE_FIELDS = {
    label: { kind: 'str', req: true },
    when,
    target: { kind: 'json', req: true, hint: '{ id } of one service, or { kind, borough? } for all of a kind' },
    mode: { kind: 'enum', values: SERVICE_MODES, req: true },
    priceMul: { kind: 'num', min: 0.25, max: 5 },
    lockedItems: { kind: 'json', hint: 'Shop item keys that are not in stock' },
    unlockedItems: { kind: 'json', hint: 'Shop item keys that are in stock again (wins over lockedItems)' },
    payoutMul: { kind: 'num', min: 0, max: 3, hint: 'Export payout multiplier' },
    stingEveryN: { kind: 'int', min: 2, max: 20, hint: 'Every Nth export delivery is an undercover sting' },
    effects: { kind: 'effects', hint: 'Trap / sting payload, e.g. set_wanted' },
    bark: { kind: 'json', hint: '{ speaker: npcId | "cop", mood?, text }' }
};

export const PATCH_FIELDS = {
    label: { kind: 'str', req: true },
    when: { ...when, hint: 'Story-only: flag / mission_completed / respect (no time or money)' },
    rect: { kind: 'json', req: true, hint: '{ x0, y0, x1, y1 } tiles, inclusive, inside one city block' },
    mode: { kind: 'enum', values: PATCH_MODES, req: true },
    decals: { kind: 'json', hint: `Any of ${PATCH_DECALS.join(', ')}` }
};

export const GATE_FIELDS = {
    label: { kind: 'str', req: true },
    compound: { kind: 'str', req: true, hint: 'A compound id, e.g. precinct-east' },
    at: { kind: 'json', req: true, hint: '{ x0, y0, x1, y1 }: 1-2 tiles that are solid at baseline' },
    whenOpen: { ...when, hint: 'Story-only. While true the gate is a drive-through T_ALLEY' },
    whenHostile: { kind: 'cond', hint: 'While true the compound posts armed guards' },
    guards: { kind: 'int', min: 1, max: 4 }
};

export const CHECKPOINT_FIELDS = {
    label: { kind: 'str', req: true },
    when,
    at: { kind: 'json', req: true, hint: '{ bridge: "bridge:22", side } or { tx, ty } on a road tile' },
    scan: { kind: 'json', req: true, hint: `Any of ${CHECKPOINT_SCANS.join(', ')}` },
    heat: { kind: 'num', min: 0.25, max: 3, req: true, unit: 'heat points' },
    bark: { kind: 'str' }
};

export const FAVOR_FIELDS = {
    title: { kind: 'str', req: true },
    contactId: { kind: 'npcId', req: true },
    description: { kind: 'str', req: true },
    unlockWhen: { kind: 'cond', req: true },
    revokedWhen: { kind: 'cond' },
    cost: { kind: 'num', req: true, min: 0, max: 50000, unit: '$' },
    cooldownSec: { kind: 'num', req: true, min: 10, max: 3600, unit: 's' },
    phones: { kind: 'json', hint: 'Payphone spot ids; default = every payphone' },
    action: { kind: 'json', req: true, hint: 'See FAVOR_ACTIONS' },
    onRevokedPassive: { kind: 'json', hint: 'See FAVOR_PASSIVES; runs while revokedWhen holds' }
};

export const FAVOR_ACTIONS = {
    lift_bridge: {
        bridge: { kind: 'str', hint: '"nearest" or a bridge id such as bridge:22' },
        durationSec: { kind: 'num', req: true, min: 15, max: 90, unit: 's' }
    },
    drop_clean_car: {
        model: { kind: 'vehicle', req: true },
        lot: { kind: 'str', hint: '"nearest" or a lot id such as lot:harbor-yard' }
    },
    clear_apb: { model: { kind: 'vehicle', hint: 'Omit to clear every APB' } },
    bribe_dispatch: {
        borough: { kind: 'enum', values: [...BOROUGHS, 'all'] },
        freezeSec: { kind: 'num', min: 10, max: 180, unit: 's' },
        dropStars: { kind: 'int', min: 0, max: 2, unit: 'stars' }
    }
};

export const FAVOR_PASSIVES = {
    hostile_bridge_lift: {
        borough: { kind: 'enum', values: BOROUGHS, req: true },
        minWanted: { kind: 'int', req: true, min: 1, max: 5, unit: 'stars' },
        radiusTiles: { kind: 'num', req: true, min: 4, max: 20, unit: 'tiles' },
        cooldownSec: { kind: 'num', req: true, min: 30, max: 600, unit: 's' },
        durationSec: { kind: 'num', req: true, min: 15, max: 60, unit: 's' }
    }
};

/** The collections of world.json, in file order. */
export const WORLD_COLLECTIONS = ['boroughRules', 'serviceRules', 'patches', 'gates', 'checkpoints'];
export const WORLD_FIELDS = {
    boroughRules: BOROUGH_RULE_FIELDS,
    serviceRules: SERVICE_RULE_FIELDS,
    patches: PATCH_FIELDS,
    gates: GATE_FIELDS,
    checkpoints: CHECKPOINT_FIELDS
};
