// @ts-check

import { isLaw } from './config.js';
import { D_DOWNTOWN, D_HARBOR, D_MIDTOWN, D_PARKSIDE, getDistrictAt } from './districts.js';
import { Identity } from './ecs/world.js';
import { simClock } from './sim/clock.js';
import { pickups } from './state.js';

// --- PHYSICAL CASH DROPS (PR 20A, zero simRand() draws) ---
// Cash wads are the ONLY way a dead pedestrian hands you spendable $: a gunshot or explosion awards PTS (via addScore)
// but never magic dollars. The amount is rolled from a pure hash of (ped spawn id, per-second time bucket, rounded x) so
// a seeded run replays exactly and the gameplay RNG stream is never touched.

// splitmix-style 32-bit avalanche: deterministic u in [0, 1), no simRand() consumption.
export function hash01(a, b, c) {
    let n = (Math.imul(a >>> 0, 0x9e3779b1) ^ Math.imul(b >>> 0, 0x85ebca6b) ^ Math.imul(c >>> 0, 0xc2b2ae35)) >>> 0;
    n = Math.imul(n ^ (n >>> 15), 0x7feb352d);
    n ^= n >>> 15;
    n = Math.imul(n, 0x846ca68b);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
}

// Civilians (and joggers/clerks) drop by district wealth. EXPLICIT per-district ranges: never scale an already-scaled max.
const CIVIL = {
    [D_DOWNTOWN]: [18, 110],
    [D_PARKSIDE]: [10, 60],
    [D_MIDTOWN]: [6, 38],
    [D_HARBOR]: [4, 28]
};
// Gangsters are rich everywhere, with a mild district bump.
const GANG = [45, 165];
const GANG_BUMP = { [D_DOWNTOWN]: 1.15, [D_PARKSIDE]: 1.05, [D_MIDTOWN]: 1.0, [D_HARBOR]: 0.9 };
// Armed guards and syndicate bosses carry the serious money.
const GUARD = [85, 250];

// The single rolled amount a ped would drop; 0 for law enforcement / medics (PTS only, no cash farming).
export function cashAmountFor(ped) {
    if (isLaw(ped) || ped.role === 'medic') return 0;
    const di = getDistrictAt(ped.x, ped.y);
    let lo;
    let hi;
    if (ped.role === 'gangster') {
        const m = GANG_BUMP[di] ?? 1;
        lo = Math.round(GANG[0] * m);
        hi = Math.round(GANG[1] * m);
    } else if (ped.role === 'guard' || ped.role === 'boss') {
        [lo, hi] = GUARD;
    } else {
        [lo, hi] = CIVIL[di] ?? CIVIL[D_MIDTOWN]; // civilian / hallelujah jogger / clerk
    }
    const id = Identity.seq[ped.eid] || ped.eid || 1;
    const u = hash01(id, Math.floor(simClock.now * 60), Math.round(ped.x));
    return lo + Math.floor(u * (hi - lo + 1));
}

// 100% drop rate for every non-law, non-medic death: one wad beside the body, ~22 s lifetime, on-foot collection only.
export function dropPedCash(ped) {
    const amount = cashAmountFor(ped);
    if (amount <= 0) return null;
    const id = Identity.seq[ped.eid] || ped.eid || 1;
    const wad = {
        kind: 'cash',
        x: ped.x,
        y: ped.y,
        amount,
        color: '#3fbf5f',
        seed: hash01(id, Math.floor(simClock.now * 60), Math.round(ped.y)) * 6.28318,
        ttl: 22,
        timer: 0,
        hintT: 0,
        ...(ped.level ? { level: ped.level } : null) // a body that fell on a garage deck leaves its cash on that deck
    };
    pickups.push(wad);
    return wad;
}

// An armoured van bursts 3-4 $500 bags around the wreck ($1,500-$2,000). Deterministic count, no simRand().
export function spawnCashBags(car) {
    const seed = car.id >>> 0 || 1;
    const u = hash01(seed, Math.floor(simClock.now * 60), 0);
    const n = 3 + (u < 0.5 ? 1 : 0); // 3 or 4
    for (let b = 0; b < n; b++) {
        const a = (b / n) * Math.PI * 2 + 0.4;
        pickups.push({
            kind: 'cash',
            x: car.x + Math.cos(a) * (26 + b * 8),
            y: car.y + Math.sin(a) * (26 + b * 8),
            amount: 500,
            color: '#ffd400',
            seed: b,
            ttl: 22,
            timer: 0,
            hintT: 0,
            ...(car.level ? { level: car.level } : null)
        });
    }
    return n;
}

// Remove every physical cash wad inside a rectangle (a heist seal / shop re-open scrubs its own crime scene).
export function sweepCashInRect(r) {
    for (let i = pickups.length - 1; i >= 0; i--) {
        const pk = pickups[i];
        if (pk.kind !== 'cash') continue;
        if (pk.x >= r.x0 && pk.x <= r.x1 && pk.y >= r.y0 && pk.y <= r.y1) pickups.splice(i, 1);
    }
}

// --- ENEMY WEAPON DROPS (PR 21, zero simRand() draws) ---
// An armed NPC that goes down leaves its gun beside the body, offset from any cash wad so both read clearly. These are
// TEMPORARY (ttl 25 s, no respawn); permanent map stashes live in LANDMARKS.pickups and carry a `respawn` instead.
export const WEAPON_DROPS = {
    cop: { slot: 1, amount: 10 }, // pistol
    fed: { slot: 1, amount: 10 }, // pistol
    swat: { slot: 2, amount: 6 }, // pump shotgun
    gangster: { slot: 3, amount: 20 }, // uzi
    guard: { slot: 3, amount: 20 }, // uzi (a shotgun guard sets ped.weapon below)
    boss: { slot: 3, amount: 20 }
};
const DROP_COLORS = ['#9aa4ae', '#9aa4ae', '#8fa3b8', '#f59e0b', '#ff8a2a', '#7ea24f', '#ff6a1f', '#ff6a1f'];

// Which gun (if any) this corpse leaves behind. `ped.weapon` (set by SWAT / the designated shop & bank guards) wins.
export function weaponDropFor(ped) {
    if (ped.weapon === 'shotgun') return { slot: 2, amount: 6 };
    if (ped.weapon === 'uzi') return { slot: 3, amount: 20 };
    if (ped.weapon === 'pistol') return { slot: 1, amount: 10 };
    return WEAPON_DROPS[ped.role] || null;
}

export function dropPedWeapon(ped) {
    const d = weaponDropFor(ped);
    if (!d) return null;
    const id = Identity.seq[ped.eid] || ped.eid || 1;
    const a = hash01(id, Math.floor(simClock.now * 60), 11) * 6.28318;
    const pk = {
        kind: 'weapon',
        slot: d.slot,
        amount: d.amount,
        x: ped.x + Math.cos(a) * 16,
        y: ped.y + Math.sin(a) * 16,
        color: DROP_COLORS[d.slot] || '#f59e0b',
        seed: a,
        ttl: 25, // TEMPORARY: expires with the body, never respawns
        timer: 0,
        hintT: 0,
        ...(ped.level ? { level: ped.level } : null)
    };
    pickups.push(pk);
    return pk;
}

// A heist seal / shop re-open / restart scrubs every transient drop (temporary `ttl` pickups) but keeps the map stashes.
export function sweepTransientDrops() {
    for (let i = pickups.length - 1; i >= 0; i--) if (pickups[i].ttl !== undefined) pickups.splice(i, 1);
}
