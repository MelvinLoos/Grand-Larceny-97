import { WORLD_SIZE } from './config.js';
import { createPlayer } from './ecs/player.js';

// Input state
export const keys = {};
export const mouse = { x: 0, y: 0, down: false, worldX: 0, worldY: 0, movedAt: -Infinity };
// Analog touch stick: x/y = unit direction, mag = 0..1 after deadzone
export const stick = { active: false, x: 0, y: 0, mag: 0 };

// Gamepad-style input (gamepad, Cast pedals, paired phone): written once per frame by input/sources.js, read by sim/input.js.
// `active` is false whenever no such source has live input, which leaves the keyboard / touch paths bit-for-bit untouched.
export const pad = {
    active: false,
    relative: true, // car steering model: stick X steers (true) or point-to-go like the touch stick (false)
    steer: 0, // -1..1
    gas: 0, // 0..1
    brake: 0, // 0..1
    zoom: 0, // -1..1 city-map zoom axis (triggers / phone pedals)
    panX: 0, // -1..1 city-map pan (stick, else D-pad)
    panY: 0,
    mx: 0, // movement direction (unit) + magnitude
    my: 0,
    mmag: 0,
    aimOn: false,
    aimAngle: 0,
    fire: false,
    handbrake: false
};

// World Map & Building metadata
// Flat tile storage lives in world/grid.js; mapGrid[ty][tx] / bldgMeta[ty][tx] keep working as typed row views / a facade
export { bldgMeta, mapGrid } from './world/grid.js';
export const bays = []; // drive-in garage bays (see shops.js)
export const payphones = [];

// Entities. Typed via JSDoc so `// @ts-check` files see simulation records instead of `any`
// (the field lists live in src/types.d.ts; see the class definitions in ecs/*.js).
/** @type {import('./types.js').Car[]} */
export const cars = [];
/** @type {import('./types.js').Ped[]} */
export const peds = [];
export { bullets } from './ecs/world.js'; // LegacyView over the bullet entities (see ecs/world.js)
export const pickups = [];
// PR 21: bounded burning ground patches (max 24, 6 s TTL). Sim-owned; the renderer, the fire truck dispatch and the
// player self-hazard test all read this one array. See src/fire.js.
export const firePools = [];
// Render-only pools (world/pools.js) and the chunked decal rings (world/decals.js)
export { particles, texts as floatingTexts } from './world/pools.js';
export const roadblocks = []; // level 3+ tactical blocks (see lawforce.js)
export const spikeStrips = [];
export const foliage = []; // trees, groves, bushes (see foliage.js)
export const foliageGrid = new Map(); // tile index (ty * MAP_SIZE + tx) -> foliage on that tile

// Camera
export const camera = {
    x: WORLD_SIZE * 0.5,
    y: WORLD_SIZE * 0.5,
    zoom: 1.0,
    targetZoom: 1.0,
    shake: 0,
    // PR 20B speed-zoom state. footX/footY are the previous on-foot position used to estimate real displacement
    // (player.vx/vy stay untouched on foot); px0/py0 are the render interpolator's, so never reuse those names.
    footSpeed: 0,
    footX: undefined,
    footY: undefined,
    prevInCar: false,
    zoomHold: 0
};

// Phase 7 cutscene runtime state (src/sim/missions/cutscene.js owns it). Inactive = every hook below is a no-op.
export const cutscene = {
    active: false,
    runId: 0, // bumped per started cutscene; the shell's fast-forward watches it
    stepId: null,
    t: 0, // seconds into the step
    dur: 0,
    lock: false, // player input is zeroed (readIntent) and discrete actions are refused
    cam: null, // { x, y, zoom } while the scripted camera is live
    relW: 0, // 1 -> 0 after release: eases the follow damper in so the camera has no velocity jump
    barsOut: false, // the letterbox bars retract (final 0.35 s)
    skippable: true,
    caption: null, // { speaker, mood, text, until } the shell mirrors from OP.caption / OP.captionHide
    ghosts: [] // ambient traffic cars hidden for the scene (c.ghost); released once off screen
};

// Player: an ECS entity behind a write-through view (see ecs/player.js). The class installs its fields at
// runtime via `installFields()`, which TypeScript cannot see; the cast pins the checked files to the record
// shape in src/types.d.ts.
/** @type {import('./types.js').Player} */
export const player = /** @type {any} */ (createPlayer());

// Heat / law-enforcement bookkeeping (see heat.js)
export const heat = {
    cooldowns: {}, // crime category -> seconds until it can add heat again
    dispatchCd: 0, // seconds before a lost pursuer is replaced
    fillTimer: 0, // stagger between filling pursuit slots
    lastLevel: 0,
    cooling: false, // out-of-sight cooldown active (HUD slow pulse)
    losTimer: 0,
    seen: false,
    illum: 1, // last measured illumination at the player (0..1, night stealth)
    vis: 1, // last visibility multiplier applied to police sight / witness range
    roadblockCd: 0,
    freeze: null, // a bribed dispatcher: { until: simClock.now, borough } while no heat is added
    deferred: [] // minor crimes held back by a borough's crimeDelaySec: [{ cat, x, y, amount, at }]
};

// Ambulance / fire-truck dispatch bookkeeping (see emergency.js)
export const emergency = {
    casualties: [], // recent ped deaths { x, y, age, decal, claimed }
    ambulanceCd: 0,
    fireCd: 0,
    singleCd: 0, // longer throttle for answering one lone street casualty (PR 15)
    medics: [],
    fires: [] // PR 21: active NBFD blaze records (fire pools share the reference with state.firePools)
};

// Ambient-safety telemetry (PR 15): how the street treats its pedestrians. Counted, never drawn from.
// nearMisses = a walker had to dive out of a car's path (the organic "that was close" event).
export const impact = { nudges: 0, knockdowns: 0, plows: 0, nearMisses: 0 };

// Harbor Export orders: which models are still wanted (reset after the $25,000 bonus)
export const exportBoard = { hellcrab: false, blitz: false, cabbie: false, bumbler: false };

// Active Mission State — the *facade* the renderer, minimap, HUD, tiers and heat read.
// The declarative runner (src/sim/missions/runner.js) owns the lifecycle and keeps these fields current; nothing outside
// the runner should write `active`/`stage`/`target*`. The field names are frozen: 18 modules and 4 test suites read them.
export const mission = {
    active: false,
    id: null, // registry id, e.g. 'act1.pinkslip'
    phase: 'idle', // 'idle' | 'briefing' | 'active' | 'failed'
    stage: 0, // position of the current step along the path taken (0 = first step; equals the step index for a linear mission)
    step: null, // id of the current step
    path: [], // step ids visited so far (a retry replays their spawns)
    type: '', // step archetype ('deliver_vehicle', 'tow_vehicle', ...) for the renderers
    kind: '', // 'goto' (gold arrow) or 'kill' (red arrow)
    title: '', // HUD line (objective)
    objective: '',
    targetX: 0,
    targetY: 0,
    targetLevel: 0, // stacked floor the marker lives on (see world/levels.js)
    targetZ: 0,
    targetEntity: null,
    timer: 0, // seconds left on the current stage, 0 = untimed
    deadline: 0, // absolute simClock time the stage expires
    alerted: false, // one-shot scripted heat already fired this stage
    completedCount: 0,
    definition: null, // the loaded mission (load.js buildCampaign)
    stageDef: null, // the current step object
    params: {}, // dialogue-tunable knobs: heat, payout, tip
    pins: [], // cars the tier bubble must never dehydrate (in addition to targetEntity / missionCar)
    entities: {}, // tag -> car/ped this mission spawned
    scheduled: [], // spawn_entity effects waiting for their atHour: { handle, spec, hour, prev }
    lastTod: 0, // clock hour at the previous tick (wait_until_time crossing)
    stageCash: 0, // player cash when the step started (gather_money counts what is earned after it)
    earned: 0, // best cash gain seen during the step
    grace: 0, // seconds a follow / escort tether has been breached
    ringT: 0, // answer_payphone ring clock
    failReason: ''
};

// Storyline progress (headless). Persistence lives in the shell: src/dialogue/persist.js owns localStorage.
export const story = {
    flags: {}, // 'faction.volta' -> 1
    rep: {}, // contact id -> standing
    completed: [], // mission ids, in completion order
    seenNodes: {}, // dialogue graph id -> 1 once fully played (fast retry skips it)
    retry: null, // { id, step, path } while a failed mission can be retried
    pendingCalls: [], // queued follow-up phone calls (Phase 4); persisted, default [] for older saves
    lastResult: null, // 'completed' | 'failed'
    lastCompleted: null,
    startedAt: 0,
    dirty: false, // set when progress changed and the shell should persist
    // Phase 6 world consequences (src/sim/consequences). `apbs` / `favorCooldowns` / `counters` are saved; `rev` is not.
    apbs: [], // [{ model, until }] `until` = worldClock.absHours() when the APB lapses
    favorCooldowns: {}, // favor id -> simClock.now when it can be used again
    counters: {}, // e.g. 'export:<ruleId>' -> deliveries so far (deterministic sting cadence)
    rev: 0 // bumped whenever a condition's inputs may have changed; the world rules re-evaluate on it
};

// Scalar view size (was viewW / viewH)
// scale: 1 on desktop, < 1 on small screens (drives zoom); insetTop / shiftY frame the player in the area the HUD leaves clear
export const view = { w: 800, h: 600, dpr: 1, fit: 1, short: 600, scale: 1, insetTop: 0, shiftY: 0 };

// Misc mutable game flags that used to be loose top-level `let`s
export const game = {
    state: 'title', // 'title' | 'play' | 'paused'
    manualFrom: 'play',
    lastFrameTime: 0,
    attractWindow: null,
    lastWantedLevel: -1,
    districtTimer: null,
    districtCooldown: 0,
    gangTimer: 0,
    mapOpen: false,
    mapFrom: 'play',
    pagerTimeout: null,
    radioTimer: null,
    policeFlowTimer: 0,
    dprCap: 2,
    touchMode: false, // the on-screen touch controls are showing (see touch.js)
    dialogue: null, // { mode: 'modal' | 'comms', graphId } while a dialogue is on screen (shell renders it)
    frameEma: 16,
    slowTime: 0,
    cast: false, // phone TV Cast mode (see platform/display.js)
    tv: false, // TV layout: 10-foot HUD + render ceiling
    renderMax: null, // { w, h } internal-resolution ceiling on TV layouts, else null
    tierSlow: 0,
    warnSlow: 0,
    warned: false,
    trophy: { found: false, stashed: false } // the one-per-run Unicorn (see sim/trophy.js)
};
