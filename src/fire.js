// @ts-check

import { damagePed, damagePlayer, destroyCar } from './combat.js';
import { addDecal } from './entities.js';
import { hash01 } from './loot.js';
import { simClock } from './sim/clock.js';
import { weather } from './sim/weather.js';
import { cars, emergency, firePools, particles, peds, player } from './state.js';
import { carHash, pedHash } from './world/spatial.js';
import { PF } from './world/pools.js';

// --- BURNING GROUND (PR 21) ---
// Molotov puddles and flamethrower embers: a bounded ring of burning patches (max 24, 6 s TTL) that damages and ignites
// anyone standing in them, scorches the asphalt when they burn out, and registers with the NBFD dispatch so a fire
// engine rolls to a street blaze exactly like it answers a burning wreck.
//
// ZERO simRand() DRAWS: every ember/flame decision is a pure hash of (pool sequence, 60 Hz bucket), so a seeded run
// replays exactly and the golden snapshot can never drift.
export const FIRE_POOL_MAX = 24;
export const FIRE_TTL = 6;
const FIRE_R = 36;
const TICK = 0.25; // damage cadence (4 Hz)
const BURN_MAX = 64;
const burns = []; // { ent, t, ped }: short DoT on an ignited ped / vehicle
let seq = 0;

export function fireCount() {
    return firePools.length;
}

// A burning patch. `burnT` is the field name on purpose: emergency.fireAI already extinguishes anything with burnT.
export function spawnFirePool(x, y, { r = FIRE_R, ttl = FIRE_TTL, fromPlayer = true } = {}) {
    const pool = {
        x,
        y,
        r,
        burnT: ttl,
        fromPlayer,
        dmgT: 0,
        emberT: 0,
        seq: ++seq,
        kind: 'fire'
    };
    if (firePools.length >= FIRE_POOL_MAX) {
        const old = firePools.shift();
        const k = emergency.fires.indexOf(old);
        if (k >= 0) emergency.fires.splice(k, 1);
    }
    firePools.push(pool);
    emergency.fires.push(pool);
    return pool;
}

// Light an entity on fire for a few seconds (peds limp and burn, cars cook and eventually explode).
export function ignite(ent, seconds, ped = false) {
    if (!ent || ent.hp <= 0) return;
    if (burns.length >= BURN_MAX) burns.shift();
    burns.push({ ent, t: seconds, ped });
}

export function extinguish(pool, amount) {
    pool.burnT -= amount;
}

function ember(pool, bucket) {
    const k = (pool.seq * 131 + bucket) >>> 0;
    const a = hash01(k, 3, 1) * Math.PI * 2;
    const sp = 16 + hash01(k, 5, 1) * 34;
    particles.spawn(
        pool.x + Math.cos(a) * pool.r * 0.6,
        pool.y + Math.sin(a) * pool.r * 0.6,
        Math.cos(a) * sp,
        Math.sin(a) * sp - 26,
        2,
        hash01(k, 7, 1) < 0.5 ? '#ffd400' : '#ff8a2a',
        0.4,
        0.4,
        PF.SQUARE
    );
}

export function updateFire(dt) {
    const rain = weather.rain01 > 0.3 ? 1 + 0.6 * weather.rain01 : 1;
    const bucket = Math.floor(simClock.now * 60);
    for (let i = firePools.length - 1; i >= 0; i--) {
        const f = firePools[i];
        f.burnT -= dt * rain;
        f.emberT -= dt;
        if (f.emberT <= 0) {
            f.emberT = 0.14;
            ember(f, bucket);
        }
        f.dmgT -= dt;
        if (f.dmgT <= 0) {
            f.dmgT = TICK;
            // Bounded cell queries instead of a full ped/car sweep per pool (was O(pools x entities) at 4 Hz).
            // updateBullets() rebuilds pedHash immediately before updateFire() runs, and neither pass moves anyone,
            // so these buckets are fresh; ascending index order keeps the damage/RNG order identical.
            const nearPeds = pedHash.sync(peds).query(f.x, f.y, f.r + 64);
            for (let k = 0; k < nearPeds; k++) {
                const p = peds[pedHash.out[k]];
                if (p.hp <= 0) continue;
                if (Math.hypot(p.x - f.x, p.y - f.y) > f.r) continue;
                const alive = p.hp - 26 * TICK > 0;
                damagePed(p, 26 * TICK, f.fromPlayer);
                p.panicTimer = Math.max(p.panicTimer || 0, 1.5);
                if (alive) ignite(p, 1.2, true);
            }
            // Separate hash, so the ped loop above is unaffected by carHash.out being rewritten here.
            const nearCars = carHash.sync(cars).query(f.x, f.y, f.r + 96); // + hull half-width term (0.4 * spec.w)
            for (let k = 0; k < nearCars; k++) {
                const c = cars[carHash.out[k]];
                if (c.hp <= 0) continue;
                if (Math.hypot(c.x - f.x, c.y - f.y) > f.r + c.spec.w * 0.4) continue;
                c.hp -= 18 * TICK;
                if (c.hp > 0) ignite(c, 1.0, false);
                else destroyCar(c, f.fromPlayer);
            }
        }
        // Standing in the fire hurts the player on foot (a car hull shields the driver)
        if (!player.inCar && player.deadTimer <= 0 && Math.hypot(player.x - f.x, player.y - f.y) < f.r) {
            damagePlayer(16 * dt);
        }
        if (f.burnT <= 0) {
            addDecal('crater', f.x, f.y, 0, f.r * 0.9, 'rgba(20, 16, 12, 0.62)');
            const k = emergency.fires.indexOf(f);
            if (k >= 0) emergency.fires.splice(k, 1);
            firePools.splice(i, 1);
        }
    }

    // DoT on ignited peds / vehicles
    for (let i = burns.length - 1; i >= 0; i--) {
        const b = burns[i];
        b.t -= dt;
        const e = b.ent;
        if (b.t <= 0 || !e || e.hp <= 0) {
            burns.splice(i, 1);
            continue;
        }
        if (b.ped) {
            damagePed(e, 22 * dt, true);
            e.panicTimer = Math.max(e.panicTimer || 0, 1);
        } else {
            e.hp -= 14 * dt;
            if (e.hp <= 0) destroyCar(e, true);
        }
    }
}

// Restart / heist-seal cleanup: no burning ground or lingering ignitions survive.
export function clearFire() {
    firePools.length = 0;
    emergency.fires.length = 0;
    burns.length = 0;
}
