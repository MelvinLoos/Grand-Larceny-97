// --- MISSION DATA SCHEMA (descriptor tables) ---
// The narrative data is pure JSON (src/data/**). This file is the single description of what that JSON may contain:
//   - the validator (validate.js) checks every field against these tables,
//   - the loader (load.js) fills the defaults named here,
//   - the runner/stages dispatch on the same type names,
//   - the Mission Studio (Phase 2) generates its inspector forms from them.
// Plain data only: nothing here touches the DOM, the game state or an RNG.
//
// Units: step thresholds are pixels and are named so (`radiusPx`, `minDistPx`); `LocationRef.radiusTiles` is tiles.
// A bare `radius` is rejected by the validator so the two can never be mixed up.

export const SCHEMA_VERSION = 1;

/** Presentation modes for a dialogue graph. `modal` pauses the sim; `comms` never does. */
export const DIALOGUE_MODES = ['modal', 'comms'];

/** Portrait moods every contact can show (a missing PNG falls back to the procedural bust). */
export const MOODS = ['neutral', 'smirk', 'angry', 'panicked'];

/** Marker colours the nav arrow / ring understand (see src/render.js and src/render/pixi.js). */
export const MARKERS = ['goto', 'kill', 'phone'];

export const MISSION_STATUS = ['live', 'draft'];
export const START_TRIGGERS = ['payphone', 'auto_chain', 'npc'];
export const ENTITY_KINDS = ['vehicle'];

/** LocationRef variants. `implemented: false` = the runtime cannot resolve it yet, so a live mission may not use it. */
export const LOCATION_TYPES = {
    landmark: { implemented: true },
    tile: { implemented: true },
    rect: { implemented: true },
    npc: { implemented: false } // resolves through the NPC schedule (Phase 4)
};

// Field kinds understood by the validator:
//   str num int bool hour           primitives (`hour` = integer 0..23)
//   enum                            needs `values`
//   loc                             a LocationRef
//   cond                            a Condition tree
//   effects                         an Effect[]
//   npcId flagKey missionId         references checked against the registries
//   dialogueKey                     a key of this mission's `dialogues`
//   handle                          an entity handle (key of the step's `spawn` map)
//   json                            free-form object (checked by dedicated code)

/** Conditions. `all`/`any`/`not` compose; the rest are leaves. Evaluated by conditions.js. */
export const CONDITION_TYPES = {
    all: { implemented: true, fields: { of: { kind: 'cond[]', req: true } } },
    any: { implemented: true, fields: { of: { kind: 'cond[]', req: true } } },
    not: { implemented: true, fields: { cond: { kind: 'cond', req: true } } },
    mission_completed: { implemented: true, fields: { id: { kind: 'missionId', req: true } } },
    flag: { implemented: true, fields: { key: { kind: 'flagKey', req: true }, equals: { kind: 'num' } } },
    respect: { implemented: true, fields: { npcId: { kind: 'npcId', req: true }, min: { kind: 'num', req: true } } },
    money: { implemented: true, fields: { min: { kind: 'num', req: true } } },
    // start > end wraps midnight (22 -> 4 = night only); start === end = the whole day.
    time_window: {
        implemented: true,
        fields: {
            startHour: { kind: 'hour', req: true, unit: 'h', hint: '0-23; start > end wraps midnight' },
            endHour: { kind: 'hour', req: true, unit: 'h' }
        }
    },
    // A knob a briefing choice set on the active mission (mission_param effect): `equals` or `min`.
    mission_param: {
        implemented: true,
        fields: { key: { kind: 'str', req: true }, equals: { kind: 'num' }, min: { kind: 'num' } }
    }
};

/** `mission_param` keys the runtime understands. */
export const MISSION_PARAM_KEYS = ['heat', 'payout'];

/** Effects a dialogue choice, a step's `onStart` or a mission reward may apply (dialogue.js `applyEffects`). */
export const EFFECT_TYPES = {
    set_flag: { implemented: true, fields: { key: { kind: 'flagKey', req: true }, value: { kind: 'num' } } },
    // In a mission this adds to the payout (the old `reward` effect).
    add_money: { implemented: true, fields: { amount: { kind: 'num', req: true } } },
    add_respect: {
        implemented: true,
        fields: { npcId: { kind: 'npcId', req: true }, amount: { kind: 'num', req: true } }
    },
    // Heat points through addCrime (the old `heat` effect). `scale` multiplies by the mission's `heat` param.
    add_wanted: {
        implemented: true,
        fields: {
            amount: {
                kind: 'num',
                req: true,
                unit: 'heat points',
                hint: 'Heat points added through addCrime, NOT stars'
            },
            source: { kind: 'str' },
            scale: { kind: 'bool', hint: 'Multiply by the mission heat knob' }
        }
    },
    set_wanted: {
        implemented: false,
        fields: { stars: { kind: 'int', req: true, min: 0, max: 4, unit: 'stars', hint: 'Wanted stars, 0-4' } }
    },
    spawn_entity: {
        implemented: false, // Phase 4 (adds `atHour`)
        fields: {
            handle: { kind: 'str', req: true },
            entity: { kind: 'enum', values: ENTITY_KINDS, req: true },
            model: { kind: 'str', req: true },
            at: { kind: 'loc', req: true },
            color: { kind: 'str' },
            atHour: { kind: 'hour' }
        }
    },
    queue_call: {
        implemented: false, // Phase 4. `afterDistanceTiles` is measured from the player's tile snapped when queued.
        fields: {
            callerId: { kind: 'npcId', req: true },
            dialogueId: { kind: 'str', req: true },
            trigger: { kind: 'json', req: true }
        }
    },
    banner: {
        implemented: true,
        fields: {
            title: { kind: 'str', req: true },
            sub: { kind: 'str' },
            color: { kind: 'str' },
            variant: { kind: 'str' }
        }
    },
    pager: { implemented: true, fields: { text: { kind: 'str', req: true } } },
    bark: {
        implemented: true,
        fields: {
            speaker: { kind: 'npcId', req: true },
            mood: { kind: 'enum', values: MOODS },
            text: { kind: 'str', req: true }
        }
    },
    map_tip: { implemented: true, fields: { at: { kind: 'loc', req: true } } },
    mission_param: {
        implemented: true,
        fields: {
            key: { kind: 'enum', values: MISSION_PARAM_KEYS, req: true },
            value: { kind: 'num' },
            delta: { kind: 'num' }
        }
    },
    set_objective: { implemented: true, fields: { text: { kind: 'str', req: true } } }
};

/** Fields every step may carry, whatever its archetype. */
export const STEP_COMMON_FIELDS = {
    objective: { kind: 'str' },
    marker: { kind: 'enum', values: MARKERS },
    target: { kind: 'handle' }, // the entity the marker follows / the step evaluates (default per archetype)
    spawn: { kind: 'json' }, // handle -> { entity, model, at, color?, towable?, angle?, aiMode? }
    onStart: { kind: 'effects' },
    next: { kind: 'json' }, // stepId | [{ to, when? }] | null  (null = the mission is complete)
    onFail: { kind: 'json' }, // stepId | null; only followed when the step is `optional`
    failIf: { kind: 'json' } // { targetDestroyed?: true }
};

/** Reusable modifiers, valid on any step (the runner applies them generically). */
export const STEP_MODIFIERS = {
    timerSec: { kind: 'num', min: 0, unit: 'sec', hint: 'Time limit for this step, in seconds (0 = untimed)' },
    minHealthPct: { kind: 'num', min: 0, max: 100, unit: '%', hint: 'Player health percent' }, // the step fails when player health drops below this
    maxWanted: { kind: 'int', min: 0, max: 4, unit: 'stars', hint: 'Wanted stars, 0-4' }, // the step fails when the wanted level rises above this
    requiredVehicle: { kind: 'str', hint: "'any' (in a vehicle), 'none' (on foot) or a vehicle model" }, // 'any' | 'none' | <vehicle model>: the step cannot complete until satisfied
    optional: { kind: 'bool' } // failing follows `onFail` (or `next`) instead of failing the mission
};

/**
 * Step archetypes. `fields` are the archetype-specific ones. `implemented: false` = declared so the Studio and the
 * validator know them, but the runtime cannot evaluate it yet: only `status: "draft"` missions may use it.
 */
export const STEP_ARCHETYPES = {
    talk_to_npc: { implemented: true, fields: { dialogue: { kind: 'dialogueKey', req: true } } },
    go_to: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'World pixels (1 tile = 144 px)' },
            level: { kind: 'int' }
        }
    },
    steal_vehicle: { implemented: true, fields: {} },
    deliver_vehicle: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'World pixels (1 tile = 144 px)' }
        }
    },
    tow_vehicle: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            truck: { kind: 'handle' },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'World pixels (1 tile = 144 px)' }
        }
    },
    ram_vehicle: {
        implemented: true,
        fields: { minDamage: { kind: 'num', min: 0, unit: 'hp', hint: 'Hit points of damage the target must take' } }
    },
    destroy_vehicle: { implemented: true, fields: {} },
    kill_npc: { implemented: true, fields: {} },
    stunt_jump: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'World pixels (1 tile = 144 px)' },
            minDistPx: { kind: 'num', min: 0, unit: 'px', hint: 'Minimum jump distance in world pixels' },
            fromDeck: { kind: 'bool' },
            barge: { kind: 'bool' }
        }
    },
    reach_wanted: {
        implemented: true,
        fields: {
            stars: { kind: 'int', min: 1, max: 4, unit: 'stars', hint: 'Wanted stars to reach, 1-4' },
            holdSec: { kind: 'num', min: 0, unit: 'sec', hint: 'Seconds to hold it' }
        }
    },
    lose_wanted: { implemented: true, fields: {} },
    custom: { implemented: true, fields: { handlerId: { kind: 'str', req: true } } },
    // Phase 4 archetypes.
    follow_npc: { implemented: false, fields: { npcId: { kind: 'npcId', req: true } } },
    follow_vehicle: { implemented: false, fields: {} },
    pickup_item: { implemented: false, fields: { at: { kind: 'loc', req: true }, item: { kind: 'str' } } },
    gather_money: { implemented: false, fields: { amount: { kind: 'num', req: true } } },
    escort: { implemented: false, fields: { npcId: { kind: 'npcId' }, at: { kind: 'loc', req: true } } },
    clear_turf: { implemented: false, fields: { at: { kind: 'loc', req: true } } },
    survive_area: {
        implemented: false,
        fields: {
            at: { kind: 'loc', req: true },
            holdSec: { kind: 'num', min: 0, unit: 'sec', hint: 'Seconds to hold it' }
        }
    },
    wait_until_time: { implemented: false, fields: { hour: { kind: 'hour', req: true } } },
    answer_payphone: { implemented: false, fields: { at: { kind: 'loc', req: true } } }
};

export const STEP_TYPES = Object.keys(STEP_ARCHETYPES);
export const IMPLEMENTED_STEP_TYPES = STEP_TYPES.filter((t) => STEP_ARCHETYPES[t].implemented);
export const EFFECT_NAMES = Object.keys(EFFECT_TYPES);
export const CONDITION_NAMES = Object.keys(CONDITION_TYPES);

/** An id that survives being an object key in insertion order (JSON.parse reorders integer-like keys). */
export const ID_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
