import { WORLD_SIZE } from './config.js';
import { createPlayer } from './ecs/player.js';

// Input state
export const keys = {};
export const mouse = { x: 0, y: 0, down: false, worldX: 0, worldY: 0, movedAt: -Infinity };
// Analog touch stick: x/y = unit direction, mag = 0..1 after deadzone
export const stick = { active: false, x: 0, y: 0, mag: 0 };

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
    roadblockCd: 0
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

// Active Payphone Mission State
export const mission = {
    active: false,
    stage: 0,
    type: '',
    kind: '', // 'goto' (gold arrow) or 'kill' (red arrow)
    title: '',
    targetX: 0,
    targetY: 0,
    targetEntity: null,
    timer: 0,
    alerted: false, // armored-van guards have radioed it in (scripted heat fires once)
    completedCount: 0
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
    frameEma: 16,
    slowTime: 0,
    trophy: { found: false, stashed: false } // the one-per-run Unicorn (see sim/trophy.js)
};
