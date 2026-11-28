import { WORLD_SIZE } from './config.js';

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

// Entities
export const cars = [];
export const peds = [];
export { bullets } from './ecs/world.js'; // LegacyView over the bullet entities (see ecs/world.js)
export const pickups = [];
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
    shake: 0
};

// Player Object
export const player = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    angle: 0,
    hp: 100,
    maxHp: 100,
    hpSeen: 100, // last HP the damage-feedback tracker saw
    armor: 25,
    score: 0,
    multiplier: 1,
    wanted: 0,
    unseenTimer: 0, // seconds since any cop last had line of sight (drives natural heat cooldown)
    inCar: null,
    weaponIdx: 1,
    ammo: [Infinity, 99, 150, 8],
    fireTimer: 0,
    deadTimer: 0,
    deadReason: '',
    walkCycle: 0,
    currentDistrict: -1,
    probation: 0, // seconds of flashing probation left after a respray
    probationWanted: 0,
    swimming: false, // in the river on foot
    breath: 3.5, // seconds of swimming left
    carHitT: 0, // cooldown so one car strike hurts once, not every frame
    exitGrace: 0 // seconds after leaving a car during which no cop can grab you
};

// Heat / law-enforcement bookkeeping (see heat.js)
export const heat = {
    cooldowns: {}, // crime category -> seconds until it can add heat again
    dispatchCd: 0, // seconds before a lost pursuer is replaced
    fillTimer: 0, // stagger between filling pursuit slots
    lastLevel: 0,
    cooling: false, // out-of-sight cooldown active (HUD slow pulse)
    losTimer: 0,
    seen: false,
    roadblockCd: 0
};

// Ambulance / fire-truck dispatch bookkeeping (see emergency.js)
export const emergency = {
    casualties: [], // recent ped deaths { x, y, t, decal }
    ambulanceCd: 0,
    fireCd: 0,
    medics: []
};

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
    slowTime: 0
};
