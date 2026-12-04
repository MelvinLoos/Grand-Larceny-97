import { addComponent, addEntity, removeEntity } from 'bitecs';
import { CAR_TYPES, STATIONS } from '../config.js';
import { colorId, colorStr } from '../world/colors.js';
import { bit, bool, en, installFields, num, snapshotFields } from './accessors.js';
import { Identity, KIND, Position, PrevPosition, Velocity, nextSeq, world } from './world.js';
import { MAX_EID, bumpGen } from './refs.js';

// --- CAR COMPONENTS (structure of arrays, indexed by entity id) ---
// Everything that has to behave bit for bit like the legacy JS numbers while the migration is in flight is Float64.
const f64 = () => new Float64Array(MAX_EID);
const u8 = () => new Uint8Array(MAX_EID);

export const Rotation = { angle: f64(), angVel: f64() }; // angVel = the airborne yaw rate (legacy `spin`)
export const Vehicle = {
    archetype: u8(),
    colorIdx: u8(),
    paletteId: new Int8Array(MAX_EID),
    grimeSeed: new Uint32Array(MAX_EID)
};
export const Drive = { speed: f64(), throttle: f64(), slip: f64(), cruiseSpeed: f64(), handbrake: u8() };
export const VehicleDamage = {
    hp: f64(),
    maxHp: f64(),
    doorT: f64(),
    smokeT: f64(), // legacy burnTimer: time spent smoking
    fireT: f64(), // legacy burnT: wreck fire left
    scrapeT: f64(),
    crashCd: f64(), // sim-clock time of the last crash sound
    tires: u8(), // bits 0..3 = FL FR RL RR popped
    flags: new Uint16Array(MAX_EID)
};
export const Gadgets = {
    flags: u8(),
    station: u8(),
    hornCd: f64(),
    hornAt: f64(), // sim-clock time of the last horn (0 = never): nearby distracted peds snap awake (PR 15)
    bombState: u8(),
    bombT: f64(),
    beepT: f64()
};
export const Turret = { angle: f64(), targetAngle: f64() };
export const Crew = { flags: u8(), crewCount: u8(), deployT: f64() };
export const TrafficNav = {
    roadDir: u8(),
    nextRoadDir: u8(),
    intersectKey: new Int32Array(MAX_EID),
    turnCd: f64(),
    stuckT: f64(),
    reverseT: f64()
};
export const Pursuit = { flags: u8(), role: u8(), pinT: f64() };
export const AgentAI = {
    mode: u8(), // cars: AI_MODES index
    panicT: f64(), // peds: seconds of panic left
    wpT: f64(), // peds: seconds until the idle waypoint is re-rolled
    wpIdx: u8(), // peds: conga / patrol waypoint index
    leaderIdx: new Int16Array(MAX_EID), // peds: conga leader (-1 = none)
    flags: u8() // peds: AIF bits
};
// level: discrete stacked floor (0 = the ground plane, 1+ = a deck in world/levels.js); z stays the continuous height
export const Elevation = { flags: u8(), sink: f64(), level: u8() };

export const VDF = { MEDKIT_USED: 1, SERVICE_LOCK: 2, MISSION_CAR: 4, DESPAWN: 8, IMPOUNDED: 16 }; // VehicleDamage.flags
export const GF = { SIREN_ON: 1, LIGHTS_ONLY: 2, HEADLIGHTS_OFF: 4 }; // Gadgets.flags
export const CRF = { HAS_DRIVER: 1, DEPLOYED: 2 }; // Crew.flags
export const PUF = { ACTIVE: 1, STRANDED: 2 }; // Pursuit.flags
export const ELF = { AIRBORNE: 1, ON_BRIDGE: 2, ON_RAMP: 4, SUNK: 8, ON_BARGE: 16, RAMP_BASCULE: 32 }; // Elevation.flags
export const BOMB = { NONE: 0, FITTED: 1, ARMED: 2 };
export const AI_MODES = [
    'traffic',
    'parked',
    'police',
    'player',
    'target',
    'rescue',
    'return_home',
    'parking',
    'unparking'
];
const ROLES = ['chase', 'cutoff'];
const STATION_KEYS = Object.keys(STATIONS);
const ARCH_KEYS = Object.keys(CAR_TYPES);
const ARCH_INDEX = Object.fromEntries(ARCH_KEYS.map((k, i) => [k, i]));

const ALL_ARRAYS = [
    ...Object.values(Position),
    ...Object.values(PrevPosition),
    ...Object.values(Velocity),
    ...Object.values(Rotation),
    ...Object.values(Vehicle),
    ...Object.values(Drive),
    ...Object.values(VehicleDamage),
    ...Object.values(Gadgets),
    ...Object.values(Turret),
    ...Object.values(Crew),
    ...Object.values(TrafficNav),
    ...Object.values(Pursuit),
    ...Object.values(AgentAI),
    ...Object.values(Elevation)
];
const COMPONENTS = [
    Identity,
    Position,
    PrevPosition,
    Velocity,
    Rotation,
    Vehicle,
    Drive,
    VehicleDamage,
    Gadgets,
    Turret,
    Crew,
    TrafficNav,
    Pursuit,
    AgentAI,
    Elevation
];

// --- LEGACY VIEW: a stable object per car whose properties read and write the arrays directly ---
// Old code keeps saying `c.x += ...`, `c.hp <= 0`, `c === player.inCar`; the arrays are always the truth, so there is
// nothing to sync and nothing to clobber. Object-valued fields that hold JS references (rescue job, roadblock,
// dismount, jump, grime canvas) stay on the wrapper until their systems migrate.
const FIELDS = {
    id: num(Identity.legacyId),
    x: num(Position.x),
    y: num(Position.y),
    z: num(Position.z),
    vx: num(Velocity.vx),
    vy: num(Velocity.vy),
    vz: num(Velocity.vz),
    angle: num(Rotation.angle),
    spin: num(Rotation.angVel),
    speed: num(Drive.speed),
    throttle: num(Drive.throttle),
    slip: num(Drive.slip),
    cruiseSpeed: num(Drive.cruiseSpeed),
    handbrake: bool(Drive.handbrake),
    hp: num(VehicleDamage.hp),
    maxHp: num(VehicleDamage.maxHp),
    doorT: num(VehicleDamage.doorT),
    burnTimer: num(VehicleDamage.smokeT),
    burnT: num(VehicleDamage.fireT),
    scrapeT: num(VehicleDamage.scrapeT),
    crashAt: num(VehicleDamage.crashCd),
    poppedTires: num(VehicleDamage.tires),
    medkitUsed: bit(VehicleDamage.flags, VDF.MEDKIT_USED),
    serviceLock: bit(VehicleDamage.flags, VDF.SERVICE_LOCK),
    missionCar: bit(VehicleDamage.flags, VDF.MISSION_CAR),
    despawn: bit(VehicleDamage.flags, VDF.DESPAWN),
    impounded: bit(VehicleDamage.flags, VDF.IMPOUNDED),
    sirenOn: bit(Gadgets.flags, GF.SIREN_ON),
    lightsOnly: bit(Gadgets.flags, GF.LIGHTS_ONLY),
    headlightsOff: bit(Gadgets.flags, GF.HEADLIGHTS_OFF),
    radioStation: en(Gadgets.station, STATION_KEYS, 'radio station'),
    honkCooldown: num(Gadgets.hornCd),
    hornAt: num(Gadgets.hornAt),
    bombTimer: num(Gadgets.bombT),
    bombBeep: num(Gadgets.beepT),
    // bombState: NONE -> FITTED (hasBomb) -> ARMED (bombArmed); detonating clears bombArmed then hasBomb
    hasBomb: {
        get: (e) => Gadgets.bombState[e] >= BOMB.FITTED,
        set: (e, v) => void (Gadgets.bombState[e] = v ? Math.max(Gadgets.bombState[e], BOMB.FITTED) : BOMB.NONE)
    },
    bombArmed: {
        get: (e) => Gadgets.bombState[e] === BOMB.ARMED,
        set: (e, v) => {
            if (v) Gadgets.bombState[e] = BOMB.ARMED;
            else if (Gadgets.bombState[e] === BOMB.ARMED) Gadgets.bombState[e] = BOMB.FITTED;
        }
    },
    turretAngle: num(Turret.angle),
    targetAngle: num(Turret.targetAngle),
    driver: bit(Crew.flags, CRF.HAS_DRIVER),
    deployed: bit(Crew.flags, CRF.DEPLOYED),
    crewCount: num(Crew.crewCount),
    deployT: num(Crew.deployT),
    roadDir: num(TrafficNav.roadDir),
    nextRoadDir: num(TrafficNav.nextRoadDir),
    intersectKey: num(TrafficNav.intersectKey),
    turnCooldown: num(TrafficNav.turnCd),
    stuckTimer: num(TrafficNav.stuckT),
    reverseTimer: num(TrafficNav.reverseT),
    pursuit: bit(Pursuit.flags, PUF.ACTIVE),
    stranded: bit(Pursuit.flags, PUF.STRANDED),
    pursuitRole: en(Pursuit.role, ROLES, 'pursuit role'),
    pinT: num(Pursuit.pinT),
    aiMode: en(AgentAI.mode, AI_MODES, 'aiMode'),
    airborne: bit(Elevation.flags, ELF.AIRBORNE),
    onBridge: bit(Elevation.flags, ELF.ON_BRIDGE),
    onRamp: bit(Elevation.flags, ELF.ON_RAMP),
    onBarge: bit(Elevation.flags, ELF.ON_BARGE), // standing on the river barge deck (carried by its dx/dy)
    rampBascule: bit(Elevation.flags, ELF.RAMP_BASCULE), // the ramp under the wheels is a lifting bascule leaf
    sunk: bit(Elevation.flags, ELF.SUNK),
    sink: num(Elevation.sink),
    level: num(Elevation.level),
    _gs: num(Vehicle.grimeSeed),
    // derived / enum-backed
    color: { get: (e) => colorStr[Vehicle.colorIdx[e]], set: (e, v) => void (Vehicle.colorIdx[e] = colorId(v)) },
    paletteID: {
        get: (e) => (Vehicle.paletteId[e] < 0 ? null : Vehicle.paletteId[e]),
        set: (e, v) => void (Vehicle.paletteId[e] = v === null || v === undefined ? -1 : v)
    },
    typeKey: {
        get: (e) => ARCH_KEYS[Vehicle.archetype[e]],
        set: (e, v) => void (Vehicle.archetype[e] = ARCH_INDEX[v])
    }
};
const FIELD_NAMES = [...Object.keys(FIELDS), 'spec'];

class Car {
    constructor(eid) {
        this.eid = eid;
        // cold side data: JS references that have no typed-array form yet
        this.rescue = null;
        this.roadblock = null;
        this.dismount = null;
        this.jump = null;
        // civic station ownership (see sim/fleet.js): `station` is the fleet slot that owns this rig,
        // `returnHome` is the 2-stage drive-home job while aiMode === 'return_home'. Both stay NON-enumerable so the
        // station<->car back-reference never turns a car into a circular structure for JSON snapshots.
        Object.defineProperty(this, 'station', { value: null, writable: true, enumerable: false, configurable: true });
        Object.defineProperty(this, 'returnHome', {
            value: null,
            writable: true,
            enumerable: false,
            configurable: true
        });
        // tow truck hook (see sim/tow.js): the car being dragged / the truck dragging this one. Non-enumerable for the
        // same reason as `station`: the pair must never become a circular structure for JSON snapshots.
        for (const k of ['towing', 'towedBy'])
            Object.defineProperty(this, k, { value: null, writable: true, enumerable: false, configurable: true });
        this._grime = undefined;
        // interpolation stamps written by sim/interp.js
        this.px0 = undefined;
        this.py0 = undefined;
        this.pa0 = undefined;
    }
    get spec() {
        return CAR_TYPES[ARCH_KEYS[Vehicle.archetype[this.eid]]];
    }
}
installFields(Car, FIELDS);

// A new car entity with every component zeroed (callers then set the real values: see entities.initCar)
export function allocCar(typeKey) {
    const eid = addEntity(world);
    if (eid >= MAX_EID) {
        removeEntity(world, eid);
        throw new Error('Entity table full');
    }
    for (const c of COMPONENTS) addComponent(world, eid, c);
    for (const a of ALL_ARRAYS) a[eid] = 0;
    Identity.kind[eid] = KIND.CAR;
    Identity.seq[eid] = nextSeq();
    Identity.legacyId[eid] = 0;
    Vehicle.archetype[eid] = ARCH_INDEX[typeKey];
    Vehicle.paletteId[eid] = -1;
    TrafficNav.intersectKey[eid] = -1;
    VehicleDamage.crashCd[eid] = -1e9; // no crash sound heard yet
    return new Car(eid);
}

// Releases the entity. The wrapper stays valid for anything still holding it (a cruiser an officer points at, a
// mission target) as a plain snapshot of its last state, exactly like a car object that left the old array.
export function freeCar(c) {
    const eid = c.eid;
    if (!eid) return;
    // a freed car lets go of its hook partner (the truck's beacon goes out with it)
    if (c.towing) {
        c.towing.towedBy = null;
        c.towing = null;
        c.lightsOnly = false;
    }
    if (c.towedBy) {
        c.towedBy.towing = null;
        c.towedBy.lightsOnly = false;
        c.towedBy = null;
    }
    snapshotFields(c, FIELD_NAMES);
    c.eid = 0;
    Identity.kind[eid] = KIND.NONE;
    removeEntity(world, eid);
    bumpGen(eid);
}

export const isCarEntity = (c) => c.eid > 0;

// Shared visual/stealth predicate: a driven car with its headlamps on (AI cars always light up; only the player cuts them)
export const headlightsLit = (c) => !!c.driver && !c.headlightsOff;
