// @ts-check

import { simRand } from './sim/rng.js';
// --- CONFIGURATION & CONSTANTS ---
export const TILE = 144; // Size of one city tile in world pixels
export const MAP_SIZE = 96; // city grid side in tiles (96 -> 13,824 x 13,824 world)
export const WORLD_SIZE = TILE * MAP_SIZE;
// Block grid: one 3x3 block per four tiles, separated by a one-tile avenue, with a one-tile promenade /
// water ring outside the outermost avenue (tiles 0 and MAP_SIZE-1 are sea). Derived, so MAP_SIZE is the only knob:
//   60 -> 14 blocks/axis (block origins 3 + 4n, n = 0..13), 84 -> 20, 96 -> 23.
export const BLOCKS = (MAP_SIZE - 4) / 4;
// Top-left tile of block n on either axis. Block n occupies blockOrigin(n) .. blockOrigin(n) + 2, then an avenue.
export const blockOrigin = (n) => 3 + 4 * n;
// --- WORLD LAYOUT (authored map data) ---
// The four boroughs are 11 x 11 blocks each. The Neon Bay channel swallows one whole block column and the Crosstown
// Parkway one whole block row, so both stay made of ordinary blocks: no avenue is ever cut and the road graph keeps its
// single connected network. 96-tile city: channel column 11, parkway row 11 (both just west / north of centre).
export const CHANNEL_COL = MAP_SIZE >= 80 ? 11 : 6;
export const PARKWAY_ROW = MAP_SIZE >= 80 ? 11 : -1; // -1: no crosstown band (the 60-tile city predates it)
export const CHANNEL_X0 = blockOrigin(CHANNEL_COL);
export const CHANNEL_X1 = CHANNEL_X0 + 2;
// District boundaries: east of the channel's east bank, south of the parkway band.
export const DISTRICT_SPLIT = CHANNEL_X1 + 1;
export const DISTRICT_SPLIT_Y = PARKWAY_ROW < 0 ? MAP_SIZE / 2 : blockOrigin(PARKWAY_ROW) + 3;
// The expressway itself: the middle tile row of the parkway band (-1 when there is no band). Traffic AI cruises faster
// here (world/lanes.js speedMulAt).
export const EXPRESSWAY_ROW = PARKWAY_ROW < 0 ? -1 : blockOrigin(PARKWAY_ROW) + 1;
if (!Number.isInteger(BLOCKS) || BLOCKS < 1)
    throw new Error(`MAP_SIZE (${MAP_SIZE}) must be 4 * blocks + 4 so the avenue/block grid closes exactly`);
// The district id column and several packed tile keys are stored in typed arrays; keep the map inside their range.
if (MAP_SIZE > 255) throw new Error(`MAP_SIZE (${MAP_SIZE}) exceeds the 255-tile limit of the Uint16 tile keys`);

// --- CAMERA (see update.js + camera-zoom.js): close when idle, zoom out with speed ---
// On foot: standing still frames the street tight; moving interpolates out toward the run framing. Phones additionally
// cap the framing with a short-axis world span, so the same feel survives a 390px-wide screen.
export const FOOT_IDLE_ZOOM = 1.34; // standing still / browsing interiors
export const FOOT_RUN_ZOOM = 1.12; // full running pace
export const FOOT_INDOOR_ZOOM = 1.38; // shops + bank (not the Galleria concourse)
export const MIN_SPAN_FOOT_IDLE = 560; // ~3.9 tiles visible along the short axis when idle
export const MIN_SPAN_FOOT_RUN = 680; // ~4.7 tiles at a run
export const MIN_SPAN_FOOT_INDOOR = 540; // tight cutaway framing inside a shop or the vault
export const DRIVE_IDLE_ZOOM = 1.14; // parked / crawling car: close, before the gas is touched
export const DRIVE_SPEED_REF = 540; // px/s normaliser for the drive pull-back curve (Hellcrab top speed)
export const MIN_SPAN_DRIVE_IDLE = 650; // short-axis span for a stationary car on a phone
export const MIN_SPAN_DRIVE_TOP = 1650; // short-axis span at top Hellcrab / FBI speed
export const MIN_DRIVE_ZOOM = 0.42; // desktop top-speed floor
export const DRIVE_ABS_MIN = 0.2; // safety floor: phone spans scale below the desktop floor
export const ZOOM_RATE_OUT = 4.5; // zoom-out response, 1/s (accelerating: see oncoming traffic now)
export const ZOOM_RATE_IN = 1.6; // zoom-in response, 1/s (braking / stopping: lazy, no yo-yo)
export const ZOOM_IN_HOLD = 0.25; // seconds to hold before easing back in after braking
export const DRIVE_LOOKAHEAD_S = 1.1; // seconds of road to keep in view ahead of a moving car
export const DRIVE_LOOKAHEAD_PAD = 140; // plus this many world px

// --- DANGER CHEVRONS: a fast car about to run down the walking player, still off screen (render.js) ---
export const DANGER_MIN_SPEED = 240;
export const DANGER_MAX_MISS = 75; // px the car's path may pass from the player
export const DANGER_MAX_ETA = 1.15; // seconds
export const DANGER_MAX_COUNT = 3;

// Tile Types
export const T_WATER = 0;
export const T_GRASS = 1;
export const T_PAVEMENT = 2;
export const T_ROAD_H = 3;
export const T_ROAD_V = 4;
export const T_ROAD_X = 5;
export const T_BLDG = 6;
export const T_ALLEY = 7; // Brick back-alley / courtyard apron: player + foot traffic only
export const T_BAY = 8; // Recessed drive-in garage bay floor (see shops.js)
export const T_RAMP = 9; // Broken drawbridge stunt ramp stub (see river.js): player + reckless cops only

// --- VERTICAL PHYSICS (world px; z is height above the water/ground plane) ---
export const GRAVITY = 620;
export const DECK_Z = 18; // intact bridge deck height
export const RAMP_Z = 26; // broken drawbridge ramp lip height
export const LAUNCH_K = 0.58; // vz = LAUNCH_K * forward speed off a ramp lip
export const MIN_LAUNCH_SPEED = 220;
export const STUNT_MIN_DIST = 180;
export const SINK_TIME = 1.8;
export const SWIM_TIME = 3.5;
export const PHONE_RING_PERIOD = 6.5; // seconds between a ringing payphone's double-rings
export const PHONE_RING_ON = 0.85; // the double-ring (0.35 + 0.15 + 0.35) plus a breath
export const CAR_HIT_SPEED = 45; // a car must be at least this fast (px/s) and driving INTO someone to hurt them
// --- CAR-ON-PED IMPACT TIERS (PR 15): a bumper tap nudges, a braking traffic hit knocks down, a floored car splatters
export const CAR_NUDGE_SPEED = 70; // below this: a shove, zero HP damage
export const CAR_LETHAL_SPEED = 185; // at or above this: classic GTA plow (28..150 damage, blood, corpse)
export const CAR_MAX_IMPACT = 150; // damage cap for the plow tier
export const PED_HURT_CD = 0.65; // seconds a ped cannot be re-damaged by a hull
export const PED_KNOCKDOWN_T = 1.1; // seconds on the ground (stunned) after a fender-bender
export const PICKUP_RESPAWN = 60; // seconds before a collected pickup returns
export const METERS_PER_PX = 1 / 12; // HUD distance readout: a 56px car is roughly 4.7m
export const CAR_H = 16; // cars further apart than this vertically don't touch

// --- RIVER CARGO BARGE & BASCULE DRAWBRIDGES (PR 16, resized PR 17) ---
export const BARGE_Z = 10; // flat cargo deck height above the water plane (clearance under DECK_Z = 18)
export const BARGE_W = 132; // deck footprint width (world px): two cars side by side (was 84; ~1.6x)
export const BARGE_L = 380; // deck footprint length (was 240; ~1.6x): a hauler rolls on and turns with room to spare
export const CONTAINER_Z = 26; // solid shipping-container roof height above the water plane (rideable)
export const CONTAINER_W = 44; // container plan footprint width (world px)
export const CONTAINER_L = 84; // container plan footprint length
export const CONTAINER_DY = 124; // fore/aft centre offset from the barge centre (keeps the central Ro-Ro bay open)
export const BASCULE_LIP_Z = RAMP_Z + 6; // raised bascule leaf tip: a live stunt ramp
export const BASCULE_MIN = 105; // px/s at the leaf lip: below this a car just rolls off (no launch)
export const BASCULE_K = 1.0; // bascule launch: vz = BASCULE_K * forward speed at the lip (proportional, no cliff)
export const APPROACH_LEN = 72; // fixed bridge approach ramp length at each bank. A 3-tile channel leaves 2*TILE of open
// span between the two banks, and each leaf is a full TILE long, so the leaves meet exactly at the centreline:
//     (channelTiles * TILE - 2 * APPROACH_LEN) === 2 * TILE        (asserted in river.js)
export const BASCULE_WARN_SEC = 6; // gates drop, beacons flash, bell rings
export const BASCULE_LIFT_SEC = 4; // leaves rise 0.15 -> 0.85
export const BASCULE_OPEN_SEC = 10; // the barge sails through
export const BASCULE_LOWER_SEC = 4; // leaves settle back onto the piers

// Per-tile behaviour table. flowCost feeds the police flow-field (Infinity = impassable).
const SOLID = {
    solid: true,
    sidewalk: false,
    drivableByPlayer: false,
    allowCivilianTraffic: false,
    flowCost: Infinity
};
const WALK = { solid: false, sidewalk: true, drivableByPlayer: true, allowCivilianTraffic: false, flowCost: 4.5 };
const ROAD = { solid: false, sidewalk: false, drivableByPlayer: true, allowCivilianTraffic: true, flowCost: 1 };
export const TILE_PROPS = {
    [T_WATER]: { ...SOLID, hazard: 'water' },
    [T_BLDG]: SOLID,
    [T_GRASS]: WALK,
    [T_PAVEMENT]: WALK,
    [T_ROAD_H]: ROAD,
    [T_ROAD_V]: ROAD,
    [T_ROAD_X]: ROAD,
    [T_ALLEY]: { solid: false, sidewalk: false, drivableByPlayer: true, allowCivilianTraffic: false, flowCost: 2.5 },
    [T_BAY]: { solid: false, sidewalk: false, drivableByPlayer: true, allowCivilianTraffic: false, flowCost: 3 },
    [T_RAMP]: { solid: false, sidewalk: false, drivableByPlayer: true, allowCivilianTraffic: false, flowCost: 6 }
};
export const isSolidTile = (t) => TILE_PROPS[t].solid;
export const isSidewalkTile = (t) => TILE_PROPS[t].sidewalk;

// Weapon Definitions (PR 21: eight slots)
// Slot order is the keyboard order (Digit1..Digit8). uzi/rocket moved from 2/3 to 3/7: every call site uses WIDX so the
// indices never drift again. `driveBy` = one-handed guns that can be fired from a regular car.
export const WIDX = { fist: 0, pistol: 1, shotgun: 2, uzi: 3, molotov: 4, grenade: 5, flame: 6, rocket: 7 };

export const WEAPONS = [
    {
        id: 0,
        key: 'fist',
        name: 'FIST',
        icon: 'i-fist',
        cooldown: 0.28,
        range: 42,
        damage: 25,
        auto: false,
        maxAmmo: Infinity
    },
    {
        id: 1,
        key: 'pistol',
        name: 'PISTOL',
        icon: 'i-pistol',
        cooldown: 0.24,
        range: 460,
        damage: 34,
        auto: false,
        speed: 780,
        maxAmmo: 150,
        driveBy: true
    },
    {
        id: 2,
        key: 'shotgun',
        name: 'PUMP SHOTGUN',
        icon: 'i-shotgun',
        cooldown: 0.72,
        range: 250,
        damage: 15, // per pellet; 6 pellets across an 18 degree fan
        pellets: 6,
        spreadDeg: 18,
        auto: false,
        speed: 900,
        maxAmmo: 48
    },
    {
        id: 3,
        key: 'uzi',
        name: 'UZI SMG',
        icon: 'i-smg',
        cooldown: 0.09,
        range: 480,
        damage: 22,
        auto: true,
        speed: 840,
        maxAmmo: 300,
        driveBy: true
    },
    {
        id: 4,
        key: 'molotov',
        name: 'MOLOTOV',
        icon: 'i-molotov',
        cooldown: 1.1,
        range: 280,
        damage: 40,
        auto: false,
        lob: true,
        speed: 300,
        maxAmmo: 10
    },
    {
        id: 5,
        key: 'grenade',
        name: 'FRAG GRENADE',
        icon: 'i-grenade',
        cooldown: 1.2,
        range: 280,
        damage: 180,
        auto: false,
        lob: true,
        speed: 300,
        fuse: 1.3,
        maxAmmo: 10
    },
    {
        id: 6,
        key: 'flame',
        name: 'FLAMETHROWER',
        icon: 'i-flame',
        cooldown: 0.06,
        range: 135,
        damage: 6,
        auto: true,
        speed: 780,
        stream: true,
        maxAmmo: 200
    },
    {
        id: 7,
        key: 'rocket',
        name: 'ROCKET',
        icon: 'i-rocket',
        cooldown: 0.85,
        range: 640,
        damage: 250,
        auto: false,
        speed: 520,
        explosive: true,
        maxAmmo: 8
    }
];

// A fresh run: fists + a pistol with 36 rounds. Everything else must be bought, looted or found.
export const START_AMMO = [Infinity, 36, 0, 0, 0, 0, 0, 0];
export const AMMO_PACKS = { pistol: 36, shotgun: 16, uzi: 60, molotov: 4, grenade: 4, flame: 100, rocket: 3 };

// The Ammo-Rama showroom pads, in row-major 3x3 grid order (see interiors.js buildGeometry).
export const SHOP_ITEMS = [
    { key: 'pistol', slot: WIDX.pistol, price: 250, label: 'PISTOL', grant: 36, accent: '#ffd400' },
    { key: 'shotgun', slot: WIDX.shotgun, price: 900, label: 'PUMP SHOTGUN', grant: 16, accent: '#8fa3b8' },
    { key: 'uzi', slot: WIDX.uzi, price: 1200, label: 'UZI SMG', grant: 60, accent: '#f59e0b' },
    { key: 'molotov', slot: WIDX.molotov, price: 500, label: 'MOLOTOVS', grant: 4, accent: '#ff8a2a' },
    { key: 'grenade', slot: WIDX.grenade, price: 700, label: 'GRENADES', grant: 4, accent: '#7ea24f' },
    { key: 'flame', slot: WIDX.flame, price: 2400, label: 'FLAMETHROWER', grant: 100, accent: '#ff6a1f' },
    { key: 'rocket', slot: WIDX.rocket, price: 4500, label: 'ROCKET', grant: 3, accent: '#ff6a1f' },
    { key: 'vest', slot: -1, price: 500, label: 'KEVLAR VEST', accent: '#5a8fd6' },
    { key: 'bail', slot: -1, price: 2500, label: 'BAIL BOND CARD', accent: '#ffd400' }
];

// Add ammo to a slot, clamped to its cap (never overfills, never wastes the purchase decision).
export const addAmmo = (p, slot, n) => {
    const max = WEAPONS[slot].maxAmmo;
    p.ammo[slot] = Math.min(max, p.ammo[slot] + n);
    return p.ammo[slot];
};

// The highest-priority loaded gun, or fists: the auto-fallback when a weapon runs dry.
export const bestLoadedWeapon = (ammo) => {
    for (let i = 1; i < WEAPONS.length; i++) if (ammo[i] > 0) return i;
    return WIDX.fist;
};

// Law enforcement roles on foot (cop = beat officer, swat = SWAT trooper, fed = FBI agent)
export const isLaw = (p) => p.role === 'cop' || p.role === 'swat' || p.role === 'fed';

// Number of blown tires (poppedTires is a 4-bit mask: FL, FR, RL, RR)
export const flatCount = (c) => {
    let n = 0;
    for (let m = c.poppedTires || 0; m; m &= m - 1) n++;
    return n;
};
// Top-speed multiplier for blown tires: ~65% with 1-2 flats, ~45% with 3-4
export const flatSpeedMul = (c) => {
    const n = flatCount(c);
    return n === 0 ? 1 : n <= 2 ? 0.65 : 0.45;
};

// Wanted-level tiers: active pursuit cap, speed multiplier, and seconds before a lost unit is replaced
export const WANTED_TIERS = [
    { cap: 0, speed: 0, replace: 0, foot: 0, fire: 2 },
    { cap: 1, speed: 0.88, replace: 12, foot: 0, fire: 1.6 },
    { cap: 2, speed: 1.0, replace: 8, foot: 3, fire: 1.1 },
    { cap: 3, speed: 1.06, replace: 8, foot: 5, fire: 0.85 },
    { cap: 4, speed: 1.12, replace: 6, foot: 6, fire: 0.85 }
];

// Radio stations (style picks the procedural generator in audio/radio.js)
export const STATIONS = {
    rush: { freq: '104.5', band: 'FM', name: 'RUSH 104', tag: 'Jungle at illegal speeds.', style: 'jungle' },
    meter: { freq: '88.3', band: 'FM', name: 'THE METER', tag: 'Electro-funk by the mile.', style: 'acid' },
    crash: { freq: '98.7', band: 'FM', name: 'CRASH FM', tag: 'All guitars. No brakes.', style: 'rock' },
    beige: { freq: '101.1', band: 'FM', name: 'BEIGE 101', tag: 'Soft hits for sitting in traffic.', style: 'soft' },
    talk: { freq: '640', band: 'AM', name: 'TALK BACK 640', tag: 'Callers who should not be calling.', style: 'talk' },
    harbor: {
        freq: '1010',
        band: 'AM',
        name: 'HARBOR HAUL AM',
        tag: 'Shipping forecasts and swearing.',
        style: 'talk'
    },
    nbpd: {
        freq: '155.4',
        band: 'MHz',
        name: 'NBPD DISPATCH',
        tag: "Suspect vehicle is... wait, that's you.",
        style: 'scanner'
    },
    army: {
        freq: '27.1',
        band: 'CB',
        name: 'ARMY SURPLUS RADIO',
        tag: 'Requests by artillery only.',
        style: 'scanner'
    },
    off: { freq: '--', band: '', name: 'RADIO OFF', tag: 'Just the engine. Bliss.', style: null }
};
// R cycles these in a civilian car; cop cars and the tank only toggle their own channel
export const CIVIL_STATIONS = ['rush', 'meter', 'crash', 'beige', 'talk', 'harbor', 'off'];
export const pickStation = (spec) => {
    let total = 0;
    for (const k in spec.stations) total += spec.stations[k];
    let r = simRand() * total;
    for (const k in spec.stations) {
        r -= spec.stations[k];
        if (r <= 0) return k;
    }
    return 'off';
};

// Vehicle Archetypes. Optional spec fields (all default to the pre-archetype behaviour when absent):
//   steer    steering-rate multiplier (1)          armor   damage-taken multiplier, see combat.damageCar (1)
//   landTol  landing impact before HP loss (420)   lamps   headlamp count (2)
//   bike     two-wheeler: spills the rider on hard impacts, no door flap
//   towHook  can hook and tow a driverless car     trophy  one-per-run signature ride
//   cashBags a wreck bursts $500 cash bags
//   ownPalette  a grey-mask (`tint`) car painted from its own `colors` instead of the district palette
// New archetypes are APPENDED at the end: the ECS archetype id and tier records are indices into these keys.
export const CAR_TYPES = {
    hellcrab: {
        name: 'HELLCRAB GTS',
        sprite: 'sports',
        tint: true,
        w: 30,
        l: 56,
        maxSpeed: 540,
        accel: 380,
        grip: 0.91,
        hp: 140,
        colors: ['#d23a2a', '#e0a21b', '#2f6db5', '#e2672a'],
        stripe: '#f4efe0',
        value: 1200,
        mass: 1,
        exportValue: 8000,
        stations: { rush: 4, meter: 2, crash: 1, off: 0.3 }
    },
    bumbler: {
        name: 'BUMBLER',
        sprite: 'sedan',
        tint: true,
        w: 29,
        l: 54,
        maxSpeed: 410,
        accel: 260,
        grip: 0.93,
        hp: 130,
        colors: ['#7c8794', '#3d8fb8', '#3f8f5e', '#8a5aa8', '#b9772f'],
        stripe: null,
        value: 600,
        mass: 1,
        exportValue: 2500,
        stations: { rush: 1, meter: 1, crash: 1, beige: 2, talk: 1, off: 0.3 }
    },
    cabbie: {
        name: 'CABBIE TAXI',
        sprite: 'taxi',
        w: 30,
        l: 55,
        maxSpeed: 430,
        accel: 290,
        grip: 0.92,
        hp: 145,
        colors: ['#f2c21b'],
        stripe: '#14130f',
        taxiSign: true,
        value: 800,
        mass: 1,
        exportValue: 2500,
        stations: { meter: 3, beige: 1, rush: 1, crash: 1, talk: 2, harbor: 1, off: 0.3 }
    },
    blitz: {
        name: 'BLITZ V8',
        sprite: 'muscle',
        tint: true,
        w: 31,
        l: 58,
        maxSpeed: 500,
        accel: 350,
        grip: 0.87,
        hp: 150,
        colors: ['#b8322a', '#2f7d4a', '#6b3fa0', '#d98b1f'],
        stripe: '#14130f',
        value: 1000,
        mass: 1,
        exportValue: 5000,
        stations: { crash: 4, meter: 3, rush: 1, off: 0.3 }
    },
    van: {
        name: 'BOX VAN',
        sprite: 'truck',
        w: 33,
        l: 62,
        maxSpeed: 360,
        accel: 220,
        grip: 0.94,
        hp: 210,
        colors: ['#e9e4d6', '#2b4a8a', '#4a4a46'],
        stripe: null,
        value: 750,
        mass: 1.9,
        exportValue: 2500,
        stations: { talk: 3, harbor: 1, crash: 1, off: 0.3 }
    },
    hauler: {
        name: 'DOCK HAULER',
        sprite: 'truck',
        w: 36,
        l: 72,
        maxSpeed: 330,
        accel: 190,
        grip: 0.95,
        hp: 300,
        colors: ['#a8431f', '#d98b1f', '#4a4a46', '#2b4a8a'],
        stripe: null,
        value: 900,
        mass: 2.8,
        exportValue: 2500,
        stations: { harbor: 3, talk: 1, crash: 1, off: 0.3 }
    },
    police: {
        name: 'COP CRUISER',
        sprite: 'police',
        w: 30,
        l: 56,
        maxSpeed: 525,
        accel: 390,
        grip: 0.92,
        hp: 175,
        colors: ['#1d2a44'],
        isPolice: true,
        value: 1500,
        mass: 1.1,
        stations: { nbpd: 1 }
    },
    // --- LEVEL 4 LAW: liveries are baked onto the truck / sports sprites at startup (vehicles.js) ---
    swat_van: {
        name: 'SWAT ENFORCER',
        sprite: 'truck',
        livery: 'swat',
        w: 34,
        l: 66,
        maxSpeed: 400,
        accel: 230,
        grip: 0.95,
        hp: 420,
        colors: ['#141a2b'],
        isPolice: true,
        isSwat: true,
        pursuitSpeed: 0.82,
        siren: 'wail',
        value: 2500,
        mass: 2.6,
        stations: { nbpd: 1 }
    },
    fbi_car: {
        name: 'FBI INTERCEPTOR',
        sprite: 'sports',
        livery: 'fbi',
        w: 30,
        l: 56,
        maxSpeed: 560,
        accel: 420,
        grip: 0.9,
        hp: 190,
        colors: ['#26282c'],
        isPolice: true,
        isFed: true,
        pursuitSpeed: 1.12,
        siren: 'yelp',
        value: 2200,
        mass: 1.1,
        stations: { nbpd: 1 }
    },
    // --- EMERGENCY SERVICES ---
    ambulance: {
        name: 'PARAMEDIC AMBULANCE',
        sprite: 'truck',
        livery: 'ambulance',
        w: 33,
        l: 64,
        maxSpeed: 380,
        accel: 240,
        grip: 0.94,
        hp: 230,
        colors: ['#f4f1ea'],
        isEmergency: true,
        siren: 'hilo',
        value: 900,
        mass: 2.0,
        stations: { talk: 1, off: 1 }
    },
    firetruck: {
        name: 'CITY FIRE ENGINE',
        sprite: 'truck',
        livery: 'firetruck',
        w: 36,
        l: 74,
        maxSpeed: 340,
        accel: 200,
        grip: 0.95,
        hp: 340,
        colors: ['#c0281f'],
        isEmergency: true,
        turret: true,
        siren: 'fire',
        value: 1200,
        mass: 3.0,
        stations: { talk: 1, off: 1 }
    },
    tank: {
        name: 'BATTLE TANK',
        sprite: 'tank_hull',
        w: 42,
        l: 68,
        maxSpeed: 260,
        accel: 260,
        grip: 0.97,
        hp: 900,
        colors: ['#56702f'],
        isTank: true,
        value: 5000,
        mass: 4,
        stations: { army: 1 }
    },
    // --- PR 25 ARCHETYPES (appended: archetype ids are indices into these keys) ---
    streetbike: {
        name: 'VOLT RS-600',
        sprite: 'streetbike',
        tint: true,
        w: 14,
        l: 40,
        maxSpeed: 560,
        accel: 430,
        grip: 0.88,
        steer: 1.35,
        armor: 1.15,
        landTol: 540, // the suspension soaks a normal bridge or roof jump
        hp: 80,
        colors: ['#d23a2a', '#2f6db5', '#e0a21b'],
        bike: true,
        lamps: 1,
        value: 900,
        mass: 0.45,
        exportValue: 4000,
        stations: { rush: 3, crash: 2, meter: 1, off: 0.3 }
    },
    armored_van: {
        name: 'STRONGBOX CV',
        sprite: 'armored_van',
        w: 34,
        l: 66,
        maxSpeed: 340,
        accel: 175,
        grip: 0.95,
        steer: 0.8,
        armor: 0.5,
        hp: 300, // armor 0.5 doubles it: ~600 effective, about 2.3x the old 260 hp box van
        tint: true,
        ownPalette: true,
        colors: ['#3a3f47', '#27384f', '#4b5a3a', '#8a7a3a'], // dark steel, navy, olive, gold-trim tan
        cashBags: true,
        value: 2000,
        mass: 3.2,
        exportValue: 0,
        stations: { talk: 2, crash: 1, off: 0.5 }
    },
    towtruck: {
        name: 'HOOKER WRECKER',
        sprite: 'towtruck',
        w: 35,
        l: 70,
        maxSpeed: 380,
        accel: 230,
        grip: 0.94,
        steer: 0.9,
        armor: 0.85,
        hp: 280,
        tint: true,
        ownPalette: true,
        colors: ['#d9a21b', '#c0281f', '#e9e4d6', '#2b4a8a'], // industrial yellow, red, white, blue cabs
        towHook: true,
        value: 1000,
        mass: 2.4,
        exportValue: 2500,
        stations: { harbor: 3, talk: 1, crash: 1, off: 0.3 }
    },
    unicorn: {
        name: 'NEON MANTA ZR',
        sprite: 'unicorn',
        w: 29,
        l: 58,
        maxSpeed: 610,
        accel: 470,
        grip: 0.93,
        steer: 1.1,
        hp: 170,
        tint: true,
        ownPalette: true,
        colors: ['#7a2bd6'], // the signature violet
        trophy: true,
        value: 5000,
        mass: 1.05,
        exportValue: 20000,
        stations: { rush: 3, meter: 2, off: 0.2 }
    }
};
