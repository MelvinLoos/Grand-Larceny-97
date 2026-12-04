import { CAR_TYPES, STATIONS } from '../config.js';
import { isOnScreen } from '../city.js';
import { surfaceAt } from '../river.js';
import { allocCar, freeCar } from '../ecs/cars.js';
import { Identity } from '../ecs/world.js';
import { camera, cars, mission, player, view, bays } from '../state.js';
import { CHUNKS_X, CHUNKS_Y, CHUNK_PX, TIER, chunkOf, chunks } from '../world/chunks.js';
import { colorId, colorStr } from '../world/colors.js';

// --- 3-tier simulation bubble (docs/ENGINE-SPEC.md §4) ---
// ACTIVE (60 Hz): the camera view + 640 px, and at least 1400 px around the player (the old spawn / recycle radii).
// WARM: out to 3200 px. MACRO: everything else. Hysteresis 256 px stops a car on a boundary flip-flopping.
export const ACTIVE_MARGIN = 640;
export const ACTIVE_RADIUS = 1400;
export const WARM_RADIUS = 3200;
export const HYST = 256;
export const WRECK_DECAY = 90; // sim seconds a pinned-by-nobody wreck smoulders off screen before it is removed
const SCAN_EVERY = 30; // ticks between tier scans (2 Hz)

// Distance of a point from the player (radius tests) and the margin by which it is inside the view rect
const inActive = (x, y, extra) => {
    if (Math.hypot(x - player.x, y - player.y) < ACTIVE_RADIUS + extra) return true;
    const hw = view.w / 2 / camera.zoom + ACTIVE_MARGIN + extra;
    const hh = view.h / 2 / camera.zoom + ACTIVE_MARGIN + extra;
    return Math.abs(x - camera.x) < hw && Math.abs(y - camera.y) < hh;
};
// `prev` is the tier it was in: leaving a tier needs HYST more distance than entering it
export function tierOf(x, y, prev = TIER.MACRO) {
    if (inActive(x, y, prev === TIER.ACTIVE ? HYST : 0)) return TIER.ACTIVE;
    const d = Math.hypot(x - player.x, y - player.y);
    return d < WARM_RADIUS + (prev <= TIER.WARM ? HYST : 0) ? TIER.WARM : TIER.MACRO;
}

// --- VEHICLE RECORDS: a parked car that left the active bubble, as a row of typed arrays ---
// (Float64 for now so rehydration is bit-exact; the 32 B packed form in the spec comes with saves.)
export const RF = { LIGHTS_ONLY: 1, MEDKIT_USED: 2, DEPLOYED: 4 }; // stranded / bombed / pinned cars never shelve
const CAP = 2048;
export const records = {
    used: new Uint8Array(CAP),
    next: new Int16Array(CAP), // next record in the same chunk, -1 = end
    x: new Float64Array(CAP),
    y: new Float64Array(CAP),
    angle: new Float64Array(CAP),
    hp: new Float64Array(CAP),
    maxHp: new Float64Array(CAP),
    burnT: new Float64Array(CAP),
    archetype: new Uint8Array(CAP),
    color: new Uint8Array(CAP),
    paletteId: new Int8Array(CAP),
    tires: new Uint8Array(CAP),
    crewCount: new Uint8Array(CAP),
    flags: new Uint8Array(CAP),
    station: new Uint8Array(CAP),
    legacyId: new Uint32Array(CAP),
    grimeSeed: new Uint32Array(CAP),
    level: new Uint8Array(CAP), // stacked floor (world/levels.js): a car parked on a garage deck comes back up there
    count: 0
};
const TYPE_KEYS = Object.keys(CAR_TYPES);
const STATION_KEYS = Object.keys(STATIONS);
export const hooks = { onDehydrate: null, onRehydrate: null, onDecay: null }; // test probes
let stats = { dehydrated: 0, rehydrated: 0, decayed: 0 };
export const tierStats = () => ({ ...stats, records: records.count });

export function clearTiers() {
    records.used.fill(0);
    records.count = 0;
    chunks.vehHead.fill(0);
    chunks.tier.fill(TIER.MACRO);
    stats = { dehydrated: 0, rehydrated: 0, decayed: 0 };
    ticks = 0;
}

// Anything that other systems hold a pointer to must stay a live object
function pinned(c) {
    if (c === player.inCar || c === mission.targetEntity || c === player.lastVehicle) return true;
    if (mission.pins && mission.pins.includes(c)) return true; // declarative mission spawns (runner pins every stage car)
    if (c.impounded) return true; // confiscated to a precinct impound bay: it must stay parked there
    if (c.towing || c.towedBy) return true; // both ends of a tow bar stay live objects
    if (c.onBarge) return true; // a car parked on the barge rides across town instead of being shelved mid-river
    if (
        c.missionCar ||
        c.rescue ||
        c.station ||
        c.roadblock ||
        c.dismount ||
        c.pursuit ||
        c.bombArmed ||
        c.sunk ||
        c.airborne
    )
        return true;
    for (const b of bays) if (b.car === c) return true;
    for (const o of cars) {
        const r = o.rescue;
        if (r && (r.target === c || r.targets?.includes?.(c))) return true;
    }
    return false;
}

function dehydrate(c, i) {
    let r = 0;
    while (r < CAP && records.used[r]) r++;
    if (r === CAP) return false; // table full: the car just stays live
    records.used[r] = 1;
    records.x[r] = c.x;
    records.y[r] = c.y;
    records.angle[r] = c.angle;
    records.hp[r] = c.hp;
    records.maxHp[r] = c.maxHp;
    records.burnT[r] = c.burnT;
    records.archetype[r] = TYPE_KEYS.indexOf(c.typeKey);
    records.color[r] = colorId(c.color);
    records.paletteId[r] = c.paletteID === null ? -1 : c.paletteID;
    records.tires[r] = c.poppedTires;
    records.crewCount[r] = c.crewCount;
    records.flags[r] =
        (c.lightsOnly ? RF.LIGHTS_ONLY : 0) | (c.medkitUsed ? RF.MEDKIT_USED : 0) | (c.deployed ? RF.DEPLOYED : 0);
    records.station[r] = STATION_KEYS.indexOf(c.radioStation);
    records.legacyId[r] = c.id;
    records.grimeSeed[r] = c._gs;
    records.level[r] = c.level;
    const ch = chunkOf(c.x, c.y);
    records.next[r] = chunks.vehHead[ch] - 1;
    chunks.vehHead[ch] = r + 1;
    records.count++;
    cars.splice(i, 1);
    freeCar(c);
    stats.dehydrated++;
    hooks.onDehydrate?.(records.x[r], records.y[r]);
    return true;
}

function release(r) {
    const ch = chunkOf(records.x[r], records.y[r]);
    let p = chunks.vehHead[ch] - 1;
    if (p === r) chunks.vehHead[ch] = records.next[r] + 1;
    else {
        while (p >= 0 && records.next[p] !== r) p = records.next[p];
        if (p >= 0) records.next[p] = records.next[r];
    }
    records.used[r] = 0;
    records.count--;
}

// Brings a record back as a parked car. No random draws: a rehydrated car is the car that left.
function rehydrate(r) {
    const typeKey = TYPE_KEYS[records.archetype[r]];
    const c = allocCar(typeKey);
    c.id = records.legacyId[r];
    c.x = records.x[r];
    c.y = records.y[r];
    c.angle = c.turretAngle = c.targetAngle = records.angle[r];
    const surf = surfaceAt(c.x, c.y, records.level[r]);
    c.z = surf.z;
    c.level = surf.level;
    c.onBridge = surf.deck && !surf.barge;
    c.onRamp = surf.ramp;
    c.onBarge = surf.barge;
    c.hp = records.hp[r];
    c.maxHp = records.maxHp[r];
    c.burnT = records.burnT[r];
    c.color = colorStr[records.color[r]];
    c.paletteID = records.paletteId[r] < 0 ? null : records.paletteId[r];
    c.poppedTires = records.tires[r];
    c.crewCount = records.crewCount[r];
    const f = records.flags[r];
    c.lightsOnly = !!(f & RF.LIGHTS_ONLY);
    c.medkitUsed = !!(f & RF.MEDKIT_USED);
    c.deployed = !!(f & RF.DEPLOYED);
    c._gs = records.grimeSeed[r];
    c.aiMode = 'parked';
    c.driver = false;
    c.roadDir = c.nextRoadDir = Math.round(c.angle / (Math.PI / 2)) & 3;
    c.radioStation = STATION_KEYS[records.station[r]];
    release(r);
    Identity.tier[c.eid] = TIER.ACTIVE;
    cars.push(c);
    stats.rehydrated++;
    hooks.onRehydrate?.(c.x, c.y);
    return c;
}

let ticks = 0;
// Runs from update(): classifies cars, retires old wrecks, shelves far parked cars, wakes shelved ones that came
// into range. Nothing here draws random numbers, and nothing changes while its position is on screen.
export function updateTiers() {
    if (++ticks % SCAN_EVERY) return;
    // chunk tiers (a chunk is ACTIVE when its nearest point is inside the active bubble)
    for (let cy = 0; cy < CHUNKS_Y; cy++)
        for (let cx = 0; cx < CHUNKS_X; cx++) {
            const i = cy * CHUNKS_X + cx;
            const x = Math.max(cx * CHUNK_PX, Math.min((cx + 1) * CHUNK_PX, player.x));
            const y = Math.max(cy * CHUNK_PX, Math.min((cy + 1) * CHUNK_PX, player.y));
            chunks.tier[i] = tierOf(x, y, chunks.tier[i]);
        }
    for (let i = cars.length - 1; i >= 0; i--) {
        const c = cars[i];
        const t = tierOf(c.x, c.y, Identity.tier[c.eid]);
        Identity.tier[c.eid] = t;
        if (c.hp <= 0) {
            // wrecks: count down off screen, then they leave the world (fixes the unbounded cars[] growth)
            c.wreckT = (c.wreckT ?? 0) + SCAN_EVERY / 60;
            if (c.wreckT >= WRECK_DECAY && !isOnScreen(c.x, c.y, 200) && !pinned(c)) {
                cars.splice(i, 1);
                freeCar(c);
                stats.decayed++;
                hooks.onDecay?.(c.x, c.y);
            }
            continue;
        }
        if (t === TIER.ACTIVE || c.aiMode !== 'parked' || isOnScreen(c.x, c.y, 200) || pinned(c)) continue;
        if (c.stranded || c.hasBomb) continue; // officers / the bomb timer keep pointers to these
        dehydrate(c, i);
    }
    if (!records.count) return;
    for (let r = 0; r < CAP; r++) {
        if (!records.used[r]) continue;
        const x = records.x[r];
        const y = records.y[r];
        if (tierOf(x, y, TIER.MACRO) !== TIER.ACTIVE || isOnScreen(x, y, 120)) continue;
        rehydrate(r);
    }
}
