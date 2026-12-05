import { audio } from './sim/audio.js';
import { damageCar, triggerWastedOrBusted } from './combat.js';
import {
    BASCULE_K,
    BASCULE_MIN,
    CAR_H,
    GRAVITY,
    LAUNCH_K,
    MIN_LAUNCH_SPEED,
    SINK_TIME,
    STUNT_MIN_DIST,
    SWIM_TIME,
    TILE
} from './config.js';
import { blockerAt, isSolidAt, normalizeAngle, pickRoadSpawnNear } from './city.js';
import { getDistrictAt } from './districts.js';
import { addCar, createCar, pickCarType } from './entities.js';
import { addScore, buzz, showBigBanner, showBreath } from './feedback.js';
import { HAZARD } from './palette.js';
import { RIVER, groundSurfaceAt, surfaceAt, surfaceBelow } from './river.js';
import { camera, cars, particles, peds, player } from './state.js';
import { simClock } from './sim/clock.js';
import { simRand } from './sim/rng.js';
import { spillRider } from './sim/bikes.js';
import { freeCar } from './ecs/cars.js';
import { PF } from './world/pools.js';
import { hasDecks } from './world/levels.js';
import { garageAt } from './world/garages.js';

const FISHES = 'SLEEPING WITH THE FISHES';

// Last landing by the player's car, for the mission `stunt_jump` primitive. Written by land(); the runner reads it and
// never has to intercept the stunt code. Plain numbers only (deterministic, no allocation per frame).
export const lastStunt = { x: 0, y: 0, dist: 0, fromDeck: false, barge: false, at: -Infinity };

// --- SPLASH: expanding foam rings + droplets + the synthesized plunge ---
export function splashAt(x, y, heavy = true) {
    audio.splash(x, y, heavy);
    const n = heavy ? 2 : 1;
    for (let i = 0; i < n; i++) {
        particles.spawn(
            x,
            y,
            0,
            0,
            4 + i * 3,
            i ? '#7fd6e6' : '#f2f8f6',
            0.75 + i * 0.2,
            0.75 + i * 0.2,
            PF.RING,
            (heavy ? 78 : 40) - i * 14
        );
    }
    for (let i = 0, k = heavy ? 20 : 9; i < k; i++) {
        const a = simRand() * Math.PI * 2;
        const sp = 50 + simRand() * (heavy ? 190 : 110);
        particles.spawn(
            x,
            y,
            Math.cos(a) * sp,
            Math.sin(a) * sp - 24,
            2 + ((simRand() * 3) | 0),
            simRand() < 0.55 ? '#f2f8f6' : '#7fd6e6',
            0.45 + simRand() * 0.35,
            0.8,
            PF.SQUARE,
            0,
            2.4
        );
    }
}

// A breakable bollard / sawhorse / traffic-light pole goes down: splinters, sparks and the right material hit
export function breakBarrier(b) {
    b.broken = true;
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    const signal = b.kind === 'signal';
    if (signal) audio.impact(cx, cy, 'metal');
    else audio.snap(cx, cy);
    const cols = signal
        ? ['#ffd86b', '#9aa4ae', '#ff3b2f', '#36e07a'] // PR 22.5: a smashed dual housing throws lens shards too
        : b.kind === 'sawhorse'
          ? ['#e8731f', '#f4efe0']
          : b.kind === 'gate' || b.kind === 'bollard'
            ? [HAZARD, '#14130f']
            : b.kind === 'wheelstop'
              ? ['#b9b2a0', '#8f8878']
              : ['#8b5a45', '#c89a6a'];
    for (let i = 0; i < (signal ? 18 : 14); i++) {
        const a = simRand() * Math.PI * 2;
        const sp = 70 + simRand() * 190;
        particles.spawn(
            cx + (simRand() - 0.5) * (b.x1 - b.x0),
            cy + (simRand() - 0.5) * (b.y1 - b.y0),
            Math.cos(a) * sp,
            Math.sin(a) * sp,
            3 + ((simRand() * 3) | 0),
            cols[i % cols.length],
            0.5,
            0.5,
            PF.SQUARE
        );
    }
}

function startSink(c) {
    c.airborne = false;
    c.vz = 0;
    c.z = 0;
    c.level = 0;
    c.jump = null;
    c.sink = 0.001;
    c.sirenOn = false;
    c.onBridge = false;
    c.onBarge = false;
    c.rampBascule = false;
    c.throttle = 0;
    c.slip = 0;
    c.handbrake = false;
    splashAt(c.x, c.y, true);
}

function updateSink(c, dt) {
    const k = Math.max(0, 1 - 4.5 * dt);
    c.vx *= k;
    c.vy *= k;
    c.speed = Math.hypot(c.vx, c.vy);
    c.sink += dt / SINK_TIME;
    // The driver holds their breath for the whole plunge: the bar empties exactly as the car goes under
    if (player.inCar === c) showBreath(Math.max(0, 1 - c.sink));
    if (simRand() < dt * 14) {
        particles.spawn(
            c.x + (simRand() - 0.5) * c.spec.w,
            c.y + (simRand() - 0.5) * c.spec.l * 0.6,
            (simRand() - 0.5) * 14,
            -26 - simRand() * 22,
            2 + ((simRand() * 2) | 0),
            simRand() < 0.5 ? '#f2f8f6' : '#9fe2ee',
            0.7,
            0.7,
            PF.SQUARE
        );
    }
    if (c.sink >= 1) {
        c.sunk = true;
        c.hp = 0;
        c.driver = false;
        if (player.inCar === c) triggerWastedOrBusted('WASTED!', FISHES);
    }
}

// Per car, after XY integration: surface following, ramp launch, flight, landing, plunging. `c.level` is the stacked
// floor (world/levels.js) the car drives on; it holds through a jump and is re-picked from the surface it lands on.
export function updateCarVertical(c, dt) {
    if (c.sink > 0) return updateSink(c, dt);
    // Ambient traffic and lot cars never climb a garage ramp on their own (only the player, the law and parked cars
    // that are taken over do): they stay on the floor they are on.
    const noClimb = c.aiMode === 'traffic' || c.aiMode === 'parking' || c.aiMode === 'unparking';
    const s = c.airborne
        ? surfaceAt(c.x, c.y, c.level)
        : noClimb
          ? surfaceAt(c.x, c.y, c.level, c.z)
          : groundSurfaceAt(c.x, c.y, c.level, c.z);

    if (c.airborne) {
        // Ran into the face of the far ramp: bounce off and drop into the river
        if (!s.water && s.z > c.z + 10) {
            c.x -= c.vx * dt;
            c.y -= c.vy * dt;
            c.vx *= 0.25;
            c.vy *= 0.25;
            audio.crash(c.x, c.y, 420);
            damageCar(c, 12);
            if (c === player.inCar) camera.shake = Math.max(camera.shake, 10);
        }
        const zPrev = c.z;
        c.vz -= GRAVITY * dt;
        c.z += c.vz * dt;
        const drag = Math.max(0, 1 - 0.18 * dt);
        c.vx *= drag;
        c.vy *= drag;
        c.angle += c.spin * dt;
        c.speed = Math.hypot(c.vx, c.vy);
        const j = c.jump;
        if (j) {
            j.maxH = Math.max(j.maxH, c.z);
            j.rot += Math.abs(c.spin) * dt;
        }
        const here = surfaceBelow(c.x, c.y, zPrev);
        if (c.z <= here.z) land(c, here);
        return;
    }

    // Grounded
    if (c.z - s.z > 8) {
        // Rolled off a lip: a real launch when coming off a ramp at speed
        const fwd = c.vx * Math.cos(c.angle) + c.vy * Math.sin(c.angle);
        const lat = -c.vx * Math.sin(c.angle) + c.vy * Math.cos(c.angle);
        c.airborne = true;
        // A lifting bascule leaf is a smooth proportional ramp from BASCULE_MIN; the broken drawbridge keeps its
        // all-or-nothing LAUNCH_K gate. fwd is the speed AT THE LIP (the leaf is a short run-up, so it reads higher
        // than the approach speed).
        c.vz =
            c.rampBascule && fwd >= BASCULE_MIN
                ? BASCULE_K * fwd
                : c.onRamp && fwd > MIN_LAUNCH_SPEED
                  ? LAUNCH_K * fwd
                  : 0;
        c.spin = Math.max(-1.2, Math.min(1.2, lat / 400));
        c.jump = {
            sx: c.x,
            sy: c.y,
            maxH: c.z,
            rot: 0,
            fromRamp: !!c.onRamp,
            fromBascule: !!c.rampBascule, // a lifting bridge leaf: pays BRIDGE JUMP! / BARGE LANDING!
            fromDeck: c.level > 0, // off a garage deck or its kicker: scored by deckJumpScore, never the river bonuses
            sz: c.z, // launch height (a deck jump is paid for the height it gains, not the floor it started on)
            garage: c.level > 0 ? (garageAt(c.x, c.y, 48)?.id ?? null) : null,
            west: c.x < (RIVER.x0 + 1.5) * TILE
        };
        c.onRamp = false;
        c.onBridge = false;
        c.onBarge = false;
        c.rampBascule = false;
        return;
    }
    if (s.water) {
        startSink(c);
        return;
    }
    c.z = s.z;
    c.level = s.level;
    c.onBridge = s.deck && !s.barge;
    c.onRamp = s.ramp;
    c.onBarge = s.barge;
    c.rampBascule = s.ramp && s.bascule;
}

function badBikeLanding(c) {
    const sp = Math.hypot(c.vx, c.vy);
    if (sp > 180 && Math.abs(normalizeAngle(c.angle - Math.atan2(c.vy, c.vx))) > Math.PI * 0.45) return true; // spun out
    if (blockerAt(c.x, c.y, c.spec.w * 0.52, c.z, c.level)) return true; // came down inside a wall or barrier
    return cars.some(
        (o) =>
            o !== c &&
            o.hp > 0 &&
            o.level === c.level &&
            Math.hypot(o.x - c.x, o.y - c.y) < (c.spec.w + o.spec.w) * 0.78
    );
}

function land(c, s) {
    const impact = -c.vz;
    const j = c.jump;
    c.airborne = false;
    c.vz = 0;
    c.spin = 0;
    c.z = s.z;
    c.level = s.level;
    c.jump = null;
    if (s.water) {
        startSink(c);
        return;
    }
    if (j?.fromDeck && s.level === 0) escapeSolid(c); // a deck jump that over-flies the plaza must not end inside a wall
    c.onBridge = s.deck && !s.barge;
    c.onRamp = s.ramp;
    c.onBarge = s.barge;
    c.rampBascule = s.ramp && s.bascule;
    audio.landing(c.x, c.y, impact);
    for (let i = 0; i < 12; i++) {
        const a = simRand() * Math.PI * 2;
        const sp = 60 + simRand() * 180;
        particles.spawn(
            c.x + Math.cos(a) * c.spec.w * 0.4,
            c.y + Math.sin(a) * c.spec.l * 0.3,
            Math.cos(a) * sp,
            Math.sin(a) * sp,
            2 + ((simRand() * 2) | 0),
            i % 3 === 0 ? '#ffd400' : i % 2 ? '#ff8a2a' : '#f4efe0',
            0.3,
            0.3,
            PF.SQUARE
        );
    }
    const tol = c.spec.landTol ?? 420;
    if (impact > tol) damageCar(c, (impact - tol) * 0.12);
    // A bike keeps its rider through a clean upright landing, however hard the drop (the suspension soaks it): it only
    // throws them when it comes down INTO a wall, a barrier or another car, or spun out sideways at speed
    if (c.spec.bike && c === player.inCar && badBikeLanding(c)) spillRider(c, Math.max(impact, 330), 0);
    if (c !== player.inCar || !j) return;

    lastStunt.x = c.x;
    lastStunt.y = c.y;
    lastStunt.dist = Math.hypot(c.x - j.sx, c.y - j.sy);
    lastStunt.fromDeck = !!j.fromDeck;
    lastStunt.barge = !!s.barge;
    lastStunt.at = simClock.now;

    camera.shake = Math.max(camera.shake, 12);
    buzz([40, 30, 60]);
    if (j.fromDeck) return deckJumpScore(c, j, s);
    const dist = Math.hypot(c.x - j.sx, c.y - j.sy);
    const farLip = j.west ? (RIVER.x1 + 0.5) * TILE : (RIVER.x0 + 0.5) * TILE;
    const crossedBank = j.west ? c.x >= farLip : c.x <= farLip;
    // PR 16: a launch off a lifting bascule leaf pays for the far bank, or for sticking the landing on the barge
    if (j.fromBascule && s.barge) {
        const total = Math.round(5000 * player.multiplier);
        addScore(5000, c.x, c.y - 30, 'BARGE LANDING!');
        player.cash += 500; // unique jump: flat cash bonus alongside the PTS
        showBigBanner('BARGE LANDING!', `+$500 CASH • +${total.toLocaleString('en-US')} PTS`, HAZARD);
        audio.stuntFanfare();
        return;
    }
    if (j.fromBascule && crossedBank) {
        const total = Math.round(7500 * player.multiplier);
        addScore(7500, c.x, c.y - 30, 'BRIDGE JUMP!');
        player.cash += 500;
        showBigBanner('BRIDGE JUMP!', `+$500 CASH • +${total.toLocaleString('en-US')} PTS`, HAZARD);
        audio.stuntFanfare();
        return;
    }
    if (dist < STUNT_MIN_DIST) return;
    const crossed = j.fromRamp && crossedBank;
    if (crossed) {
        const total = Math.round(5000 * player.multiplier);
        addScore(5000, c.x, c.y - 30, 'INSANE STUNT BONUS!');
        player.cash += 500;
        showBigBanner('INSANE STUNT BONUS!', `+$500 CASH • +${total.toLocaleString('en-US')} PTS`, HAZARD);
        audio.stuntFanfare();
    } else {
        const raw = 500 + (dist - STUNT_MIN_DIST) * 6 + j.maxH * 8 + j.rot * 500;
        const amount = Math.min(4000, Math.max(500, Math.round(raw / 100) * 100));
        const total = Math.round(amount * player.multiplier);
        addScore(amount, c.x, c.y - 30, 'STUNT JUMP!');
        player.cash += 250; // flat cash bonus ($250-$500 band) alongside the PTS
        showBigBanner('STUNT JUMP!', `+$250 CASH • +${total.toLocaleString('en-US')} PTS`, HAZARD);
        audio.cash();
    }
}

// A landing that ended up inside solid ground-plane geometry: roll the car back along its travel until it is clear
function escapeSolid(c) {
    const r = Math.min(c.spec.w, c.spec.l) * 0.5;
    if (!isSolidAt(c.x, c.y, r)) return;
    const sp = Math.hypot(c.vx, c.vy);
    if (sp > 0) {
        for (let i = 0; i < 40 && isSolidAt(c.x, c.y, r); i++) {
            c.x -= (c.vx / sp) * 8;
            c.y -= (c.vy / sp) * 8;
        }
    }
    c.vx *= 0.2;
    c.vy *= 0.2;
    damageCar(c, 15);
}

// Garage stunts (player only). Landing on a different structure's deck is a ROOF-TO-ROOF! (kicker over the avenue onto
// the Plaza Skydeck); any other deck launch that carries far enough is a ROOFTOP JUMP!, paid for the height it gained
// over where it landed rather than the storey it started on.
function deckJumpScore(c, j, s) {
    const dist = Math.hypot(c.x - j.sx, c.y - j.sy);
    if (s.upper && s.garage && s.garage !== j.garage) {
        const total = Math.round(6000 * player.multiplier);
        addScore(6000, c.x, c.y - 30, 'ROOF-TO-ROOF!');
        player.cash += 500;
        showBigBanner('ROOF-TO-ROOF!', `+$500 CASH • +${total.toLocaleString('en-US')} PTS`, HAZARD);
        audio.stuntFanfare();
        return;
    }
    if (dist < STUNT_MIN_DIST) return;
    const rise = Math.max(0, j.maxH - Math.min(j.sz, s.z));
    const raw = 500 + (dist - STUNT_MIN_DIST) * 6 + rise * 8 + j.rot * 500;
    const amount = Math.min(4000, Math.max(500, Math.round(raw / 100) * 100));
    const total = Math.round(amount * player.multiplier);
    addScore(amount, c.x, c.y - 30, 'ROOFTOP JUMP!');
    player.cash += 250;
    showBigBanner('ROOFTOP JUMP!', `+$250 CASH • +${total.toLocaleString('en-US')} PTS`, HAZARD);
    audio.cash();
}

// Two cars only touch when their heights overlap; a sinking car is out of play and a barge rider never touches the
// traffic driving over the bridge above it (z 10 vs 18 is inside CAR_H, so the deck is the discriminator). Grounded
// cars on different stacked floors never touch; a car in the air is judged by its height alone.
export const sameLevel = (a, b) =>
    a.sink === 0 &&
    b.sink === 0 &&
    (a.level === b.level || a.airborne || b.airborne) &&
    a.onBarge === b.onBarge &&
    Math.abs(a.z - b.z) <= CAR_H;

// A grounded car and a body on foot share a floor: same stacked level and within CAR_H of each other. Walkers on the
// ground plane keep z = 0, so a car up on a bridge deck (z 18) still sails past them exactly as before.
export const sameFloor = (c, o) => c.level === o.level && Math.abs(c.z - o.z) <= CAR_H;

// On foot: keep a walker on its stacked floor, climb onto the next one at a ramp foot, drop to the floor below where
// walkBlockedAt let it off a deck. Ground-plane walkers keep z = 0 (their legacy meaning); nothing runs with no decks.
export function followWalkerSurface(o) {
    if (o.level === 0 && !hasDecks()) return;
    const s = groundSurfaceAt(o.x, o.y, o.level, o.z);
    o.level = s.level;
    o.z = s.level > 0 ? s.z : 0;
}

// Sunk cars leave the world; traffic is topped back up out of sight
export function reapSunk() {
    for (let i = cars.length - 1; i >= 0; i--) {
        const c = cars[i];
        if (!c.sunk && !c.despawn) continue;
        if (c === player.inCar) continue;
        cars.splice(i, 1);
        freeCar(c); // c keeps its last state as a plain snapshot, so the checks below still read it
        if (c.sunk && c.aiMode === 'traffic') {
            const spot = pickRoadSpawnNear(player.x, player.y, 820, 1350);
            if (spot)
                addCar(createCar(pickCarType(getDistrictAt(spot.x, spot.y)), spot.x, spot.y, spot.angle, 'traffic'));
        }
    }
}

// --- ON FOOT IN THE WATER ---
export function resetSwim() {
    player.swimming = false;
    player.breath = SWIM_TIME;
    showBreath(null);
}

export function updateSwim(dt) {
    const s = surfaceAt(player.x, player.y, player.level);
    if (s.water && !s.deck) {
        if (!player.swimming) {
            player.swimming = true;
            player.breath = SWIM_TIME;
            splashAt(player.x, player.y, false);
        }
        // Breath is the ONLY thing water takes: the bar maps 1:1 onto the drowning timer, no HP is drained
        player.breath = Math.max(0, player.breath - dt);
        showBreath(player.breath / SWIM_TIME);
        if (player.breath <= 0) triggerWastedOrBusted('WASTED!', FISHES); // the empty bar stays up under the banner
    } else if (player.swimming) resetSwim();
}

// Pedestrians that end up in the river splash and sink
export function drownPeds() {
    for (const p of peds) {
        if (p.hp <= 0) continue;
        if (surfaceAt(p.x, p.y, p.level).water) {
            splashAt(p.x, p.y, false);
            p.hp = 0;
            p.drowned = true;
        }
    }
}
