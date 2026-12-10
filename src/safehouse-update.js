// @ts-check

import { CAR_TYPES, WANTED_TIERS, isLaw } from './config.js';
import { createStationRig } from './entities.js';
import { freeCar } from './ecs/cars.js';
import { hideRadio, showBigBanner, showPager, spawnFloatingText, updateHUD } from './feedback.js';
import { boardCar } from './combat.js';
import { clearHeat, lawSeesPoint, standDownPursuit } from './heat.js';
import { markShopDirty, toWorld } from './interiors.js';
import { impoundableVehicle } from './respawn.js';
import {
    SAFEHOUSES,
    bayAccessPoint,
    bayCentre,
    bayDoorPoint,
    garageHeat,
    safehouseAt,
    safehouseDoorCentre,
    safehouseExitPoint
} from './safehouses.js';
import { audio } from './sim/audio.js';
import { houseSvc, serviceState } from './sim/consequences/world.js';
import { noteTrophyStashed } from './sim/trophy.js';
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
export const UNSEEN_PARK_COOLDOWN = 300; // sim seconds between "slipped in unseen" heat drops: no driving in and out for stars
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
                if (z.side === 'in' && home !== house) continue; // the bay box only works from inside the house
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

// A world.json serviceRule can seize a safehouse (the law has it) or burn it out: no purchase, rest, stash or garage.
// 'seized' | 'burned' | null.
export function houseLock(house) {
    const st = serviceState(houseSvc(house));
    return st?.modes.includes('burned') ? 'burned' : st?.modes.includes('seized') ? 'seized' : null;
}
const lockText = (lock) => (lock === 'burned' ? 'BURNED OUT — NOTHING LEFT' : 'SEIZED — NBPD NOTICE ON THE DOOR');

export function safehousePrompt() {
    const key = game.touchMode ? '[TAP]' : '[F]';
    const g = garageTarget();
    if (g) {
        if (houseLock(g.house)) return '';
        if (!stashable(g.car)) return '';
        if (!g.full) return `${key} STASH IN GARAGE`;
        const old = g.house.garage[g.slot];
        const armed = g.house.pendingSwap?.car === g.car && g.house.pendingSwap.slot === g.slot;
        return armed ? `${key} CONFIRM SWAP — ${carName(old)} COMES OUT` : `${key} SWAP WITH ${carName(old)}`;
    }
    const t = onFootTarget();
    if (!t) return null;
    const { house, zone } = t;
    const lock = houseLock(house);
    if (lock) return lockText(lock);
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
        if (houseLock(g.house)) return false; // a locked garage is just a wall: the press exits the car as usual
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
    const lock = houseLock(t.house);
    if (lock) {
        showBigBanner(lock === 'burned' ? 'BURNED OUT' : 'SEIZED', t.house.name, '#d23a2a');
        audio.buzzer(t.zone.x, t.zone.y);
        return true;
    }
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
// Takes `amount` stars off the heat (clearing it entirely at zero) and calls off the current chase; the dispatcher then
// refills only to the new, lower tier after its cooldown.
function coolHeat(amount) {
    const before = player.wanted;
    if (before <= 0) return;
    const after = Math.max(0, before - amount);
    if (after <= 0) clearHeat();
    else {
        player.wanted = after;
        player.unseenTimer = 0;
        standDownPursuit();
        heat.dispatchCd = Math.max(heat.dispatchCd, WANTED_TIERS[Math.floor(after)].replace);
        heat.fillTimer = 0;
    }
}

// Repeatable, never capped. Costs clock time, heals, and takes the edge off the heat without wiping it.
export function rest(house, kind) {
    const now = simClock.now;
    if (!house.owned || player.inCar || player.deadTimer > 0 || now < house.restLock) return false;
    house.restLock = now + REST_LOCK;
    const before = player.wanted;
    player.hp = Math.min(player.maxHp, player.hp + kind.hp);
    coolHeat(kind.heat);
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

// Parks `car` in its bay and puts the player inside the house. `park` is false for a swap (the player stays outside).
function stash(house, slot, car, park = true, seenOverride) {
    const now = simClock.now;
    // Seen parking never cools the heat; unseen parking takes a star off, at most once per cooldown window.
    const hot = player.wanted > 0;
    const seen = hot && (seenOverride ?? lawSeesPoint(car.x, car.y));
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
    if (park) {
        const spot = bayAccessPoint(house, slot);
        player.x = spot.x;
        player.y = spot.y;
        player.vx = player.vy = 0;
        player.px0 = player.py0 = player.pa0 = undefined;
    }
    markShopDirty(house);
    hideRadio();
    let sub = `${carName(house.garage[slot])} — SAFE FROM IMPOUND`;
    if (park && hot) {
        if (seen) sub = 'THEY SAW YOU PULL IN — HEAT UNCHANGED';
        else if (now < garageHeat.readyAt) sub = 'UNSEEN, BUT YOU DUCKED IN RECENTLY — HEAT UNCHANGED';
        else {
            const before = player.wanted;
            garageHeat.readyAt = now + UNSEEN_PARK_COOLDOWN;
            coolHeat(1);
            sub = `SLIPPED IN UNSEEN · HEAT ${before.toFixed(2)}★ → ${player.wanted.toFixed(2)}★`;
        }
    }
    showBigBanner('STASHED IN GARAGE', sub, '#7fb2f0');
    noteTrophyStashed(house.garage[slot].typeKey); // the Unicorn pays its one-time bonus (and banner) on top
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
    markShopDirty(house);
    return car;
}

function stallBlocked(st) {
    for (const c of cars) if (c.hp > 0 && Math.hypot(c.x - st.x, c.y - st.y) < 40) return true;
    return false;
}

function swap(house, slot, car) {
    const old = house.garage[slot];
    stash(house, slot, car, false); // writes the new record and frees the car; the player stays outside
    const incoming = house.garage[slot];
    house.garage[slot] = old;
    const out = spawnStored(house, slot); // old car rolls out onto the stall (garage[slot] -> null)
    house.garage[slot] = incoming;
    player.x = out.x;
    player.y = out.y;
    player.vx = player.vy = 0;
    player.px0 = player.py0 = player.pa0 = undefined;
    boardCar(out);
    markShopDirty(house);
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
    // From the doorstep or from inside the bay box alike, the owner ends up behind the wheel on the curb stall.
    player.x = car.x;
    player.y = car.y;
    player.vx = player.vy = 0;
    player.px0 = player.py0 = player.pa0 = undefined;
    boardCar(car);
    showBigBanner('TAKEN OUT', carName(rec), '#7fb2f0');
    updateHUD();
}

// ------------------------------------------------------------------------------------------------------ drive in
// Same idea as the spray / export bays: an owner's car nosing up to a free bay's garage door makes it roll up, the car
// is captured and glides in, and the owner ends up inside. Pure positional glide (like shops.js), so the solid garage
// box never blocks it.
const DOOR_OPEN_RANGE = 150;
const DOOR_CAPTURE = 66;
const DRIVE_IN_TIME = 0.9;
const parkable = (car) =>
    impoundableVehicle(car) && !car.bombArmed && !car.onBarge && !car.airborne && car !== mission.targetEntity;

function updateDriveIn(house, dt) {
    const di = house.driveIn;
    const car = di.car;
    if (player.inCar !== car || car.hp <= 0 || player.deadTimer > 0) {
        car.serviceLock = false;
        house.driveIn = null;
        return;
    }
    const to = bayCentre(house, di.slot);
    const a0 = toWorld(house, 0, 0);
    const a1 = toWorld(house, 0, 1);
    const k = Math.min(1, 7 * dt);
    car.x += (to.x - car.x) * k;
    car.y += (to.y - car.y) * k;
    car.angle += (Math.atan2(a1.y - a0.y, a1.x - a0.x) - car.angle) * k; // nose to the back wall
    car.vx = car.vy = car.speed = 0;
    player.x = car.x;
    player.y = car.y;
    di.t += dt;
    if (di.t >= DRIVE_IN_TIME) {
        car.serviceLock = false;
        house.driveIn = null;
        stash(house, di.slot, car, true, di.seen);
    }
}

// Opens the door of a free bay the owner's car is approaching; returns { slot } once the car is lined up to go in.
function approachingBay(house, car) {
    let open = -1;
    let capture = -1;
    if (house.owned && car && parkable(car) && !house.driveIn) {
        const a0 = toWorld(house, 0, 0);
        const a1 = toWorld(house, 0, 1);
        const ix = a1.x - a0.x;
        const iy = a1.y - a0.y; // unit vector into the house
        let bestLat = Infinity;
        for (const b of house.bays) {
            if (house.garage[b.slot]) continue;
            const door = bayDoorPoint(house, b.slot);
            const d = Math.hypot(car.x - door.x, car.y - door.y);
            if (d > DOOR_OPEN_RANGE) continue;
            const lateral = Math.abs((car.x - door.x) * -iy + (car.y - door.y) * ix);
            const facing = Math.cos(car.angle) * ix + Math.sin(car.angle) * iy > 0.6; // driving past along the kerb never rolls a door up
            if (!facing || lateral >= bestLat) continue;
            bestLat = lateral; // the best-aligned free bay wins
            open = b.slot;
            capture = d < DOOR_CAPTURE && lateral < 24 ? b.slot : -1;
        }
    }
    return { open, capture };
}

// --------------------------------------------------------------------------------------------------- per tick
export function updateSafehouses(dt) {
    const now = simClock.now;
    const driven = player.inCar && player.inCar.hp > 0 && player.deadTimer <= 0 ? player.inCar : null;
    for (const house of SAFEHOUSES) {
        if (house.driveIn) updateDriveIn(house, dt);
        const { open: wantOpen, capture } = approachingBay(house, driven);
        if (capture >= 0) {
            const seen = player.wanted > 0 && lawSeesPoint(driven.x, driven.y); // judged at the door, not from inside
            driven.serviceLock = true;
            house.driveIn = { car: driven, slot: capture, t: 0, seen };
            audio.shutter(driven.x, driven.y);
        }
        for (const b of house.bays) {
            const o = wantOpen === b.slot || house.driveIn?.slot === b.slot;
            if (o !== b.open) {
                b.open = o;
                markShopDirty(house);
            }
        }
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
        const driving = house.owned && (!!house.driveIn || house.bays.some((b) => b.open));
        const reveal =
            driving || (house.owned && inside)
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
