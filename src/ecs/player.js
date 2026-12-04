import { addComponent, addEntity, removeEntity } from 'bitecs';
import { START_AMMO } from '../config.js';
import { installFields, num, bit, en } from './accessors.js';
import { Anim, HF, Health, Loadout } from './peds.js';
import { Elevation, Rotation } from './cars.js';
import { MAX_EID } from './refs.js';
import { Identity, KIND, Position, PrevPosition, Velocity, nextSeq, world } from './world.js';

// The player is one ECS entity (kind PLAYER) behind the same write-through wrapper the cars and peds use, so the
// rest of the game keeps saying `player.hp -= 5`. Cold JS references (inCar, render stamps) stay on the wrapper.
const f64 = () => new Float64Array(MAX_EID);
export const AMMO_SLOTS = 8; // the full eight-slot weapon bar (PR 21)
export const DEAD_REASONS = ['', 'WASTED!', 'BUSTED!'];

export const PlayerState = {
    score: f64(), // arcade Mayhem score (PTS): never decreases, scaled by multiplier
    cash: f64(), // spendable wallet ($): earned from physical pickups/jobs/exports, spent at shops & respawns
    comboTimer: f64(), // seconds left on the PTS pop-under hold (armed by addScore, reset on death)
    multiplier: f64(),
    wanted: f64(),
    unseenT: f64(),
    probation: f64(),
    probationWanted: f64(),
    deadT: f64(),
    hpSeen: f64(),
    deadReason: new Uint8Array(MAX_EID),
    district: new Int8Array(MAX_EID)
};
export const ArrestState = { exitGrace: f64() };
export const PlayerLoadout = { ammo: new Float64Array(MAX_EID * AMMO_SLOTS) }; // Infinity stored natively

const FIELDS = {
    x: num(Position.x),
    y: num(Position.y),
    z: num(Position.z), // 0 on the ground plane; the deck height while standing on level 1+
    level: num(Elevation.level),
    vx: num(Velocity.vx),
    vy: num(Velocity.vy),
    angle: num(Rotation.angle),
    hp: num(Health.hp),
    maxHp: num(Health.maxHp),
    armor: num(Health.armor),
    breath: num(Health.breath),
    carHitT: num(Health.hurtCd),
    swimming: bit(Health.flags, HF.SWIMMING),
    weaponIdx: num(Loadout.slot),
    jailCards: num(Loadout.jailCards),
    fireTimer: num(Loadout.fireT),
    walkCycle: num(Anim.phase),
    hpSeen: num(PlayerState.hpSeen),
    score: num(PlayerState.score),
    cash: num(PlayerState.cash),
    comboTimer: num(PlayerState.comboTimer),
    multiplier: num(PlayerState.multiplier),
    wanted: num(PlayerState.wanted),
    unseenTimer: num(PlayerState.unseenT),
    probation: num(PlayerState.probation),
    probationWanted: num(PlayerState.probationWanted),
    deadTimer: num(PlayerState.deadT),
    deadReason: en(PlayerState.deadReason, DEAD_REASONS, 'deadReason'),
    currentDistrict: num(PlayerState.district),
    exitGrace: num(ArrestState.exitGrace)
};

class Player {
    constructor(eid) {
        this.eid = eid;
        this.inCar = null;
        this.lastVehicle = null; // car to impound if a BUSTED! lands (set by triggerWastedOrBusted)
        this.lastDrivenCar = null; // the last car stepped out of, for the exitGrace arrest window
        this.lowReady = false; // visual-only indoor holstered stance (weaponIdx untouched)
        this.lastFireAt = -9; // sim clock of the last player shot (clears low-ready)
        this._lastWC = undefined;
        this._ammo = PlayerLoadout.ammo.subarray(eid * AMMO_SLOTS, eid * AMMO_SLOTS + AMMO_SLOTS);
        this.px0 = undefined;
        this.py0 = undefined;
        this.pa0 = undefined;
    }
    get ammo() {
        return this._ammo;
    }
    set ammo(v) {
        for (let i = 0; i < AMMO_SLOTS; i++) this._ammo[i] = v[i] ?? 0;
    }
}
installFields(Player, FIELDS);

export function createPlayer() {
    const eid = addEntity(world);
    if (eid >= MAX_EID) {
        removeEntity(world, eid);
        throw new Error('Entity table full');
    }
    for (const c of [Identity, Position, PrevPosition, Velocity, Rotation, Health, Loadout, Anim, Elevation])
        addComponent(world, eid, c);
    Identity.kind[eid] = KIND.PLAYER;
    Identity.seq[eid] = nextSeq();
    const p = new Player(eid);
    p.x = p.y = p.z = p.level = p.vx = p.vy = p.angle = 0;
    p.hp = p.maxHp = p.hpSeen = 100;
    p.armor = 25;
    p.breath = 3.5;
    p.multiplier = 1;
    p.weaponIdx = 1;
    p.ammo = START_AMMO.slice();
    p.jailCards = 0;
    p.currentDistrict = -1;
    for (const k of [
        'score',
        'cash',
        'comboTimer',
        'wanted',
        'unseenTimer',
        'fireTimer',
        'deadTimer',
        'walkCycle',
        'probation',
        'probationWanted',
        'carHitT',
        'exitGrace'
    ])
        p[k] = 0;
    p.swimming = false;
    p.deadReason = '';
    return p;
}
