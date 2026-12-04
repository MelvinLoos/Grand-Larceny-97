import { blockerAt, normalizeAngle } from '../city.js';
import { flatCount } from '../config.js';
import { showBigBanner, updateHUD } from '../feedback.js';
import { surfaceAt } from '../river.js';
import { cars, player } from '../state.js';
import { audio } from './audio.js';
import { hookPressed } from './input.js';

// --- TOW TRUCK HOOK ---
// T (or the touch HOOK button) in a `towHook` car hooks the nearest driverless car whose end is within REACH of the
// hitch, or lets go. The link is a tension-only CABLE, not a rigid bar:
//   - slack (hitch-to-bumper gap <= the cable length): no pull; the towed car coasts on its own rolling and lateral
//     tyre friction, and a bumper that closes to MIN_GAP stops against the bed (a mass-weighted impulse, never a phase-through)
//   - taut: the hooked bumper is pulled onto the cable length and the car's heading is solved from the line between its
//     trailing axle and that bumper, so it swings round corners instead of snapping to the truck's heading
// The towed car's motion belongs to this file (update.js neither integrates it nor applies parked friction to it).
// `truck.towing` / `towed.towedBy` are non-enumerable on the car (see ecs/cars.js). Deterministic: no simRand draws.
export const HITCH_FRAC = (190 - 96) / 192; // towtruck.png: the rear hook is at sprite y 190 of 192 (centre 96)
export const CABLE_LEN = 15; // rest length of the cable
const MIN_GAP = 4; // the hooked bumper never gets closer to the hitch than this
const MAX_STRETCH = 45; // a gap past this snaps the cable
const WINCH = 40; // px/s the cable reels in after hooking (it starts as long as the gap it grabbed)
const AXLE_IN = 0.2; // trailing axle inset from the far bumper, as a share of the car length
const ROLL = 0.45; // /s forward rolling drag of a free-rolling car
const ROLL_WRECK = 1.6; // a wreck drags
const ROLL_FLAT = 0.4; // per blown tyre
const LAT_GRIP = 14; // /s sideways tyre grip at rest...
const SLIP_V = 260; // ...falling off as 1 / (1 + speed / SLIP_V): slight slip at speed
const SWING = 0.35; // how much of the cable's turning rate carries on as spin once the car is going fast
const W_DECAY = 5; // /s the carried spin dies away
const W_MAX = 6; // rad/s
const V_MAX = 900;
const SUB_STEP = 4; // px: wall tests are at most this far apart, so a whip swing never tunnels a 8-12 px parapet
const REACH = 34; // an end must be this close to the hitch to hook
const TOP_MUL = 0.8; // towing caps the truck's top speed
const MAX_DZ = 24; // ramp climbs keep the pair within this height gap (a 70 px car on the garage ramp spans ~14)
const MAX_MASS = 2.0; // the lightest "heavy" car the hook can still drag
const IMPULSE_MIN = 60; // px/s of velocity change on the towed car that counts as a real hit (not friction)

// Test seam (like tiers.hooks): swap `blocked` to put a pillar in the towed car's way, or to switch the walls off
export const towProbe = { blocked: (x, y, r, z, level) => !!blockerAt(x, y, r, z, level) };

/** @type {WeakMap<object, { sign: number, len: number, px: number, py: number, vx: number, vy: number, w: number }>} */
const links = new WeakMap();

const hitchOf = (t) => ({
    x: t.x - Math.cos(t.angle) * t.spec.l * HITCH_FRAC,
    y: t.y - Math.sin(t.angle) * t.spec.l * HITCH_FRAC
});
// The towed car's hooked bumper: the front (+1) or the rear (-1) end
const bumperOf = (o, sign, x = o.x, y = o.y, a = o.angle) => ({
    x: x + sign * Math.cos(a) * (o.spec.l / 2),
    y: y + sign * Math.sin(a) * (o.spec.l / 2)
});

// Acceleration share the truck keeps while dragging (1 when not towing)
export function towLoad(car) {
    const o = car.towing;
    return o ? car.spec.mass / (car.spec.mass + 0.6 * (o.spec.mass || 1)) : 1;
}
export const towTopMul = (car) => (car.towing ? TOP_MUL : 1);

// Where the cable runs right now, for the renderer: hitch, hooked bumper, which end, and whether it hangs slack
export function towCable(t) {
    const o = t.towing;
    const L = o && links.get(t);
    if (!L) return null;
    const h = hitchOf(t);
    const a = bumperOf(o, L.sign);
    const d = Math.hypot(a.x - h.x, a.y - h.y);
    return { hx: h.x, hy: h.y, ax: a.x, ay: a.y, sign: L.sign, len: L.len, dist: d, slack: d < L.len - 0.5 };
}

function hookable(t, o) {
    if (o === t || o === player.inCar || o.driver || o.towing || o.towedBy) return false;
    // A mission car is normally off limits, but a tow_deliver stage marks its target `towableTarget` so the job's own
    // wreck can actually be hooked (tests/tow.test.js keeps asserting the plain `missionCar` rejection).
    if (o.missionCar && !o.towableTarget) return false;
    if (o.level !== t.level || o.airborne || o.sink > 0 || o.sunk) return false;
    const s = o.spec;
    // A scripted tow target (tow_deliver) is hookable even when it is a heavy armored wreck: the job says so.
    if (!o.towableTarget && (s.isTank || s.towHook || (s.mass || 1) > MAX_MASS)) return false;
    if (s.isTank || s.towHook) return false;
    return !(
        o.station ||
        o.impounded ||
        o.roadblock ||
        o.rescue ||
        (o.missionCar && !o.towableTarget) ||
        o.bombArmed ||
        o.onBarge
    );
}

function attach(t) {
    const h = hitchOf(t);
    let best = null;
    let bestD = REACH;
    for (const o of cars) {
        if (!hookable(t, o)) continue;
        for (const sign of [1, -1]) {
            const b = bumperOf(o, sign);
            const d = Math.hypot(b.x - h.x, b.y - h.y);
            if (d < bestD) {
                bestD = d;
                best = { o, sign };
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
    // the cable starts as long as the gap it grabbed and reels in, so hooking never teleports the car
    links.set(t, {
        sign: best.sign,
        len: Math.max(CABLE_LEN, bestD),
        px: best.o.x,
        py: best.o.y,
        vx: best.o.vx,
        vy: best.o.vy,
        w: 0
    });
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

// Moves the towed car by (dx, dy) in SUB_STEP pieces, an axis at a time; a blocked axis stops there. Returns which
// axes were blocked so the caller can zero that velocity component. `walls` false skips the test (a bay's service glide).
function moveWithWalls(o, level, dx, dy, walls) {
    const out = { bx: false, by: false };
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / SUB_STEP));
    const sx = dx / n;
    const sy = dy / n;
    const r = o.spec.w * 0.52;
    for (let i = 0; i < n; i++) {
        if (!out.bx) {
            if (walls && sx !== 0 && towProbe.blocked(o.x + sx, o.y, r, o.z, level)) out.bx = true;
            else o.x += sx;
        }
        if (!out.by) {
            if (walls && sy !== 0 && towProbe.blocked(o.x, o.y + sy, r, o.z, level)) out.by = true;
            else o.y += sy;
        }
    }
    return out;
}

// Runs once per step AFTER the car pass, so the pair's collision pushes are already applied and the cable has the last word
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
        // an outside hit on the towed car (a third car, a ped) shows up as a velocity change the cable did not make:
        // hand a share of it to the truck
        const dvx = o.vx - L.vx;
        const dvy = o.vy - L.vy;
        if (Math.hypot(dvx, dvy) > IMPULSE_MIN) {
            const share = (o.spec.mass || 1) / (t.spec.mass + (o.spec.mass || 1));
            t.vx += dvx * share * 0.5;
            t.vy += dvy * share * 0.5;
        }
        const s = L.sign;
        const half = o.spec.l / 2;
        const walls = !t.serviceLock;
        L.len = Math.max(CABLE_LEN, L.len - WINCH * dt);
        const h = hitchOf(t);
        const a0 = bumperOf(o, s);
        if (Math.hypot(a0.x - h.x, a0.y - h.y) > MAX_STRETCH) {
            audio.crash(o.x, o.y, 240);
            releaseTow(t, 'TOW CABLE SNAPPED');
            continue;
        }
        const startX = o.x;
        const startY = o.y;
        let blockedX = false;
        let blockedY = false;

        // --- coast: the towed car rolls on its own momentum, with rolling drag, tyre grip and the spin it carries ---
        let fx = Math.cos(o.angle);
        let fy = Math.sin(o.angle);
        const speed = Math.hypot(o.vx, o.vy);
        let vF = o.vx * fx + o.vy * fy;
        let vS = -o.vx * fy + o.vy * fx;
        const roll = o.hp <= 0 ? ROLL_WRECK : ROLL + ROLL_FLAT * flatCount(o);
        vF *= Math.max(0, 1 - roll * dt);
        vS *= Math.max(0, 1 - (LAT_GRIP / (1 + speed / SLIP_V)) * dt);
        o.vx = fx * vF - fy * vS;
        o.vy = fy * vF + fx * vS;
        L.w *= Math.max(0, 1 - W_DECAY * dt);
        o.angle += L.w * dt;
        const angleCoast = o.angle;
        let m = moveWithWalls(o, t.level, o.vx * dt, o.vy * dt, walls);
        blockedX ||= m.bx;
        blockedY ||= m.by;

        // --- cable: tension only ---
        const a1 = bumperOf(o, s);
        let dx = a1.x - h.x;
        let dy = a1.y - h.y;
        let d = Math.hypot(dx, dy);
        let taut = false;
        if (d > L.len) {
            taut = true;
            fx = Math.cos(o.angle);
            fy = Math.sin(o.angle);
            // the pulled bumper, and the trailing axle the car pivots about
            const k = L.len / d;
            const ax = h.x + dx * k;
            const ay = h.y + dy * k;
            const inset = half - o.spec.l * AXLE_IN;
            const bx = o.x - s * fx * inset;
            const by = o.y - s * fy * inset;
            const ux = ax - bx;
            const uy = ay - by;
            if (Math.hypot(ux, uy) > 1) {
                o.angle = Math.atan2(s * uy, s * ux);
                const cableRate = normalizeAngle(o.angle - angleCoast) / dt;
                // only the cable-induced turning rate feeds the carried spin, and only at speed (slow turns just follow)
                L.w += (cableRate - L.w) * SWING * Math.min(1, speed / 250);
                L.w = Math.max(-W_MAX, Math.min(W_MAX, L.w));
            }
            const tx = ax - s * Math.cos(o.angle) * half;
            const ty = ay - s * Math.sin(o.angle) * half;
            m = moveWithWalls(o, t.level, tx - o.x, ty - o.y, walls);
            blockedX ||= m.bx;
            blockedY ||= m.by;
        }

        // --- velocity: position-derived when taut, the coasted velocity when slack; a blocked axis stops dead ---
        if (taut) {
            o.vx = (o.x - startX) / dt;
            o.vy = (o.y - startY) / dt;
        }
        if (blockedX) o.vx = 0;
        if (blockedY) o.vy = 0;
        const sp = Math.hypot(o.vx, o.vy);
        if (sp > V_MAX) {
            o.vx *= V_MAX / sp;
            o.vy *= V_MAX / sp;
        }

        // --- bed clearance: positional push-out only (never into velocity), then one mass-weighted impulse ---
        const a2 = bumperOf(o, s);
        dx = a2.x - h.x;
        dy = a2.y - h.y;
        d = Math.hypot(dx, dy);
        if (d < MIN_GAP) {
            const nx = d > 1e-3 ? dx / d : -Math.cos(t.angle); // from the truck toward the towed car: backward when degenerate
            const ny = d > 1e-3 ? dy / d : -Math.sin(t.angle);
            const push = MIN_GAP - d;
            moveWithWalls(o, t.level, nx * push, ny * push, walls);
            const rel = (o.vx - t.vx) * nx + (o.vy - t.vy) * ny;
            if (rel < 0) {
                const mt = t.spec.mass || 1;
                const mo = o.spec.mass || 1;
                const j = (-rel * mt * mo) / (mt + mo);
                o.vx += (nx * j) / mo;
                o.vy += (ny * j) / mo;
                t.vx -= (nx * j) / mt;
                t.vy -= (ny * j) / mt;
            }
        }
        // a jackknifed body never sits inside the truck's
        const cx = o.x - t.x;
        const cy = o.y - t.y;
        const cd = Math.hypot(cx, cy);
        const need = (t.spec.w + o.spec.w) / 2;
        if (cd < need) {
            const nx = cd > 1e-3 ? cx / cd : -Math.cos(t.angle);
            const ny = cd > 1e-3 ? cy / cd : -Math.sin(t.angle);
            moveWithWalls(o, t.level, nx * (need - cd), ny * (need - cd), walls);
        }

        // a wall that pinned the car while the truck pulled away stretches the cable past breaking
        const a3 = bumperOf(o, s);
        if (Math.hypot(a3.x - h.x, a3.y - h.y) > MAX_STRETCH) {
            audio.crash(o.x, o.y, 240);
            releaseTow(t, 'TOW CABLE SNAPPED');
            continue;
        }
        const surf = surfaceAt(o.x, o.y, t.level);
        if (surf.water || Math.abs(surf.z - t.z) > MAX_DZ) {
            releaseTow(t, 'TOW BAR SLIPPED');
            continue;
        }
        o.z = surf.z;
        o.level = t.level;
        o.speed = Math.hypot(o.vx, o.vy);
        L.px = o.x;
        L.py = o.y;
        L.vx = o.vx;
        L.vy = o.vy;
    }
}
