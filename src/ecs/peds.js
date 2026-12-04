import { addComponent, addEntity, removeEntity } from 'bitecs';
import { colorId, colorStr } from '../world/colors.js';
import { temperOf } from '../sim/human.js';
import { bit, en, installFields, num, snapshotFields } from './accessors.js';
import { AgentAI, Elevation, Rotation } from './cars.js';
import { MAX_EID, bumpGen } from './refs.js';
import { Identity, KIND, Position, PrevPosition, nextSeq, world } from './world.js';

// --- PED COMPONENTS (structure of arrays, indexed by entity id; Float64 while the migration is in flight) ---
const f64 = () => new Float64Array(MAX_EID);
const u8 = () => new Uint8Array(MAX_EID);

export const ROLES = ['civilian', 'cop', 'swat', 'fed', 'medic', 'gangster', 'hallelujah', 'boss', 'guard'];
export const Character = {
    role: u8(),
    shirt: u8(),
    hair: u8(),
    skin: u8(),
    speed: f64(),
    traitSeed: new Uint32Array(MAX_EID), // PR 15: innate awareness/temperament seed (see sim/human.js)
    temper: u8() // 0 cautious / 1 average / 2 reckless, fixed at spawn from traitSeed
};
export const Health = {
    hp: f64(),
    maxHp: f64(),
    armor: f64(),
    breath: f64(),
    hurtCd: f64(), // player: carHitT; peds: seconds of impact immunity after a hull hit (PR 15)
    knockdownT: f64(), // peds: seconds left lying on the ground after a fender-bender (PR 15)
    flags: u8()
};
export const Loadout = { fireT: f64(), burst: u8(), slot: u8(), jailCards: u8() }; // legacy shootTimer / burst; slot = player weaponIdx
export const LawOfficer = { flags: u8(), freezeT: f64(), arrestT: f64(), pullT: f64() };
export const Knockback = { kbx: f64(), kby: f64() };
export const FactionMember = { turf: new Int8Array(MAX_EID), hostileT: f64() };
export const Anim = { phase: f64() }; // walk-cycle phase, advanced by the renderer

export const HF = { DROWNED: 1, SWIMMING: 2 }; // Health.flags
export const AIF = { RETREAT: 1 }; // AgentAI.flags
export const LOF = { PROVOKED: 1, CLOSE_SEEN: 2 }; // LawOfficer.flags

const ALL_ARRAYS = [
    ...Object.values(Position),
    ...Object.values(PrevPosition),
    ...Object.values(Rotation),
    ...Object.values(Character),
    ...Object.values(Health),
    ...Object.values(AgentAI),
    ...Object.values(Loadout),
    ...Object.values(LawOfficer),
    ...Object.values(Knockback),
    ...Object.values(FactionMember),
    ...Object.values(Anim),
    ...Object.values(Elevation)
];
const COMPONENTS = [
    Identity,
    Position,
    PrevPosition,
    Rotation,
    Character,
    Health,
    AgentAI,
    Loadout,
    LawOfficer,
    Knockback,
    FactionMember,
    Anim,
    Elevation
];

// A look colour: 0 is "never set" (the old object simply lacked the property), so it reads back as undefined
const look = (arr) => ({
    get: (e) => (arr[e] ? colorStr[arr[e]] : undefined),
    set: (e, v) => void (arr[e] = v ? colorId(v) : 0)
});

const FIELDS = {
    x: num(Position.x),
    y: num(Position.y),
    z: num(Position.z), // 0 on the ground plane; the deck height while standing on level 1+
    level: num(Elevation.level),
    angle: num(Rotation.angle),
    speed: num(Character.speed),
    role: en(Character.role, ROLES, 'ped role'),
    color: look(Character.shirt),
    hair: look(Character.hair),
    skin: look(Character.skin),
    hp: num(Health.hp),
    hurtCd: num(Health.hurtCd),
    knockdownT: num(Health.knockdownT),
    traitSeed: num(Character.traitSeed),
    temper: num(Character.temper),
    drowned: bit(Health.flags, HF.DROWNED),
    panicTimer: num(AgentAI.panicT),
    wpT: num(AgentAI.wpT),
    waypointIdx: num(AgentAI.wpIdx),
    leaderIdx: num(AgentAI.leaderIdx),
    retreat: bit(AgentAI.flags, AIF.RETREAT),
    shootTimer: num(Loadout.fireT),
    burst: num(Loadout.burst),
    provoked: bit(LawOfficer.flags, LOF.PROVOKED),
    closeSeen: bit(LawOfficer.flags, LOF.CLOSE_SEEN),
    freezeT: num(LawOfficer.freezeT),
    arrestT: num(LawOfficer.arrestT),
    pullT: num(LawOfficer.pullT),
    kbx: num(Knockback.kbx),
    kby: num(Knockback.kby),
    turf: num(FactionMember.turf),
    hostileTimer: num(FactionMember.hostileT),
    _ph: num(Anim.phase)
};
const FIELD_NAMES = Object.keys(FIELDS);

// Pedestrian view: hot scalars live in the arrays; JS references (cruiser, roadblock, cover point, medic job,
// patrol waypoint) and render-only caches stay on the wrapper until their systems migrate.
class Ped {
    constructor(eid) {
        this.eid = eid;
        this.cruiser = undefined;
        this.rb = undefined;
        this.cover = undefined;
        this.job = undefined;
        this.wp = undefined;
        this._px = undefined;
        this._py = undefined;
        this.px0 = undefined;
        this.py0 = undefined;
        this.pa0 = undefined;
    }
}
installFields(Ped, FIELDS);

export function allocPed() {
    const eid = addEntity(world);
    if (eid >= MAX_EID) {
        removeEntity(world, eid);
        throw new Error('Entity table full');
    }
    for (const c of COMPONENTS) addComponent(world, eid, c);
    for (const a of ALL_ARRAYS) a[eid] = 0;
    // A recycled entity id must never start out stunned or immune from its last life
    Health.hurtCd[eid] = 0;
    Health.knockdownT[eid] = 0;
    Identity.kind[eid] = KIND.PED;
    Identity.seq[eid] = nextSeq();
    // Deterministic innate temperament from the entity's own sequence number: no simRand() draw (PR 15)
    const seed = Math.imul(Identity.seq[eid], 0x9e3779b1) >>> 0;
    Character.traitSeed[eid] = seed;
    Character.temper[eid] = temperOf(seed);
    return new Ped(eid);
}

// Builds a ped from the same object literal the old code pushed into `peds`. The literal (and so the order its
// random draws happen in) stays at the call site; known fields land in the arrays, anything else on the wrapper.
/**
 * @returns {import('../types.js').Ped}
 */
export function newPed(fields) {
    const p = allocPed();
    for (const k in fields) p[k] = fields[k];
    return p;
}

// Releases the entity; the wrapper stays behind as a plain snapshot for anything still holding it (a mission
// target, a medic job, an officer's partner), exactly like a ped object that left the old array.
export function freePed(p) {
    const eid = p.eid;
    if (!eid) return;
    snapshotFields(p, FIELD_NAMES);
    p.eid = 0;
    Identity.kind[eid] = KIND.NONE;
    removeEntity(world, eid);
    bumpGen(eid);
}
