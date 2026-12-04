// @ts-check

import { CAR_TYPES, WANTED_TIERS, isLaw } from './config.js';
import { isSolidAt } from './city.js';
import { createStationRig } from './entities.js';
import { freeCar } from './ecs/cars.js';
import { hideRadio, showBigBanner, showPager, spawnFloatingText, updateHUD } from './feedback.js';
import { clearHeat, standDownPursuit } from './heat.js';
import { markShopDirty } from './interiors.js';
import { impoundableVehicle } from './respawn.js';
import { SAFEHOUSES, safehouseAt, safehouseDoorCentre, safehouseExitPoint } from './safehouses.js';
import { audio } from './sim/audio.js';
import { simClock } from './sim/clock.js';
import { worldClock } from './sim/worldclock.js';
import { game, cars, heat, mission, peds, player } from './state.js';

// --- PR 23: BUY / REST / GARAGE ---
// Everything here is deterministic: no simRand draw anywhere (stored cars come back through createStationRig, which
// saves and restores the stream), and the clock only moves through worldClock.advanceHours like the hospital does.
export const COUCH = { hours: 2, hp: 40, heat: 0.75 };
export const BED = { hours: 6, hp: Infinity, heat: 1.5 };
const REST_LOCK = 1.2; // seconds between rests: only a key-repeat / double-tap debounce, never a cap
const SWAP_WINDOW = 4; // seconds the "press again to swap" confirmation stays armed
const SWAP_ARM_GAP = 0.3; // a second press inside this gap is the same tap, not a confirmation
const STALL_REACH = 60; // a car this close to a stall may be stashed
const STASH_SPEED = 25;
const DOOR_REACH = 56;
const fmt = (n) => `$${n.toLocaleString('en-US')}`;
const inRect = (x, y, r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
const carName = (rec) => CAR_TYPES[rec.typeKey]?.name ?? rec.typeKey.toUpperCase();

// ----------------------------------------------------------------------------------------------------- targets
// What the F / E / Enter / tap would do right now, or null. Pure (no side effects) so the prompt and the action agree.
function garageTarget() {
    const car = player.inCar;
    if (!car || car.hp <= 0 || player.deadTimer > 0) return null;
    let best = null;
    let bestKey = Infinity;
    for (const house of SAFEHOUSES) {
        if (!house.owned) continue;
        for (const st of house.stalls) {
            const d = Math.hypot(car.x - st.x, car.y - st.y);
            if (d > STALL_REACH) continue;
            // An empty slot wins over an occupied one when both are in reach, so a stash never swaps by accident.
            const key = d + (house.garage[st.slot] ? 1000 : 0);
            if (key < bestKey) {
                bestKey = key;
                best = { house, slot: st.slot, car, stall: st, full: !!house.garage[st.slot] };
            }
        }
    }
    return best;
}

function stashable(car) {
    if (!impoundableVehicle(car) || car.bombArmed || car.onBarge || car.airborne) return false;
    if (car === mission.targetEntity) return false;
    return Math.hypot(car.vx || 0, car.vy || 0) <= STASH_SPEED;
}

function onFootTarget() {
    if (player.inCar || player.deadTimer > 0) return null;
    const home = safehouseAt(player.x, player.y);
    let best = null;
    let bestD = Infinity;
    let emptyBest = null;
    let emptyD = Infinity;
    for (const house of SAFEHOUSES) {
        for (const z of house.zones) {
            const d = Math.hypot(z.x - player.x, z.y - player.y);
            if (d > z.r) continue;
            if (z.kind === 'buy') {
                if (house.owned) continue;
                if (d < bestD) ((bestD = d), (best = { house, zone: z }));
            } else if (!house.owned) continue;
            else if (z.kind === 'rest') {
                if (home !== house) continue; // furniture only works from inside the house
                if (d < bestD) ((bestD = d), (best = { house, zone: z }));
            } else if (z.kind === 'retrieve') {
                // Retrieval prefers an OCCUPIED slot: standing between two stalls never offers an empty one when the
                // other holds a car.
                if (house.garage[z.slot]) {
                    if (d < bestD) ((bestD = d), (best = { house, zone: z }));
                } else if (d < emptyD) ((emptyD = d), (emptyBest = { house, zone: z }));
            }
        }
    }
    return best || emptyBest;
}

export function safehousePrompt() {
    const key = game.touchMode ? '[TAP]' : '[F]';
    const g = garageTarget();
    if (g) {
        if (!stashable(g.car)) return '';
        if (!g.full) return `${key} STASH IN GARAGE`;
        const old = g.house.garage[g.slot];
        const armed = g.house.pendingSwap?.car === g.car && g.house.pendingSwap.slot === g.slot;
        return armed ? `${key} CONFIRM SWAP — ${carName(old)} COMES OUT` : `${key} SWAP WITH ${carName(old)}`;
    }
    const t = onFootTarget();
    if (!t) return null;
    const { house, zone } = t;
    if (zone.kind === 'buy')
        return player.cash >= house.price
            ? `${key} BUY ${house.name} ${fmt(house.price)}`
            : `${house.name} — NEED ${fmt(house.price)}`;
    if (zone.kind === 'rest') return zone.rest === 'bed' ? `${key} SLEEP IN BED (+6H)` : `${key} REST ON COUCH (+2H)`;
    const rec = house.garage[zone.slot];
    return rec ? `${key} TAKE OUT ${carName(rec)}` : 'SLOT EMPTY';
}

// Returns true when the press was a safehouse action (the caller must then NOT enter / exit a vehicle).
export function safehouseContextAction() {
    const g = garageTarget();
    if (g) {
        if (!stashable(g.car)) return false; // fall through: a moving car or a wreck just exits as usual
        if (!g.full) {
            stash(g.house, g.slot, g.car);
            return true;
        }
        const pend = g.house.pendingSwap;
        const now = simClock.now;
        if (pend && pend.car === g.car && pend.slot === g.slot && now <= pend.until) {
            if (now - pend.armedAt < SWAP_ARM_GAP) return true; // the same tap bouncing: neither arm again nor swap
            swap(g.house, g.slot, g.car);
        } else {
            g.house.pendingSwap = { slot: g.slot, car: g.car, armedAt: now, until: now + SWAP_WINDOW };
            showPager(`GARAGE FULL — PRESS AGAIN TO SWAP OUT THE ${carName(g.house.garage[g.slot])}`);
            audio.buzzer(g.stall.x, g.stall.y);
        }
        return true;
    }
    const t = onFootTarget();
    if (!t) return false;
    if (t.zone.kind === 'buy') buy(t.house);
    else if (t.zone.kind === 'rest') rest(t.house, t.zone.rest === 'bed' ? BED : COUCH);
    else retrieve(t.house, t.zone.slot);
    return true;
}

// ------------------------------------------------------------------------------------------------------- buy
function buy(house) {
    if (house.owned) return;
    if (player.cash < house.price) {
        showBigBanner('NEED MORE CASH', `${house.name} — ${fmt(house.price)}`, '#d23a2a');
        audio.buzzer(house.rect.x0, house.rect.y1);
        return;
    }
    player.cash -= house.price;
    house.owned = true;
    markShopDirty(house);
    audio.cash();
    spawnFloatingText(`-${fmt(house.price)}`, house.rect.x0, house.rect.y1 - 24, '#ffd400');
    showBigBanner(
        'SAFEHOUSE ACQUIRED',
        `${house.name} — ${house.slots} GARAGE SLOT${house.slots > 1 ? 'S' : ''}`,
        '#ffd400'
    );
    updateHUD();
}

// ------------------------------------------------------------------------------------------------------ rest
// Repeatable, never capped. Costs clock time, heals, and takes the edge off the heat without wiping it.
export function rest(house, kind) {
    const now = simClock.now;
    if (!house.owned || player.inCar || player.deadTimer > 0 || now < house.restLock) return false;
    house.restLock = now + REST_LOCK;
    const before = player.wanted;
    player.hp = Math.min(player.maxHp, player.hp + kind.hp);
    if (before > 0) {
        const after = Math.max(0, before - kind.heat);
        if (after <= 0) clearHeat();
        else {
            player.wanted = after;
            player.unseenTimer = 0;
            standDownPursuit(); // the chase is called off; the dispatcher refills only to the new, lower tier
            heat.dispatchCd = Math.max(heat.dispatchCd, WANTED_TIERS[Math.floor(after)].replace);
            heat.fillTimer = 0;
        }
    }
    worldClock.advanceHours(kind.hours); // simClock.now is untouched: weather, timers and every RNG stream stay put
    audio.chime();
    const stars = before > 0 ? ` · HEAT ${before.toFixed(2)}★ → ${player.wanted.toFixed(2)}★` : '';
    showBigBanner(kind === BED ? 'SLEPT IT OFF' : 'COUCH NAP', `+HP${stars}`, '#7fb2f0');
    showPager(`RESTED AT ${house.name} - ${kind.hours} HOURS LATER`);
    updateHUD();
    return true;
}

// ---------------------------------------------------------------------------------------------------- garage
const snapshot = (car) => ({
    typeKey: car.typeKey,
    paletteID: car.paletteID,
    color: car.color,
    hp: car.hp,
    maxHp: car.maxHp,
    poppedTires: car.poppedTires,
    hasBomb: !!car.hasBomb
});

// A free on-foot point beside a stall (not inside a wall, not inside another car).
function footSpot(st) {
    for (const [dx, dy] of [
        [0, -40],
        [0, 40],
        [-52, 0],
        [52, 0]
    ]) {
        const x = st.x + dx;
        const y = st.y + dy;
        if (isSolidAt(x, y, 11)) continue;
        if (cars.some((c) => c.hp > 0 && Math.hypot(c.x - x, c.y - y) < 34)) continue;
        return { x, y };
    }
    return { x: st.x, y: st.y + 40 };
}

function stash(house, slot, car) {
    const st = house.stalls[slot];
    house.garage[slot] = snapshot(car);
    house.pendingSwap = null;
    // Nothing may keep a pointer to a freed car (a BUSTED! right after must never try to impound it).
    if (player.lastVehicle === car) player.lastVehicle = null;
    if (player.lastDrivenCar === car) player.lastDrivenCar = null;
    player.inCar = null;
    audio.door(car);
    const i = cars.indexOf(car);
    if (i >= 0) cars.splice(i, 1);
    freeCar(car);
    const spot = footSpot(st);
    player.x = spot.x;
    player.y = spot.y;
    player.vx = player.vy = 0;
    player.px0 = player.py0 = player.pa0 = undefined;
    hideRadio();
    showBigBanner('STASHED IN GARAGE', `${carName(house.garage[slot])} — SAFE FROM IMPOUND`, '#7fb2f0');
    updateHUD();
}

// Brings a stored car back to the stall as a parked car. createStationRig restores the simRand stream it consumed.
function spawnStored(house, slot) {
    const rec = house.garage[slot];
    const st = house.stalls[slot];
    const car = createStationRig(rec.typeKey, st.x, st.y, st.angle);
    car.paletteID = rec.paletteID;
    car.color = rec.color;
    car.maxHp = rec.maxHp;
    car.hp = rec.hp;
    car.poppedTires = rec.poppedTires;
    car.hasBomb = rec.hasBomb;
    car.aiMode = 'parked';
    car.driver = false;
    house.garage[slot] = null;
    return car;
}

function stallBlocked(st) {
    for (const c of cars) if (c.hp > 0 && Math.hypot(c.x - st.x, c.y - st.y) < 40) return true;
    return false;
}

function swap(house, slot, car) {
    const old = house.garage[slot];
    stash(house, slot, car); // writes the new record, frees the car, puts the player on foot beside the stall
    const incoming = house.garage[slot];
    house.garage[slot] = old;
    spawnStored(house, slot); // old car rolls out onto the stall (garage[slot] -> null)
    house.garage[slot] = incoming;
    showBigBanner('GARAGE SWAPPED', `${carName(incoming)} STORED — ${carName(old)} OUT`, '#7fb2f0');
}

function retrieve(house, slot) {
    const rec = house.garage[slot];
    if (!rec) return;
    const st = house.stalls[slot];
    if (stallBlocked(st)) {
        showBigBanner('STALL BLOCKED', 'CLEAR THE BAY FIRST', '#d23a2a');
        audio.buzzer(st.x, st.y);
        return;
    }
    const car = spawnStored(house, slot);
    audio.door(car);
    showBigBanner('TAKEN OUT', carName(rec), '#7fb2f0');
    updateHUD();
}

// --------------------------------------------------------------------------------------------------- per tick
export function updateSafehouses(dt) {
    const now = simClock.now;
    for (const house of SAFEHOUSES) {
        const inside = !player.inCar && player.deadTimer <= 0 && inRect(player.x, player.y, house.rect);
        // Only an owner ever opens the door, and it stays open for as long as they are inside (so it can never seal on
        // them mid-doorway) or standing at the threshold outside.
        const dc = safehouseDoorCentre(house);
        const near = Math.hypot(player.x - dc.x, player.y - dc.y) < DOOR_REACH;
        const open = house.owned && !player.inCar && player.deadTimer <= 0 && (inside || near);
        if (open !== house.doorOpen) {
            house.doorOpen = open;
            markShopDirty(house);
        }
        // Unowned homes keep their roof on at all times.
        const r = house.rect;
        const th = 14;
        const reveal =
            house.owned && inside
                ? true
                : house.owned &&
                  !player.inCar &&
                  player.x >= r.x0 - th &&
                  player.x <= r.x1 + th &&
                  player.y >= r.y0 - th &&
                  player.y <= r.y1 + th;
        const target = reveal ? 0.06 : 1;
        house.cutA = house.owned ? house.cutA + (target - house.cutA) * Math.min(1, dt / 0.18) : 1;

        // Confirmation window: cancelled by moving off, timing out, leaving the car or dying.
        const pend = house.pendingSwap;
        if (pend) {
            const st = house.stalls[pend.slot];
            const stale =
                now > pend.until ||
                player.inCar !== pend.car ||
                player.deadTimer > 0 ||
                Math.hypot(pend.car.x - st.x, pend.car.y - st.y) > STALL_REACH + 10 ||
                Math.hypot(pend.car.vx || 0, pend.car.vy || 0) > STASH_SPEED * 2;
            if (stale) {
                house.pendingSwap = null;
                if (player.deadTimer <= 0) showPager('SWAP CANCELLED');
            }
        }
        if (player.deadTimer > 0) house.restLock = 0;
    }
    // Hard sanctuary: any law ped found inside a safehouse is put back out on the doorstep.
    for (const p of peds) {
        if (p.hp <= 0 || !isLaw(p)) continue;
        const h = safehouseAt(p.x, p.y);
        if (!h) continue;
        const out = safehouseExitPoint(h);
        p.x = out.x;
        p.y = out.y;
    }
}
