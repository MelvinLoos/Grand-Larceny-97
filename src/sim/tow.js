import { isSolidAt, normalizeAngle } from '../city.js';
import { showBigBanner, updateHUD } from '../feedback.js';
import { surfaceAt } from '../river.js';
import { cars, player } from '../state.js';
import { audio } from './audio.js';
import { hookPressed } from './input.js';

// --- TOW TRUCK HOOK ---
// T (or the touch HOOK button) in a `towHook` car hooks the nearest driverless car whose end is within REACH of the
// hitch behind the truck, or lets go. The towed car is a trailer: its leading end is held BAR px behind the hitch and
// its heading relaxes onto the bar. `truck.towing` / `towed.towedBy` are non-enumerable on the car (see ecs/cars.js).
// Everything here is deterministic: no simRand draws.
export const BAR = 10; // hitch to the towed car's leading end
const REACH = 34; // an end must be this close to the hitch to hook
const TOP_MUL = 0.8; // towing caps the truck's top speed
const MAX_DZ = 24; // ramp climbs keep the pair within this height gap (a 70 px car on the garage ramp spans ~14)
const MAX_MASS = 2.0; // the lightest "heavy" car the hook can still drag
const IMPULSE_MIN = 60; // px/s of velocity change on the towed car that counts as a real hit (not friction)

/** @type {WeakMap<object, { end: number, px: number, py: number, vx: number, vy: number }>} */
const links = new WeakMap();

const hitchOf = (t) => ({
    x: t.x - Math.cos(t.angle) * (t.spec.l / 2 + 2),
    y: t.y - Math.sin(t.angle) * (t.spec.l / 2 + 2)
});

// Acceleration share the truck keeps while dragging (1 when not towing)
export function towLoad(car) {
    const o = car.towing;
    return o ? car.spec.mass / (car.spec.mass + 0.6 * (o.spec.mass || 1)) : 1;
}
export const towTopMul = (car) => (car.towing ? TOP_MUL : 1);

function hookable(t, o) {
    if (o === t || o === player.inCar || o.driver || o.towing || o.towedBy) return false;
    if (o.level !== t.level || o.airborne || o.sink > 0 || o.sunk) return false;
    const s = o.spec;
    if (s.isTank || s.towHook || (s.mass || 1) > MAX_MASS) return false;
    return !(o.station || o.impounded || o.roadblock || o.rescue || o.missionCar || o.bombArmed || o.onBarge);
}

function attach(t) {
    const h = hitchOf(t);
    let best = null;
    let bestD = REACH;
    for (const o of cars) {
        if (!hookable(t, o)) continue;
        for (const e of [1, -1]) {
            const d = Math.hypot(
                o.x + e * Math.cos(o.angle) * (o.spec.l / 2) - h.x,
                o.y + e * Math.sin(o.angle) * (o.spec.l / 2) - h.y
            );
            if (d < bestD) {
                bestD = d;
                best = { o, e };
            }
        }
    }
    if (!best) {
        showBigBanner('NOTHING TO HOOK', 'BACK UP TO A PARKED CAR', '#d23a2a');
        return;
    }
    t.towing = best.o;
    best.o.towedBy = t;
    t.lightsOnly = true; // amber beacon, silent
    links.set(t, { end: best.e, px: best.o.x, py: best.o.y, vx: best.o.vx, vy: best.o.vy });
    audio.door(t);
    showBigBanner('HOOKED', `TOWING THE ${best.o.spec.name}`, '#ffb020');
    updateHUD();
}

export function releaseTow(t, why = '') {
    const o = t.towing;
    if (!o) return;
    t.towing = null;
    o.towedBy = null;
    t.lightsOnly = false;
    links.delete(t);
    if (t === player.inCar && why) {
        audio.door(t);
        showBigBanner(why, '', '#ffb020');
    }
    updateHUD();
}

// Runs once per step AFTER the car pass, so the pair's collision pushes are already applied and the bar has the last word
export function updateTow(dt) {
    const pc = player.inCar;
    if (hookPressed() && pc?.spec.towHook) {
        if (pc.towing) releaseTow(pc, 'UNHOOKED');
        else attach(pc);
    }
    for (const t of cars) {
        const o = t.towing;
        if (!o) continue;
        const L = links.get(t);
        if (!L) {
            releaseTow(t);
            continue;
        }
        if (
            t !== player.inCar ||
            o === player.inCar ||
            t.hp <= 0 ||
            t.airborne ||
            t.sink > 0 ||
            o.airborne ||
            o.sink > 0 ||
            o.driver
        ) {
            releaseTow(t);
            continue;
        }
        // an outside hit on the towed car (a third car, a wall) shows up as a velocity change the bar did not make:
        // hand a share of it to the truck
        const dvx = o.vx - L.vx;
        const dvy = o.vy - L.vy;
        if (Math.hypot(dvx, dvy) > IMPULSE_MIN) {
            const share = (o.spec.mass || 1) / (t.spec.mass + (o.spec.mass || 1));
            t.vx += dvx * share * 0.5;
            t.vy += dvy * share * 0.5;
        }
        const h = hitchOf(t);
        let ux = o.x - h.x;
        let uy = o.y - h.y;
        const d = Math.hypot(ux, uy);
        if (d > o.spec.l / 2 + BAR + 45) {
            audio.crash(o.x, o.y, 240);
            releaseTow(t, 'TOW BAR SNAPPED');
            continue;
        }
        if (d < 1) {
            ux = -Math.cos(t.angle);
            uy = -Math.sin(t.angle);
        } else {
            ux /= d;
            uy /= d;
        }
        const e = L.end;
        // the leading end points back at the hitch: heading relaxes onto the bar
        o.angle += normalizeAngle(Math.atan2(-e * uy, -e * ux) - o.angle) * Math.min(1, 8 * dt);
        const cx = h.x + ux * BAR - e * Math.cos(o.angle) * (o.spec.l / 2);
        const cy = h.y + uy * BAR - e * Math.sin(o.angle) * (o.spec.l / 2);
        const s = surfaceAt(cx, cy, t.level);
        // (a truck in a bay's service glide is being carried by the shed, whose door tile reads solid: skip the wall test)
        const walled = !t.serviceLock && isSolidAt(cx, cy, o.spec.w * 0.45, t.level, s.z);
        if (s.water || Math.abs(s.z - t.z) > MAX_DZ || walled) {
            releaseTow(t, 'TOW BAR SLIPPED');
            continue;
        }
        o.vx = (cx - L.px) / dt;
        o.vy = (cy - L.py) / dt;
        o.x = L.px = cx;
        o.y = L.py = cy;
        o.z = s.z;
        o.level = t.level;
        o.speed = Math.hypot(o.vx, o.vy);
        L.vx = o.vx;
        L.vy = o.vy;
    }
}
