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
export const ENTITY_KINDS = ['vehicle', 'ped'];
/** A spawned ped's `model` is its role. `gangster` and `boss` fight back when `aiMode` is `hostile`. */
export const PED_ROLES = ['civilian', 'gangster', 'boss', 'guard'];
/** Ped behaviours: stand still, wander near the spawn, chase and shoot the player, walk a `route`, or trail the player. */
export const PED_AI_MODES = ['stationary', 'wander', 'hostile', 'route', 'follow'];

/** LocationRef variants. `implemented: false` = the runtime cannot resolve it yet, so a live mission may not use it. */
export const LOCATION_TYPES = {
    landmark: { implemented: true },
    tile: { implemented: true },
    rect: { implemented: true },
    npc: { implemented: true } // resolves through the NPC's schedule at the current hour (src/sim/npcs.js)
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
    // Exact star level; 0 clears the heat and stands the pursuit down (clearHeat).
    set_wanted: {
        implemented: true,
        fields: { stars: { kind: 'int', req: true, min: 0, max: 4, unit: 'stars', hint: 'Wanted stars, 0-4' } }
    },
    // A vehicle (model = vehicle model) or a ped (model = role, see PED_ROLES). With `atHour` the spawn waits for the clock to
    // cross that hour (wrap-aware); a mission that fails, aborts or retries drops its pending spawns.
    spawn_entity: {
        implemented: true,
        fields: {
            handle: { kind: 'str', req: true },
            entity: { kind: 'enum', values: ENTITY_KINDS, req: true },
            model: { kind: 'str', req: true, hint: 'Vehicle model, or the ped role (civilian, gangster, boss, guard)' },
            at: { kind: 'loc', req: true },
            color: { kind: 'str' },
            angle: { kind: 'num', unit: 'rad' },
            aiMode: {
                kind: 'str',
                hint: 'Vehicle: parked/traffic/... Ped: stationary, wander, hostile, route, follow'
            },
            route: { kind: 'json' },
            towable: { kind: 'bool' },
            atHour: { kind: 'hour', unit: 'h', hint: 'Spawn when the clock reaches this hour (0-23, wraps midnight)' }
        }
    },
    // The call rings once the player is `afterDistanceTiles` away from where they stood when it was queued AND `minDelaySec` has
    // passed AND no dialogue is open. `dialogueId` is a dialogue key of this mission, or a global dialogue id.
    queue_call: {
        implemented: true,
        fields: {
            callerId: { kind: 'npcId', req: true },
            dialogueId: { kind: 'str', req: true },
            trigger: { kind: 'json', req: true } // { afterDistanceTiles?: number (tiles), minDelaySec?: number (sec) }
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
    set_objective: { implemented: true, fields: { text: { kind: 'str', req: true } } },
    // Phase 6 world consequences. An APB is on a vehicle MODEL, not a car: respraying does not shake it. It expires on
    // its own after `durationHours` of world time (one world hour is 20 s of sim time).
    add_apb: {
        implemented: true,
        fields: {
            model: { kind: 'vehicle', req: true, hint: 'Vehicle model the police are looking for' },
            durationHours: { kind: 'num', req: true, min: 0.25, max: 72, unit: 'h' }
        }
    },
    clear_apb: {
        implemented: true,
        fields: { model: { kind: 'vehicle', hint: 'Omit to clear every APB' } }
    },
    // Phase 7: raise a bascule on purpose (forceBridge): WARNING -> LIFTING -> OPEN, then held open for `holdSec`. A refusal
    // (another bridge is open, or this one is coming down) only puts a line on the pager.
    lift_bridge: {
        implemented: true,
        fields: {
            bridge: {
                kind: 'str',
                req: true,
                hint: 'A bridge id such as "bridge:70" (studio://world/consequences lists them)'
            },
            holdSec: { kind: 'num', req: true, min: 0, max: 300, unit: 'sec', hint: 'Seconds held open after the lift' }
        }
    }
};

/** Camera / rail easings (cutscene-math.js evaluates them). */
export const EASINGS = ['linear', 'in', 'out', 'inOut'];

/**
 * Cutscene beats (Phase 7). Every beat also carries `atSec` (0..durationSec) and `type`.
 * `replay` says what a retry tail / restoreCutsceneState does with a beat that sits before the re-entry time:
 *   S = state (rebuilt), P = presentation (dropped), O = once (never re-fired; its flags already persist).
 * An `anchor` is a LocationRef, a spawn handle, or the string "player".
 */
export const CUTSCENE_BEATS = {
    caption: {
        replay: 'P',
        fields: {
            speaker: { kind: 'npcId', req: true },
            mood: { kind: 'enum', values: MOODS },
            text: { kind: 'str', req: true },
            durationSec: { kind: 'num', min: 0.2, unit: 'sec', hint: 'How long it stays up (default 3)' }
        }
    },
    drive: {
        replay: 'S',
        fields: {
            handle: {
                kind: 'handle',
                req: true,
                hint: 'A vehicle handle (the getaway car may be the one the player sits in)'
            },
            path: {
                kind: 'loc[]',
                req: true,
                hint: 'Waypoints; it starts from the vehicle spawn pose or where its previous drive ended'
            },
            speedPx: { kind: 'num', req: true, min: 1, unit: 'px/s', hint: 'Cruise speed' },
            fromSpeedPx: { kind: 'num', min: 0, unit: 'px/s', hint: 'Speed at the start (default 0)' },
            accelSec: {
                kind: 'num',
                min: 0,
                unit: 'sec',
                hint: 'Seconds to ramp from fromSpeedPx to speedPx (default 1)'
            },
            then: {
                kind: 'enum',
                values: ['stop', 'cruise'],
                hint: 'At the last waypoint: brake to a halt, or keep rolling (default stop)'
            }
        }
    },
    walk: {
        replay: 'S',
        fields: {
            handle: { kind: 'handle', req: true, hint: 'A ped handle' },
            path: { kind: 'loc[]', req: true },
            speedPx: { kind: 'num', min: 1, unit: 'px/s', hint: 'Default 58' }
        }
    },
    seat_player: { replay: 'S', fields: { handle: { kind: 'handle', req: true } } },
    gunfire: {
        replay: 'P',
        fields: {
            from: { kind: 'anchor', req: true },
            at: { kind: 'anchor', req: true },
            durationSec: { kind: 'num', min: 0.1, unit: 'sec', hint: 'Default 1.5' },
            rateHz: { kind: 'num', min: 0.5, max: 20, unit: 'Hz', hint: 'Shots per second (default 6)' }
        }
    },
    explode: {
        replay: 'O',
        fields: {
            at: { kind: 'anchor', req: true },
            radiusPx: { kind: 'num', min: 20, max: 400, unit: 'px', hint: 'Default 125' },
            damage: { kind: 'bool', hint: 'Hurt things in the radius (default false: effects only)' },
            wreck: { kind: 'bool', hint: 'Destroy the vehicle the anchor names (a state change, rebuilt on retry)' }
        }
    },
    despawn: { replay: 'S', fields: { handle: { kind: 'handle', req: true } } },
    effects: { replay: 'O', fields: { effects: { kind: 'effects', req: true } } }
};
export const CUTSCENE_BEAT_TYPES = Object.keys(CUTSCENE_BEATS);
/** Effects that must not sit in a beat: a retry tail would re-apply or skip them. Put them in `handoff.effects`. */
export const CUTSCENE_HANDOFF_EFFECTS = [
    'add_wanted',
    'set_wanted',
    'lift_bridge',
    'mission_param',
    'add_money',
    'add_apb',
    'queue_call'
];
/** Step fields a cutscene may not carry: it can never fail. */
export const CUTSCENE_FORBIDDEN = [
    'timerSec',
    'minHealthPct',
    'maxWanted',
    'requiredVehicle',
    'optional',
    'onFail',
    'failIf',
    'marker',
    'target'
];

/** Fields every step may carry, whatever its archetype. */
export const STEP_COMMON_FIELDS = {
    objective: { kind: 'str' },
    marker: { kind: 'enum', values: MARKERS },
    target: { kind: 'handle' }, // the entity the marker follows / the step evaluates (default per archetype)
    spawn: { kind: 'json' }, // handle -> { entity, model, at, color?, towable?, angle?, aiMode?, route? }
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

// Tether fields shared by the tailing archetypes.
const FOLLOW_FIELDS = {
    maxDistPx: {
        kind: 'num',
        min: 0,
        unit: 'px',
        hint: 'Lose them if you fall farther behind than this (default 600)'
    },
    minDistPx: {
        kind: 'num',
        min: 0,
        unit: 'px',
        hint: 'Spook them if you come closer than this; 0 = off (default 0)'
    },
    graceSec: { kind: 'num', min: 0, unit: 'sec', hint: 'How long a breach of either limit is forgiven (default 3)' }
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
    // Tail a ped (a spawned `target` handle, or the `npcId` standing at their scheduled spot). The ped walks to `at`; the step is
    // done when it arrives. Fall more than `maxDistPx` behind, or come closer than `minDistPx` (spooked), for longer than
    // `graceSec` and the step fails.
    follow_npc: {
        implemented: true,
        fields: {
            npcId: { kind: 'npcId' },
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'Arrival radius around the destination, world pixels' },
            ...FOLLOW_FIELDS
        }
    },
    // Tail a vehicle (the `target` handle): stay inside the tether for `holdSec` seconds.
    follow_vehicle: {
        implemented: true,
        fields: {
            holdSec: { kind: 'num', min: 0, unit: 'sec', hint: 'Seconds to keep it in the tether (default 20)' },
            ...FOLLOW_FIELDS
        }
    },
    // Walk onto `at` (on foot) to collect `item`; the item is recorded on mission.params.items.
    pickup_item: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            item: { kind: 'str' },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'Pickup radius, world pixels (default 40)' }
        }
    },
    gather_money: {
        implemented: true,
        fields: {
            amount: {
                kind: 'num',
                req: true,
                min: 0,
                unit: '$ earned',
                hint: 'Cash EARNED during this step (the gain since it started), NOT your wallet balance'
            }
        }
    },
    // A ped (`target` handle, or the `npcId`) follows the player to `at`. It must reach it alive, and the player must stay
    // within `maxDistPx` of it for no longer than `graceSec` at a time.
    escort: {
        implemented: true,
        fields: {
            npcId: { kind: 'npcId' },
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'Arrival radius around the destination, world pixels' },
            maxDistPx: FOLLOW_FIELDS.maxDistPx,
            graceSec: FOLLOW_FIELDS.graceSec
        }
    },
    // Kill every ped this step spawns; with no spawns, every hostile gangster inside `radiusPx` of `at`.
    clear_turf: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'Turf radius, world pixels (default 360)' }
        }
    },
    // Stay inside `radiusPx` of `at` for `holdSec` seconds (leaving resets the clock).
    survive_area: {
        implemented: true,
        fields: {
            at: { kind: 'loc', req: true },
            radiusPx: { kind: 'num', min: 0, unit: 'px', hint: 'Zone radius, world pixels (default 240)' },
            holdSec: { kind: 'num', min: 0, unit: 'sec', hint: 'Seconds to hold it' }
        }
    },
    // Done when the clock crosses `hour` (wrap-aware). If it is already past, that is the next day.
    wait_until_time: { implemented: true, fields: { hour: { kind: 'hour', req: true, unit: 'h' } } },
    // Phase 7: a scripted widescreen sequence (camera keyframes + timed beats). Input is locked, the player is invulnerable and the
    // step always completes; see CUTSCENE_BEATS for the beat vocabulary and handoff for how steering returns to the player.
    cutscene: {
        implemented: true,
        fields: {
            durationSec: { kind: 'num', req: true, min: 0.5, max: 90, unit: 'sec', default: 8 },
            skippable: { kind: 'bool', default: true },
            suppress: {
                kind: 'json',
                hint: '{ trafficRadiusPx?, center?: anchor } ghosts ambient traffic inside the radius'
            },
            camera: {
                kind: 'json',
                default: [],
                hint: '[{ atSec, target: anchor, zoom?: number | "auto", ease?, cut? }]'
            },
            beats: { kind: 'json', default: [], hint: 'Timed beats, see CUTSCENE_BEATS' },
            handoff: {
                kind: 'json',
                hint: '{ player?: handle, rolling?: bool, effects?: Effect[], retry?: { tailSec? } }'
            }
        }
    },
    // The booth at `at` rings; answering it (walk up on foot) completes the step, after `dialogue` when one is set.
    answer_payphone: {
        implemented: true,
        fields: { at: { kind: 'loc', req: true }, dialogue: { kind: 'dialogueKey' } }
    }
};

export const STEP_TYPES = Object.keys(STEP_ARCHETYPES);
export const IMPLEMENTED_STEP_TYPES = STEP_TYPES.filter((t) => STEP_ARCHETYPES[t].implemented);
export const EFFECT_NAMES = Object.keys(EFFECT_TYPES);
export const CONDITION_NAMES = Object.keys(CONDITION_TYPES);

/** An id that survives being an object key in insertion order (JSON.parse reorders integer-like keys). */
export const ID_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
