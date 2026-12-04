import { addComponent, addEntity, createWorld, query, removeEntity } from 'bitecs';
import { MAX_EID, bumpGen, refOf } from './refs.js';

// The one ECS world. Components are plain structure-of-arrays objects indexed by entity id (bitECS "bring your own
// arrays"): no JS references in hot data. Anything that has to match the legacy simulation bit for bit while the
// migration is in flight (Position, Velocity, Lifetime) is Float64; render-only data is Float32.
export const world = createWorld();

const f64 = () => new Float64Array(MAX_EID);
const f32 = () => new Float32Array(MAX_EID);

export const KIND = { NONE: 0, BULLET: 1, CAR: 2, PED: 3, PLAYER: 4 };

export const Identity = {
    kind: new Uint8Array(MAX_EID),
    seq: new Uint32Array(MAX_EID), // spawn order
    tier: new Uint8Array(MAX_EID), // sim tier (world/chunks TIER: ACTIVE / WARM / MACRO)
    legacyId: new Uint32Array(MAX_EID) // the old per-car id (audio and recycling keep identity through it)
};
export const Position = { x: f64(), y: f64(), z: f64() };
export const PrevPosition = { x: f32(), y: f32(), z: f32(), angle: f32() }; // render interpolation
export const Velocity = { vx: f64(), vy: f64(), vz: f64() };
export const Lifetime = { t: f64() };
export const Projectile = {
    weapon: new Uint8Array(MAX_EID), // WEAPONS index
    damage: f32(),
    radius: f32(),
    ownerRef: new Uint32Array(MAX_EID), // Ref of the shooter (reserved, 0 = unknown)
    flags: new Uint8Array(MAX_EID),
    fuse: f32(), // PR 21: seconds left before a lobbed grenade detonates (0 = no fuse)
    level: new Uint8Array(MAX_EID) // the stacked floor it was fired on: it only hits things on that level
};
export const PJ = { EXPLOSIVE: 1, FROM_PLAYER: 2, ELEVATED: 4, LOB: 8, FLAME: 16 }; // Projectile.flags

let spawnSeq = 0;
export const nextSeq = () => ++spawnSeq;

// --- BULLETS (the first migrated entity kind) ---
export const BULLET_CAP = 512;
let liveBullets = 0;

// LegacyView: `bullets` stays a plain array of plain objects (spawn order) for the renderer, the interpolator and
// older code. Each object mirrors one bullet entity and is refreshed after every step; the ECS arrays are the truth.
export const bullets = [];
const viewPool = [];

export function spawnBullet(
    x,
    y,
    vx,
    vy,
    damage,
    explosive,
    fromPlayer,
    life,
    weapon = 0,
    elevated = false,
    opts = null
) {
    if (liveBullets >= BULLET_CAP) return 0;
    const e = addEntity(world);
    if (e >= MAX_EID) {
        removeEntity(world, e);
        return 0;
    }
    const lob = !!opts?.lob;
    const flame = !!opts?.flame;
    const z = opts?.z ?? 0;
    const vz = opts?.vz ?? 0;
    addComponent(world, e, Identity);
    addComponent(world, e, Position);
    addComponent(world, e, PrevPosition);
    addComponent(world, e, Velocity);
    addComponent(world, e, Lifetime);
    addComponent(world, e, Projectile);
    Identity.kind[e] = KIND.BULLET;
    Identity.seq[e] = nextSeq();
    Position.x[e] = x;
    Position.y[e] = y;
    Position.z[e] = z;
    PrevPosition.x[e] = x;
    PrevPosition.y[e] = y;
    PrevPosition.z[e] = z;
    Velocity.vx[e] = vx;
    Velocity.vy[e] = vy;
    Velocity.vz[e] = vz;
    Lifetime.t[e] = life;
    Projectile.weapon[e] = weapon;
    Projectile.damage[e] = damage;
    Projectile.ownerRef[e] = 0;
    Projectile.fuse[e] = opts?.fuse ?? 0;
    Projectile.level[e] = opts?.level ?? 0;
    Projectile.flags[e] =
        (explosive ? PJ.EXPLOSIVE : 0) |
        (fromPlayer ? PJ.FROM_PLAYER : 0) |
        (elevated ? PJ.ELEVATED : 0) |
        (lob ? PJ.LOB : 0) |
        (flame ? PJ.FLAME : 0);
    liveBullets++;

    const v = viewPool.pop() ?? {};
    v.eid = e;
    v.x = x;
    v.y = y;
    v.z = z;
    v.vx = vx;
    v.vy = vy;
    v.damage = damage;
    v.weapon = weapon;
    v.explosive = !!explosive;
    v.lob = lob;
    v.flame = flame;
    v.level = opts?.level ?? 0;
    v.fromPlayer = !!fromPlayer;
    v.life = life;
    v.px0 = undefined; // drawn where it is until it has a previous pose
    v.py0 = undefined;
    bullets.push(v);
    return e;
}

export function removeBullet(e) {
    const i = bullets.findIndex((v) => v.eid === e);
    if (i >= 0) viewPool.push(bullets.splice(i, 1)[0]);
    Identity.kind[e] = KIND.NONE;
    removeEntity(world, e);
    bumpGen(e);
    liveBullets--;
}

export const bulletRef = (e) => refOf(e);
export const liveBulletCount = () => liveBullets;

// Eids of all live bullets in the order the legacy array processed them: newest first. Copies bitECS's live query
// array (it reshuffles on every removal) into a reused buffer and sorts it by spawn sequence.
const order = [];
export function bulletsNewestFirst() {
    const q = query(world, [Projectile]);
    order.length = q.length;
    for (let i = 0; i < q.length; i++) order[i] = q[i];
    // insertion sort, descending seq: a handful of bullets, nearly sorted already
    for (let i = 1; i < order.length; i++) {
        const e = order[i];
        const s = Identity.seq[e];
        let j = i - 1;
        while (j >= 0 && Identity.seq[order[j]] < s) {
            order[j + 1] = order[j];
            j--;
        }
        order[j + 1] = e;
    }
    return order;
}

// Previous pose stamp, once per sim step before anything moves (the renderer lerps from it)
export function stampBulletsPrev() {
    const q = query(world, [Projectile]);
    for (let i = 0; i < q.length; i++) {
        const e = q[i];
        PrevPosition.x[e] = Position.x[e];
        PrevPosition.y[e] = Position.y[e];
        PrevPosition.z[e] = Position.z[e];
    }
}

// Refreshes every view object from the entity arrays
export function syncBulletView() {
    for (let i = 0; i < bullets.length; i++) {
        const v = bullets[i];
        const e = v.eid;
        v.x = Position.x[e];
        v.y = Position.y[e];
        v.z = Position.z[e];
        v.life = Lifetime.t[e];
        v.px0 = PrevPosition.x[e];
        v.py0 = PrevPosition.y[e];
    }
}

export function clearBullets() {
    for (const e of Array.from(bulletsNewestFirst())) removeBullet(e);
    bullets.length = 0;
}
