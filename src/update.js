import { updatePoliceCarAI, updateTrafficCarAI } from './ai.js';
import { audio } from './sim/audio.js';
import { updateTiers } from './sim/tiers.js';
import { life, ambientWakeAllowed, citizenDensity, updateCitizens, wakeCitizen } from './sim/citizens.js';
import { bombPressed, driveCommand, footCommand, handbrakeHeld, readIntent } from './sim/input.js';
import {
    applyWallFeelers,
    blockerAt,
    normalizeAngle,
    LANDMARKS,
    hasLineOfSight,
    isRoadTileType,
    isSidewalkAt,
    isOnScreen,
    isSolidAt,
    pickRoadSpawnNear,
    tileAtWorld,
    updatePoliceFlowField,
    walkBlockedAt
} from './city.js';
import {
    damageCar,
    damagePed,
    damagePlayer,
    destroyCar,
    findAimTarget,
    fireWeapon,
    playerIsDown,
    triggerExplosion
} from './combat.js';
import { updateMissionPed } from './sim/missions/peds.js';
import { collideCarFoliage, steerAroundTrunks, trunkBlocks, updateFoliage } from './foliage.js';
import {
    CAR_HIT_SPEED,
    CAR_LETHAL_SPEED,
    CAR_MAX_IMPACT,
    CAR_NUDGE_SPEED,
    CONTAINER_Z,
    DRIVE_ABS_MIN,
    DRIVE_LOOKAHEAD_PAD,
    DRIVE_LOOKAHEAD_S,
    PED_HURT_CD,
    PED_KNOCKDOWN_T,
    PICKUP_RESPAWN,
    T_ROAD_X,
    TILE,
    WEAPONS,
    WIDX,
    addAmmo,
    bestLoadedWeapon,
    flatCount,
    flatSpeedMul,
    isLaw,
    isSolidTile
} from './config.js';
import { getDistrictAt } from './districts.js';
import { driveZoomTarget, footZoomTarget, nextZoom } from './camera-zoom.js';
import { PUNK_HAIR, pedLook } from './palette.js';
import { addDecal, initCar, pickCarType, spawnRandomPed } from './entities.js';
import { buzz } from './feedback.js';
import { showPager, spawnFloatingText, trackHpLoss, updateDistrictName, updateHUD } from './feedback.js';
import { updateEmergency, updateMedic, updateRescueCarAI, sprayWater } from './emergency.js';
import { updateFleet, updateReturnHomeAI } from './sim/fleet.js';
import { updateParkingAI, updateParkingLife, updateUnparkAI } from './sim/parking.js';
import { SIGNAL, isGreenFor, signalAt, signalState, updateSignals } from './world/signals.js';
import { addCrime, footCopRoom, updateHeat } from './heat.js';
import {
    returnToCruiser,
    updateLawPed,
    updateRimSparks,
    updateRoadblocks,
    updateSpikes,
    updateStrandedCruiser
} from './lawforce.js';
import { updateMission } from './missions.js';
import { updateBays } from './shops.js';
import { updateInteriors } from './interiors-update.js';
import { depenetrateInterior, inShopRectAt, nearInterior, sealActiveHeistsOnDefeat } from './interiors.js';
import { applyRespawn } from './respawn.js';
import { updateRiver, surfaceAt, surfaceBelow } from './river.js';
import { barge, bargeContainerResolve, hullAt, onPier, stepRiver } from './sim/barge.js';
import { updateEnforcement } from './sim/consequences/enforcement.js';
import { updateFavors } from './sim/consequences/favors.js';
import { updateSites } from './sim/consequences/sites.js';
import { updateWorldRules } from './sim/consequences/world.js';
import { updatePuddleSplash, updateTireSpray } from './sim/spray.js';
import {
    breakBarrier,
    drownPeds,
    followWalkerSurface,
    reapSunk,
    resetSwim,
    sameFloor,
    sameLevel,
    updateCarVertical,
    updateSwim
} from './stunts.js';
import { tankGeom } from './vehicles.js';
import {
    camera,
    cutscene,
    bldgMeta,
    cars,
    floatingTexts,
    game,
    impact,
    keys,
    mission,
    mouse,
    pad,
    particles,
    peds,
    pickups,
    player,
    view
} from './state.js';
import { updateBullets } from './ecs/bullets.js';
import { updateFire } from './fire.js';
import { freePed, newPed } from './ecs/peds.js';
import { simClock } from './sim/clock.js';
import { TEMPER, isDistracted } from './sim/human.js';
import { weather } from './sim/weather.js';
import { worldClock } from './sim/worldclock.js';
import { slideGrip, tractionAt } from './sim/traction.js';
import { SPILL, spillRider } from './sim/bikes.js';
import { depenetrateCar, depenetrateWalker } from './sim/unstick.js';
import { towLoad, towTopMul, updateTow } from './sim/tow.js';
import { PF } from './world/pools.js';
import { recountResidents } from './world/chunks.js';
import { carHash, pedHash } from './world/spatial.js';
import { simRand } from './sim/rng.js';
import { runDue } from './sim/timers.js';

// One crash sound per car per quarter second, whatever the number of contacts
function bump(c, force) {
    const now = simClock.now;
    if (now - (c.crashAt ?? -1) < 0.25) return;
    c.crashAt = now;
    audio.crash(c.x, c.y, force);
}

// PR 19: does this low barrier yield to the car this step? A normal breakable goes down above 140 px/s; the mall's
// atrium glass only yields to the PLAYER's compact car above 240 px/s (a wide rig never reaches it — blockerAt stops it).
function carBreaks(c, hx) {
    if (hx === true || !hx.breakable) return false;
    if (hx.kind === 'atrium') return c === player.inCar && c.speed > 240 && c.spec.w <= 31;
    return Math.hypot(c.vx, c.vy) > 140;
}

// Shatter a mall atrium pane: a fixed shard fan + the glass crack + a vandalism star. Heals via updateRiver's 1800 px rule.
function smashAtrium(c, b) {
    b.broken = true;
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    audio.glassBreak(cx, cy);
    for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const sp = 70 + (i % 4) * 34;
        particles.spawn(
            cx,
            cy,
            Math.cos(a) * sp + c.vx * 0.2,
            Math.sin(a) * sp + c.vy * 0.2,
            2 + (i % 3),
            i % 2 ? '#bfefff' : '#eaffff',
            0.5,
            0.5
        );
    }
    camera.shake = Math.max(camera.shake, 6);
    addCrime('vandalism', { x: cx, y: cy });
}

// --- CAR BOMBS: B arms a fitted bomb, 5s of beeping, then a huge blast ---
function updateCarBombs(dt) {
    const pc = player.inCar;
    if (bombPressed()) {
        if (pc && pc.hasBomb && !pc.bombArmed) {
            pc.bombArmed = true;
            pc.bombTimer = 5;
            pc.bombBeep = 0;
            showPager('BOMB ARMED! 5 SECONDS - BAIL OUT [F] OR RAM SOMETHING AND DIVE CLEAR!');
            updateHUD();
        }
    }

    for (const c of cars) {
        if (!c.bombArmed) continue;
        c.bombTimer -= dt;
        c.bombBeep -= dt;
        if (c.bombBeep <= 0) {
            audio.bombBeep(c.x, c.y);
            // once a second, then accelerating through the final second
            c.bombBeep = c.bombTimer > 1 ? 1 : Math.max(0.09, c.bombTimer * 0.2);
        }
        if (c.bombTimer <= 0) {
            c.bombArmed = false;
            c.hasBomb = false;
            triggerExplosion(c.x, c.y, 300, true, 2.5, c.level);
            if (c.hp > 0) destroyCar(c, true);
            updateHUD();
        }
    }
}

// --- MIDTOWN TURF GANGSTERS: keep a couple patrolling each courtyard near the player ---
function updateGangs(dt) {
    game.gangTimer -= dt;
    if (game.gangTimer > 0) return;
    game.gangTimer = 1;
    LANDMARKS.gangTurfs.forEach((t, idx) => {
        const cx = (t.x0 + t.x1) / 2;
        const cy = (t.y0 + t.y1) / 2;
        if (Math.hypot(cx - player.x, cy - player.y) > 1500) return;
        let n = 0;
        for (const p of peds) if (p.role === 'gangster' && p.turf === idx) n++;
        if (n >= 2) return;
        const x = t.x0 + 30 + simRand() * (t.x1 - t.x0 - 60);
        const y = t.y0 + 30 + simRand() * (t.y1 - t.y0 - 60);
        if (isSolidAt(x, y, 10) || Math.hypot(x - player.x, y - player.y) < 200) return;
        peds.push(
            newPed({
                x,
                y,
                angle: simRand() * Math.PI * 2,
                speed: 42,
                color: t.jacket,
                role: 'gangster',
                turf: idx,
                hostileTimer: 0,
                ...pedLook('civilian', PUNK_HAIR),
                hp: 55,
                panicTimer: 0,
                shootTimer: 0.6
            })
        );
    });
}

// Oriented-box test of a walker (circle radius r) against a car hull.
// Returns { nx, ny, depth }: the unit push-out direction (car -> walker) and how far inside they are, or null.
function carHullContact(c, x, y, r) {
    const fx = Math.cos(c.angle);
    const fy = Math.sin(c.angle);
    const dx = x - c.x;
    const dy = y - c.y;
    const lx = dx * fx + dy * fy;
    const ly = -dx * fy + dy * fx;
    const hl = c.spec.l / 2;
    const hw = c.spec.w / 2;
    const qx = Math.max(-hl, Math.min(hl, lx));
    const qy = Math.max(-hw, Math.min(hw, ly));
    let ex = lx - qx;
    let ey = ly - qy;
    const d = Math.hypot(ex, ey);
    let depth;
    if (d > 0) {
        if (d >= r) return null;
        depth = r - d;
        ex /= d;
        ey /= d;
    } else {
        // Centre inside the hull: leave through the nearest side
        const px = hl - Math.abs(lx);
        const py = hw - Math.abs(ly);
        if (py <= px) {
            ex = 0;
            ey = ly >= 0 ? 1 : -1;
            depth = py + r;
        } else {
            ex = lx >= 0 ? 1 : -1;
            ey = 0;
            depth = px + r;
        }
    }
    return { nx: ex * fx - ey * fy, ny: ex * fy + ey * fx, depth };
}

// Fast enough, and heading into the walker rather than past or away from them
function carStrikes(c, spd, ct) {
    return spd >= CAR_HIT_SPEED && c.vx * ct.nx + c.vy * ct.ny > 0.35 * spd;
}

// --- CAR-ON-PED IMPACT TIERS (PR 15) ---
// 1) < CAR_NUDGE_SPEED: a bumper tap shoves you clear, no bloodshed.
// 2) CAR_NUDGE_SPEED .. CAR_LETHAL_SPEED: a survivable fender-bender knockdown (6..16 HP, never lethal to a
//    healthy 25 HP citizen), plus a crisp lateral kick so the braking car does not roll over you again.
// 3) >= CAR_LETHAL_SPEED: classic GTA plow (28..150 HP, blood, corpse) — a floored sports car still splatters.
export function impactDamage(spd) {
    if (spd < CAR_NUDGE_SPEED) return 0;
    if (spd < CAR_LETHAL_SPEED) return 6 + (10 * (spd - CAR_NUDGE_SPEED)) / (CAR_LETHAL_SPEED - CAR_NUDGE_SPEED);
    return Math.min(CAR_MAX_IMPACT, 28 + 122 * Math.min(1, (spd - CAR_LETHAL_SPEED) / 235));
}

// Knockback impulse in px/s for each tier (the existing 1-4*dt decay turns this into ~40-125 px of travel)
export function impactKick(spd) {
    if (spd < CAR_NUDGE_SPEED) return 60 + 0.6 * spd;
    if (spd < CAR_LETHAL_SPEED) return 90 + 0.9 * spd;
    return Math.min(560, 150 + 1.1 * spd);
}

// Shove a walker out of the hull: mostly sideways out of the car's lane (so a braking car cannot run them over
// again) plus a little along the push-out normal. Deterministic: the tie-break on a dead-centre hit is +1.
function shovePed(p, c, ct, spd) {
    const kick = impactKick(spd);
    const ux = c.vx / spd;
    const uy = c.vy / spd;
    const side = Math.sign((p.x - c.x) * -uy + (p.y - c.y) * ux) || 1;
    const ex = ct.nx * 0.45 + -uy * side * 0.9;
    const ey = ct.ny * 0.45 + ux * side * 0.9;
    const el = Math.hypot(ex, ey) || 1;
    p.kbx = (ex / el) * kick;
    p.kby = (ey / el) * kick;
    const px = p.x + ct.nx * (ct.depth + 1);
    const py = p.y + ct.ny * (ct.depth + 1);
    if (!isSolidAt(px, py, 8)) {
        p.x = px;
        p.y = py;
    }
}

// PR 22 crossing polish: a walker stepping off the curb waits for the parallel green (the "walk phase") unless
// panicking. Called only after the historic 35% crossRoll draw, so the sim RNG order is untouched.
function walkSignalOk(nx, ny, dx, dy, ignore) {
    if (ignore) return true;
    const tx = Math.floor(nx / TILE);
    const ty = Math.floor(ny / TILE);
    if (!signalAt(tx, ty)) return true;
    const st = signalState(tx, ty);
    if (st === null || st === SIGNAL.CAUTION) return true; // uncontrolled caution: the car-clear check still applies
    const dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 0 : 2) : dy >= 0 ? 1 : 3;
    return isGreenFor(st, dir);
}

// --- PEDESTRIAN NAVIGATION ---// Headings a blocked walker tries before giving up: the way it wanted, then a fan either side, square, and back.
// Turned-blind pedestrians (one 90/180 degree snap per frame) could spin on the spot forever once boxed in.
const PED_ESCAPE_FAN = [0, 0.6, -0.6, 1.2, -1.2, Math.PI * 0.5, -Math.PI * 0.5, Math.PI];

// Nearest open ground for a walker that is boxed in (thrown inside a wall, wedged between a trunk and a wall):
// a ring search around the spot, pavement first, else any non-solid tile. Deterministic, no RNG draws.
function nearestOpenFootPoint(x, y) {
    const RINGS = [10, 18, 26, 36, 48, 64, 88];
    for (const pavementOnly of [true, false]) {
        for (const r of RINGS) {
            for (let k = 0; k < 12; k++) {
                const a = (k / 12) * Math.PI * 2;
                const px = x + Math.cos(a) * r;
                const py = y + Math.sin(a) * r;
                if (isSolidAt(px, py, 8)) continue;
                if (pavementOnly && !isSidewalkAt(px, py)) continue;
                return { x: px, y: py };
            }
        }
    }
    return null;
}

// --- STREET-SMART WALKING (PR 15) ---
// Time-To-Collision check for a point the walker is about to step onto: true when no car is on a course to reach
// it inside `ttcSec` (2.5 s cautious / 1.9 s average / 1.25 s reckless). The search radius is capped so the
// query stays a handful of spatial cells; the fwd/lat corridor does the real filtering.
function curbClear(x, y, ttcSec, distracted) {
    const R = Math.min(420, ttcSec * 320);
    const near = carHash.query(x, y, R);
    for (let k = 0; k < near; k++) {
        const c = cars[carHash.out[k]];
        if (c.hp <= 0 || c.airborne) continue;
        const spd = Math.hypot(c.vx, c.vy);
        if (spd < 40) continue;
        const dx = x - c.x;
        const dy = y - c.y;
        const fx = c.vx / spd;
        const fy = c.vy / spd;
        const fwd = dx * fx + dy * fy; // car -> the point, along the car's heading
        const lat = Math.abs(-dx * fy + dy * fx);
        if (fwd <= -15 || lat >= 38) continue; // behind it, or not in the crossing corridor
        if (distracted && fwd > 70) continue; // checking the pager: far traffic goes unnoticed
        if (fwd / spd < ttcSec) return false;
    }
    return true;
}

// Nearest curb a walker can step back onto, as a heading — or null when no sidewalk is within reach (in which
// case a ped caught mid-junction keeps crossing, just faster).
const CURB_RINGS = [14, 22, 30];
function nearestCurbAngle(x, y, maxR) {
    let bestD = maxR;
    let best = null;
    for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        for (const r of CURB_RINGS) {
            if (r >= bestD) continue;
            const px = x + Math.cos(a) * r;
            const py = y + Math.sin(a) * r;
            if (!isSidewalkAt(px, py) || isSolidAt(px, py, 8)) continue;
            bestD = r;
            best = a;
            break;
        }
    }
    return best;
}

// --- THE RIVER BARGE DECK (PR 16, resized PR 17) ---
// A grounded car or walker standing on the deck is carried by exactly the hull's displacement, so the player can
// park, get out and ride across town. The low coaming keeps a slow car from slipping over the side; flooring it
// (speed > 200) deliberately clears it. A permanent pier is a narrower lane: pierClamp only nudges a slow entity back
// toward its centre, so a wheel cannot drop into the river off the ~88 px pier deck.
const DECK_HW = 58; // coaming inset from the 132 px deck
const DECK_HL = 182; // coaming inset from the 380 px deck
const PIER_HW = 32; // half the usable lane width on a permanent pier (the 8 px side parapets take the rest)
function pierClamp(o) {
    if (!onPier(o.x, o.y)) return;
    const centre = o.y < 4000 ? 6 * 144 : 55 * 144; // north berth centre / south berth centre
    const d = o.y - centre;
    if (Math.abs(d) > PIER_HW) o.y = centre + Math.sign(d) * PIER_HW;
}
function deckClamp(o) {
    const dx = o.x - barge.x;
    const dy = o.y - barge.y;
    const loading = barge.moored === 'north' ? dx < 0 : barge.moored === 'south' ? dx > 0 : false;
    if (loading && Math.abs(dy) <= 30) return; // the open ramp side while moored: drive on / off here
    if (dx > DECK_HW) o.x = barge.x + DECK_HW;
    else if (dx < -DECK_HW) o.x = barge.x - DECK_HW;
    if (dy > DECK_HL) o.y = barge.y + DECK_HL;
    else if (dy < -DECK_HL) o.y = barge.y - DECK_HL;
}
// A grounded car that lands or is nudged inside an intact-bridge guardrail must not wedge: the square half-extent
// collision would reject both x and y moves and glue it to the edge. Shove y back toward the row centreline and kill
// ONLY the inward vy, so the car keeps scraping/sliding along the span (vx untouched) instead of pinning.
const RAIL_INNER = 8; // guardrail band thickness at each row edge (river.js addBarrier 'rail')
// The floor whose barriers a car in the air can meet: the highest deck under its centre or any hull corner at its height
function airborneLevel(c, rad) {
    let lv = surfaceBelow(c.x, c.y, c.z).level;
    for (const dx of [-rad, rad])
        for (const dy of [-rad, rad]) lv = Math.max(lv, surfaceBelow(c.x + dx, c.y + dy, c.z).level);
    return lv;
}

function unstickBridgeRail(c, rad) {
    const ty = Math.floor(c.y / TILE);
    const tx = Math.floor(c.x / TILE);
    if (bldgMeta[ty]?.[tx]?.kind !== 'bridge') return;
    // A car riding the barge through the span, or anyone in the river, sits BELOW the bridge: the rails are up on the
    // deck above them, so never clamp an under-bridge rider onto the deck's guardrail band.
    const s = surfaceAt(c.x, c.y, 0, c.z);
    if (s.barge || s.water) return;
    const top = ty * TILE + RAIL_INNER; // inner face of the north rail
    const bot = (ty + 1) * TILE - RAIL_INNER; // inner face of the south rail
    if (c.y - rad < top) {
        c.y = top + rad;
        if (c.vy < 0) c.vy = 0;
    } else if (c.y + rad > bot) {
        c.y = bot - rad;
        if (c.vy > 0) c.vy = 0;
    }
}
// Touch has no cursor: the turret tracks the best target near where it already points, else the hull heading.
// Shares the drive-by auto-target so a tank on a phone finally acquires a threat instead of firing down the bonnet.
function touchTurretAngle(c) {
    const t = driveByAutoTarget(c) || findAimTarget(c.x, c.y, c.turretAngle);
    return t ? Math.atan2(t.y - c.y, t.x - c.x) : c.angle;
}

// --- DESKTOP + MOBILE DRIVE-BY (PR 21) ---
// One-handed guns (pistol / uzi) fired from a regular car window. The firing arc is +/-145 degrees around the hull, which
// leaves a 35 degree blind spot behind the trunk. Desktop aims at the cursor; touch / keyboard-only auto-targets the best
// live threat in the arc. Space NEVER fires here: in a car Space is the handbrake (only mouse / Ctrl / #touch-fire do).
const DRIVE_ARC = (145 * Math.PI) / 180;
const DRIVE_RANGE = 320;

export function driveBySlot() {
    const cur = player.weaponIdx;
    if ((cur === WIDX.pistol || cur === WIDX.uzi) && player.ammo[cur] > 0) return cur;
    if (player.ammo[WIDX.uzi] > 0) return WIDX.uzi;
    if (player.ammo[WIDX.pistol] > 0) return WIDX.pistol;
    return null;
}

// Arc score for `e` seen from the hull: distance weighted by how far off-axis it is, or -1 when out of range /
// outside the arc. Hoisted so the per-frame drive-by query allocates no closures.
function driveArcScore(e, car) {
    if (!e || e.hp <= 0) return -1;
    const dx = e.x - car.x;
    const dy = e.y - car.y;
    const d = Math.hypot(dx, dy);
    if (d > DRIVE_RANGE || d < 1) return -1;
    const rel = normalizeAngle(Math.atan2(dy, dx) - car.angle);
    if (Math.abs(rel) > DRIVE_ARC) return -1;
    return d * (1 + (2 * Math.abs(rel)) / DRIVE_ARC);
}

// Best live threat inside the firing arc: mission target, then hostile law/gangsters, then a police pursuer, then any car.
export function driveByAutoTarget(car) {
    const t = mission.targetEntity;
    if (t && t.hp > 0 && driveArcScore(t, car) >= 0) return t;
    let best = null;
    let bestScore = Infinity;
    // Both hashes return ascending list index, so ties resolve exactly as the old full scans did.
    const nearPeds = pedHash.sync(peds).query(car.x, car.y, DRIVE_RANGE + 48);
    for (let k = 0; k < nearPeds; k++) {
        const p = peds[pedHash.out[k]];
        if (!(isLaw(p) || p.role === 'gangster' || p.role === 'guard' || p.role === 'boss')) continue;
        const s = driveArcScore(p, car);
        if (s >= 0 && s * 0.7 < bestScore) {
            bestScore = s * 0.7;
            best = p;
        }
    }
    const nearCars = carHash.sync(cars).query(car.x, car.y, DRIVE_RANGE + 48);
    for (let k = 0; k < nearCars; k++) {
        const c = cars[carHash.out[k]];
        if (c === car || !c.spec.isPolice || !(c.pursuit || c.sirenOn)) continue;
        const s = driveArcScore(c, car);
        if (s >= 0 && s * 0.8 < bestScore) {
            bestScore = s * 0.8;
            best = c;
        }
    }
    if (best) return best;
    // Nothing hostile in reach: fall back to any car in the same (still valid) carHash result set.
    for (let k = 0; k < nearCars; k++) {
        const c = cars[carHash.out[k]];
        if (c === car) continue;
        const s = driveArcScore(c, car);
        if (s >= 0 && s * 1.2 < bestScore) {
            bestScore = s * 1.2;
            best = c;
        }
    }
    return best;
}

// Window aim: cursor when the mouse was just used, otherwise smart auto-target, always clamped out of the trunk blind spot.
export function driveByAim(car) {
    const pointer = !game.touchMode && simClock.now - mouse.movedAt < 3;
    let aim = pointer ? Math.atan2(mouse.worldY - car.y, mouse.worldX - car.x) : null;
    if (aim === null) {
        const t = driveByAutoTarget(car);
        aim = t ? Math.atan2(t.y - car.y, t.x - car.x) : car.angle;
    }
    let rel = normalizeAngle(aim - car.angle);
    if (Math.abs(rel) > DRIVE_ARC) rel = Math.sign(rel || 1) * DRIVE_ARC;
    const side = Math.sign(rel) || 1;
    const muzzleA = car.angle + (Math.PI / 2) * side;
    const reach = car.spec.w * 0.5 + 6;
    return {
        angle: normalizeAngle(car.angle + rel),
        x: car.x + Math.cos(muzzleA) * reach,
        y: car.y + Math.sin(muzzleA) * reach
    };
}

// --- DYNAMIC SPEED-ZOOM CAMERA ---
// On foot: close idle framing, opening out smoothly with real displacement speed (player.vx/vy are not written on foot,
// so the camera measures the step itself). Shops / gun stores / the Bank bias slightly closer; the big Galleria concourse
// does NOT (inShopRectAt returns false for the mall), so sprinting through it still gets run sightlines.
// Driving: a parked car starts close (DRIVE_IDLE_ZOOM); zoom opens out toward MIN_DRIVE_ZOOM / the phone short-axis span
// with speed, always keeping ~DRIVE_LOOKAHEAD_S of road in view ahead along the actual direction of travel. The lead is
// capped per axis so tall/wide screens are treated alike.
function updateCamera(dt) {
    const car = player.inCar;
    const sc = view.scale;
    const leadK = 0.28 + 0.17 * (1 - sc); // desktop 0.28, phones up to 0.45
    // Foot speed: a decayed displacement estimate. When the player stops, inst becomes 0 and the same damper pulls the
    // estimate (and therefore the camera) back to the idle framing instead of leaving it stuck at a run.
    if (!car) {
        const dx = player.x - (camera.footX ?? player.x);
        const dy = player.y - (camera.footY ?? player.y);
        const step = Math.hypot(dx, dy);
        if (!!car !== camera.prevInCar || step >= 80)
            camera.footSpeed = 0; // car swap / respawn / barge hop
        else {
            const inst = step / Math.max(dt, 1e-4); // exactly 0 when standing still: the damper brings us home
            camera.footSpeed += (inst - camera.footSpeed) * (1 - Math.exp(-10 * dt));
            if (camera.footSpeed < 0.5) camera.footSpeed = 0;
        }
    }
    camera.footX = player.x;
    camera.footY = player.y;
    camera.prevInCar = !!car;

    // A cutscene owns the camera: the scripted pose is written as-is (the interpolator snaps a >200 px cut by itself)
    if (cutscene.cam) {
        camera.x = cutscene.cam.x;
        camera.y = cutscene.cam.y;
        camera.zoom = cutscene.cam.zoom;
        camera.targetZoom = cutscene.cam.zoom;
        camera.zoomHold = 0;
        return;
    }

    let zoomT = car
        ? driveZoomTarget(view.short, car.speed)
        : footZoomTarget(view.short, camera.footSpeed, inShopRectAt(player.x, player.y));
    let leadX = 0;
    let leadY = 0;
    if (car) {
        const speed = Math.hypot(car.vx, car.vy);
        if (speed > 1) {
            const dx = Math.abs(car.vx / speed) || 1e-6;
            const dy = Math.abs(car.vy / speed) || 1e-6;
            const edge = Math.min(view.w / 2 / dx, view.h / 2 / dy); // CSS px from centre to the screen edge along travel
            const need = speed * DRIVE_LOOKAHEAD_S + DRIVE_LOOKAHEAD_PAD;
            const free = need - leadK * speed; // road still unseen once the full lead is applied
            const zUnclamped = free > 0 ? edge / free : Infinity;
            const zReq = leadK * speed * zUnclamped <= 0.35 * edge ? zUnclamped : (1.35 * edge) / need;
            zoomT = Math.min(zoomT, zReq);
        }
        zoomT = Math.max(DRIVE_ABS_MIN, zoomT);
        const maxX = (0.35 * view.w * 0.5) / camera.zoom;
        const maxY = (0.35 * view.h * 0.5) / camera.zoom;
        leadX = Math.max(-maxX, Math.min(maxX, car.vx * leadK));
        leadY = Math.max(-maxY, Math.min(maxY, car.vy * leadK));
    }
    camera.targetZoom = zoomT;
    const eased = nextZoom(camera.zoom, zoomT, dt, camera.zoomHold);
    camera.zoom = eased.zoom;
    camera.zoomHold = eased.hold;
    // view.shiftY lowers the player on screen when the HUD covers the top (camera centre stays the screen centre)
    // Just after a cutscene the follow damper starts at 1/leadK (the gain whose steady pull equals the car's own speed, so the
    // camera keeps moving exactly as the scripted one did) and eases up to the normal 6.5/s: no velocity jump on release
    let rate = 6.5;
    if (cutscene.relW > 0) {
        rate = 6.5 - (6.5 - Math.min(6.5, 1 / leadK)) * cutscene.relW;
        cutscene.relW = Math.max(0, cutscene.relW - dt / 0.8);
    }
    camera.x += (player.x + leadX - camera.x) * rate * dt;
    camera.y += (player.y + leadY - view.shiftY / camera.zoom - camera.y) * rate * dt;
}

export function update(dt) {
    simClock.advance(dt);
    weather.update(dt);
    worldClock.update(); // sim-side, so night, lamps and storms never depend on the renderer having drawn a frame
    stepRiver(dt); // the timetable barge and the three bascule bridges, before anything can ride on them
    updateWorldRules(); // world.json / favors.json: re-evaluated only when the story or the hour changed

    // Weather fronts talk to the shell through the sim event bus: one pager advisory per incoming front, thunder on
    // every storm clap (the cover window itself is already open by then)
    if (weather.advisory) {
        weather.advisory = false;
        if (game.state === 'play') showPager('WEATHER FRONT ROLLING OFF NEON BAY - SLICK BRIDGES AHEAD');
    }
    if (weather.thunder) {
        weather.thunder = false;
        audio.thunder(player.x, player.y);
    }

    runDue();

    // Respawn handling after WASTED / BUSTED: nearest hospital or precinct, fee, weapons, impound
    if (player.deadTimer > 0) {
        player.deadTimer -= dt;
        if (player.deadTimer <= 0) {
            applyRespawn(player.deadReason === 'BUSTED!');
            // The 3.2 s death camera is over: NOW lock down any crime scene the player left behind (bank vault seized,
            // shop shutters down, loot confiscated) so it is closed when the player walks back from the hospital/precinct.
            sealActiveHeistsOnDefeat();
            resetSwim();
            updateHUD();
        }
    }

    // Probation after a respray: lie low or the heat comes back
    if (player.probation > 0) {
        player.probation -= dt;
        if (player.probation <= 0) {
            player.probation = 0;
            player.probationWanted = 0;
            updateHUD();
        }
    }

    if (Math.floor(player.wanted) >= 1) {
        game.policeFlowTimer -= dt;
        if (game.policeFlowTimer <= 0) {
            game.policeFlowTimer = 0.25;
            updatePoliceFlowField();
        }
    }

    // Heat: line-of-sight cooldown, capped pursuit dispatch, roadblocks, spike strips, ambulances & fire trucks
    updateHeat(dt);
    updateEnforcement(dt); // APB sightings and borough curfews
    updateFavors(); // a revoked favor's retaliation
    updateSites(); // gate guards and bridge checkpoints (only while a rule is active and the player is near)
    updateRoadblocks(dt);
    updateSpikes();
    updateEmergency(dt);

    // --- PLAYER CONTROLS ---
    player.fireTimer = Math.max(0, player.fireTimer - dt);
    player.carHitT = Math.max(0, player.carHitT - dt);
    player.exitGrace = Math.max(0, player.exitGrace - dt);

    const it = readIntent(!!player.inCar);

    if (player.deadTimer <= 0) {
        if (player.inCar?.rail) {
            // A cutscene rail drives this car kinematically (cutscene.js wrote its pose): just follow it
            player.x = player.inCar.x;
            player.y = player.inCar.y;
            player.angle = player.inCar.angle;
        } else if (player.inCar) {
            // Driving Physics
            const car = player.inCar;
            const spec = car.spec;
            const flats = flatCount(car);
            const hbrake = handbrakeHeld(it, spec);
            const trac = tractionAt(car.x, car.y); // 1 dry, down to 0.55 on a soaked road

            if (car.airborne || car.sink > 0) {
                // Wheels off the ground (or going under): no steering, no braking, no screech
                car.slip = 0;
                car.handbrake = false;
                car.throttle = 0;
            } else {
                const forwardX = Math.cos(car.angle);
                const forwardY = Math.sin(car.angle);
                const rightX = -forwardY;
                const rightY = forwardX;

                let forwardSpeed = car.vx * forwardX + car.vy * forwardY;
                let lateralSpeed = car.vx * rightX + car.vy * rightY;

                // Analog throttle (-1..1) and heading error for point-to-go steering
                const { throttle, headingErr } = driveCommand(car, it);

                if (throttle > 0) {
                    forwardSpeed += spec.accel * towLoad(car) * throttle * dt;
                } else if (throttle < 0) {
                    forwardSpeed += spec.accel * towLoad(car) * 0.8 * trac * throttle * dt;
                } else {
                    forwardSpeed *= 1 - 1.6 * dt;
                }

                // Handbrake drift!
                if (hbrake) {
                    forwardSpeed *= 1 - 3.2 * trac * dt;
                    lateralSpeed *= 0.965;
                    if (!flats && Math.hypot(car.vx, car.vy) > 130) {
                        addDecal(
                            'skid',
                            car.x - forwardX * 18 + rightX * 10,
                            car.y - forwardY * 18 + rightY * 10,
                            car.angle,
                            6
                        );
                        addDecal(
                            'skid',
                            car.x - forwardX * 18 - rightX * 10,
                            car.y - forwardY * 18 - rightY * 10,
                            car.angle,
                            6
                        );
                    }
                } else {
                    // Blown tires: permanently loose tail-slide
                    lateralSpeed *= flats
                        ? 1 - (1 - spec.grip) * (flats >= 3 ? 0.25 : 0.45)
                        : slideGrip(spec.grip, trac);
                    if (!flats && Math.abs(lateralSpeed) > 75) {
                        addDecal(
                            'skid',
                            car.x - forwardX * 18 + rightX * 10,
                            car.y - forwardY * 18 + rightY * 10,
                            car.angle,
                            5
                        );
                        addDecal(
                            'skid',
                            car.x - forwardX * 18 - rightX * 10,
                            car.y - forwardY * 18 - rightY * 10,
                            car.angle,
                            5
                        );
                    }
                }

                const topSpeed = spec.maxSpeed * flatSpeedMul(car) * towTopMul(car);
                if (forwardSpeed > topSpeed) forwardSpeed += (topSpeed - forwardSpeed) * Math.min(1, 5 * dt);
                forwardSpeed = Math.max(-topSpeed * 0.42, Math.min(topSpeed, forwardSpeed));

                // Steering scales smoothly with vehicle movement (Tank can pivot in place!)
                const steerFactor = spec.isTank
                    ? 2.2
                    : Math.min(1, Math.abs(forwardSpeed) / 95) *
                      (forwardSpeed >= -5 ? 1 : -1) *
                      3.1 *
                      (spec.steer ?? 1);
                if (it.stickOn) {
                    const turn = Math.max(-1, Math.min(1, headingErr / 0.5)) * Math.abs(steerFactor) * dt;
                    car.angle += Math.abs(turn) > Math.abs(headingErr) ? headingErr : turn;
                } else {
                    if (it.left) car.angle -= steerFactor * dt;
                    if (it.right) car.angle += steerFactor * dt;
                    // Analog pad steering: the same signed steerFactor, so it reverses exactly like A / D
                    if (it.padDrive && it.steer) car.angle += steerFactor * it.steer * dt;
                }

                if (flats) {
                    // Pulls toward the blown side (right wheels are bits 1 and 3)
                    const pc = car.poppedTires;
                    const pull = ((pc >> 1) & 1) + ((pc >> 3) & 1) - (pc & 1) - ((pc >> 2) & 1);
                    car.angle += pull * 0.2 * Math.min(1, Math.abs(forwardSpeed) / 200) * dt;
                    updateRimSparks(car, dt);
                }

                car.vx = Math.cos(car.angle) * forwardSpeed + -Math.sin(car.angle) * lateralSpeed;
                car.vy = Math.sin(car.angle) * forwardSpeed + Math.cos(car.angle) * lateralSpeed;
                car.speed = Math.hypot(car.vx, car.vy);
                car.slip = Math.abs(lateralSpeed); // read by the screech loop
                car.handbrake = !!hbrake;
                car.throttle = Math.abs(throttle);

                // Fire engine roof cannon: Fire / Space blasts a pressurised jet
                if (spec.turret && it.jetHeld) {
                    sprayWater(car, dt);
                }

                // Tank main cannon!
                if (spec.isTank && it.cannonHeld && player.fireTimer <= 0) {
                    player.fireTimer = 0.9;
                    const tg = tankGeom(car);
                    const tipX = car.x + Math.cos(car.angle) * tg.ring + Math.cos(car.turretAngle) * tg.barrel;
                    const tipY = car.y + Math.sin(car.angle) * tg.ring + Math.sin(car.turretAngle) * tg.barrel;
                    fireWeapon(tipX, tipY, car.turretAngle, WIDX.rocket, true);
                    // Muzzle flare: a few orange-yellow pixels off the barrel tip
                    for (let i = 0, n = 3 + ((simRand() * 3) | 0); i < n; i++) {
                        const a = car.turretAngle + (simRand() - 0.5) * 0.7;
                        const sp = 70 + simRand() * 110;
                        particles.spawn(
                            tipX,
                            tipY,
                            Math.cos(a) * sp + car.vx,
                            Math.sin(a) * sp + car.vy,
                            2 + ((simRand() * 2) | 0),
                            simRand() < 0.5 ? '#ffd400' : '#ff8a2a',
                            0.14,
                            0.14,
                            PF.SQUARE
                        );
                    }
                }
            }

            // Drive-by: pistol / uzi out of the side window. Only the fire inputs reach here (mouse / Ctrl / #touch-fire):
            // Space stays the handbrake in every car, so holding it to drift never spends a round.
            if (!spec.isTank && !spec.turret && it.fireHeld && player.fireTimer <= 0) {
                const slot = driveBySlot();
                if (slot !== null) {
                    const aim = driveByAim(car);
                    player.weaponIdx = slot;
                    player.ammo[slot]--;
                    player.fireTimer = WEAPONS[slot].cooldown;
                    fireWeapon(aim.x, aim.y, aim.angle, slot, true);
                    if (player.ammo[slot] === 0) player.weaponIdx = bestLoadedWeapon(player.ammo);
                    updateHUD();
                }
            }

            player.x = car.x;
            player.y = car.y;
            player.angle = car.angle;
            player.level = car.level; // stepping out lands on the floor the car is on
            player.z = car.level > 0 ? car.z : 0;
        } else {
            // On-Foot Movement
            const { mx, my, pace, moving } = footCommand(it);
            if (moving) {
                const walkSpeed = (player.swimming ? 95 : 165) * pace;
                const lv = player.level;
                // 4 px pieces (a normal step is under 3 px, so this only splits a hitch-spike step)
                const pieces = Math.max(1, Math.ceil((walkSpeed * dt) / 4));
                const sx = (mx * walkSpeed * dt) / pieces;
                const sy = (my * walkSpeed * dt) / pieces;
                for (let k = 0; k < pieces; k++) {
                    const nx = player.x + sx;
                    const ny = player.y + sy;
                    if (
                        !walkBlockedAt(nx, player.y, 11, lv, player.z) &&
                        !trunkBlocks(player.x, player.y, nx, player.y, 11)
                    )
                        player.x = nx;
                    if (
                        !walkBlockedAt(player.x, ny, 11, lv, player.z) &&
                        !trunkBlocks(player.x, player.y, player.x, ny, 11)
                    )
                        player.y = ny;
                }
                player.angle = Math.atan2(my, mx);
                player.walkCycle += dt * 12 * pace;
            }

            followWalkerSurface(player);
            updateSwim(dt);
            if (nearInterior(player.x, player.y))
                depenetrateInterior(player, 11); // never wedge on a shop jamb
            else depenetrateWalker(player); // ...or inside any other wall edge: out to the nearest walkable spot

            // Aim toward mouse when firing with mouse
            if (mouse.down && !cutscene.lock) {
                player.angle = Math.atan2(mouse.worldY - player.y, mouse.worldX - player.x);
            } else if (it.aimOn) {
                player.angle = it.aimAngle; // right stick
            }

            // Shooting on foot
            if (it.fireHeld && player.fireTimer <= 0) {
                const w = WEAPONS[player.weaponIdx];
                if (player.ammo[player.weaponIdx] > 0) {
                    // Touch FIRE: nudge aim onto the best nearby target
                    if (it.assistAim) {
                        const t = findAimTarget(player.x, player.y, player.angle);
                        if (t) player.angle = Math.atan2(t.y - player.y, t.x - player.x);
                    }
                    if (player.ammo[player.weaponIdx] !== Infinity) {
                        player.ammo[player.weaponIdx]--;
                    }
                    player.fireTimer = w.cooldown;
                    fireWeapon(player.x, player.y, player.angle, player.weaponIdx, true);
                    if (player.ammo[player.weaponIdx] === 0) {
                        player.weaponIdx = bestLoadedWeapon(player.ammo);
                    }
                    updateHUD();
                }
            }
        }
    }

    updateBays(dt);
    updateCarBombs(dt);
    updateGangs(dt);
    // Civic fleet bookkeeping (unlink stolen/wrecked rigs, off-screen restock, precinct gate hold) before the car pass
    updateFleet(dt);
    // Signal heads follow the deterministic clock; poll downed poles so a junction degrades to caution immediately.
    updateSignals(dt);
    // --- UPDATE VEHICLES & COLLISIONS ---
    carHash.build(cars);
    pedHash.build(peds);
    recountResidents(cars);
    for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        if (c.hp <= 0) continue;
        if (c.doorT > 0) c.doorT -= dt;
        // Cutscene extras: a ghosted traffic car is out of the scene entirely; a railed one is placed by the script
        if (c.ghost || c.rail) continue;

        // Tank turret: slews toward the cursor (recent mouse) else back onto the hull heading
        if (c.spec.isTank || c.spec.turret) {
            const aim = c.rescue?.kind === 'fire' && c.rescue.target ? c.rescue.target : null;
            c.targetAngle = aim
                ? Math.atan2(aim.y - c.y, aim.x - c.x)
                : c === player.inCar && simClock.now - mouse.movedAt < 3
                  ? Math.atan2(mouse.worldY - c.y, mouse.worldX - c.x)
                  : c === player.inCar && pad.active && pad.aimOn
                    ? pad.aimAngle
                    : c === player.inCar && game.touchMode && (c.spec.isTank || keys['Fire'])
                      ? touchTurretAngle(c)
                      : c.angle;
            const dA = normalizeAngle(c.targetAngle - c.turretAngle);
            const step = 2.5 * dt;
            c.turretAngle = normalizeAngle(c.turretAngle + (Math.abs(dA) <= step ? dA : Math.sign(dA) * step));
        }

        // AI Traffic & Police Pursuit Logic
        const free = !c.airborne && !(c.sink > 0); // wheels on the ground and above water
        if (c !== player.inCar && c.driver && free) {
            // Only dispatched pursuers hunt the player (capped per wanted level, see heat.js)
            if (c.aiMode === 'police' && !c.pursuit) {
                c.aiMode = 'traffic';
                c.sirenOn = false;
            }

            if (c.aiMode === 'police') {
                updatePoliceCarAI(c, dt);
            } else if (c.aiMode === 'rescue') {
                updateRescueCarAI(c, dt);
            } else if (c.aiMode === 'return_home') {
                updateReturnHomeAI(c, dt);
            } else if (c.aiMode === 'parking') {
                updateParkingAI(c, dt);
            } else if (c.aiMode === 'unparking') {
                updateUnparkAI(c, dt);
            } else if (c.aiMode === 'traffic') {
                updateTrafficCarAI(c, dt);

                // Recycle far-away traffic cars onto nearby avenues so streets around player stay lively. PR 22 also
                // recycles a genuinely unsalvageable >9 s jam once it is safely off screen.
                if (
                    c !== mission.targetEntity &&
                    (c.wantRecycle || Math.hypot(c.x - player.x, c.y - player.y) > 2200) &&
                    !isOnScreen(c.x, c.y, 200)
                ) {
                    c.wantRecycle = false;
                    const spot = pickRoadSpawnNear(player.x, player.y, 820, 1350);
                    if (spot) {
                        // Re-roll the model for the district it lands in, so traffic shifts as you cross town
                        const keepId = c.id; // same car object, same identity
                        c._grime = undefined;
                        c._gs = 0;
                        initCar(c, pickCarType(getDistrictAt(spot.x, spot.y)), spot.x, spot.y, spot.angle, 'traffic');
                        c.id = keepId;
                        c.vx = Math.cos(spot.angle) * c.cruiseSpeed;
                        c.vy = Math.sin(spot.angle) * c.cruiseSpeed;
                    }
                }
            }
        } else if (c !== player.inCar && free && !c.towedBy) {
            // Parked car friction (a hooked car rolls on its own tyres: sim/tow.js owns its motion)
            c.vx *= 1 - 4 * dt;
            c.vy *= 1 - 4 * dt;
            if (c.stranded) updateStrandedCruiser(c);
        }

        // Integrate position & wall bounce, in sub-steps so a fast car can't skip a thin parapet
        const rad = c.spec.w * 0.52;
        if (!c.airborne && c.sink === 0) unstickBridgeRail(c, rad); // slide off a bridge guardrail before it rejects x moves
        const safeX = c.x;
        const safeY = c.y;
        // (a hooked car is moved by sim/tow.js after this pass: no integration here)
        // 4 px pieces: thinner than the 8-12 px parapets and rails, so even a 600 px/s car (or a 1/20 s hitch step) never
        // jumps a wall; the pieces only exist above 240 px/s, a slower car still takes one
        const steps = c.towedBy ? 0 : Math.min(24, Math.max(1, Math.ceil((Math.hypot(c.vx, c.vy) * dt) / 4)));
        const sdt = dt / steps;
        // a car in the air meets the barriers of whatever floor it is flying over (the roof kicker's far side)
        const lvl = c.airborne ? airborneLevel(c, rad) : c.level;
        for (let k = 0; k < steps; k++) {
            const nx = c.x + c.vx * sdt;
            const hx = blockerAt(nx, c.y, rad, c.z, lvl);
            if (!hx) {
                c.x = nx;
            } else if (carBreaks(c, hx)) {
                if (hx.kind === 'atrium') smashAtrium(c, hx);
                else {
                    breakBarrier(hx);
                    if (c === player.inCar) addCrime('prop', { x: c.x, y: c.y });
                }
                c.vx *= 0.82;
                c.vy *= 0.82;
                c.x = nx;
            } else {
                if (Math.abs(c.vx) > 190) {
                    damageCar(c, Math.abs(c.vx) * 0.06);
                    bump(c, Math.abs(c.vx));
                    spillRider(c, Math.abs(c.vx), SPILL.wall);
                    if (c === player.inCar) {
                        camera.shake = Math.max(camera.shake, 5);
                        buzz(20);
                    }
                }
                c.vx *= -0.35;
            }

            const ny = c.y + c.vy * sdt;
            const hy = blockerAt(c.x, ny, rad, c.z, lvl);
            if (!hy) {
                c.y = ny;
            } else if (carBreaks(c, hy)) {
                if (hy.kind === 'atrium') smashAtrium(c, hy);
                else {
                    breakBarrier(hy);
                    if (c === player.inCar) addCrime('prop', { x: c.x, y: c.y });
                }
                c.vx *= 0.82;
                c.vy *= 0.82;
                c.y = ny;
            } else {
                if (Math.abs(c.vy) > 190) {
                    damageCar(c, Math.abs(c.vy) * 0.06);
                    bump(c, Math.abs(c.vy));
                    spillRider(c, Math.abs(c.vy), SPILL.wall);
                    if (c === player.inCar) {
                        camera.shake = Math.max(camera.shake, 5);
                        buzz(20);
                    }
                }
                c.vy *= -0.35;
            }
        }

        // A NaN / Infinity position or velocity must never spread: roll back to the last good spot
        if (!Number.isFinite(c.x + c.y + c.vx + c.vy)) {
            c.x = Number.isFinite(safeX) ? safeX : player.x;
            c.y = Number.isFinite(safeY) ? safeY : player.y;
            c.vx = c.vy = c.speed = 0;
        }

        // The barge deck carries whatever is already standing on it. Applied BEFORE the surface probe, so a fast
        // car (9 px per tick at full speed) cannot step past the coaming between two frames and fall in.
        if (c.onBarge && !c.airborne && c.sink === 0) {
            c.x += barge.dx;
            c.y += barge.dy;
            deckClamp(c);
        } else if (!c.airborne && c.sink === 0) {
            pierClamp(c); // a car on a permanent pier stays inside its berth lane
        }

        // Ramps, flight, landing, plunging into the river
        updateCarVertical(c, dt);

        // Solid shipping containers on the barge: a car riding the deck (z < roof) cannot drive through them. A car on
        // a container roof (z = CONTAINER_Z) is above the collision and can roll off the edge onto the deck.
        if (c.onBarge && !c.airborne && c.sink === 0 && c.z < CONTAINER_Z - 4) bargeContainerResolve(c, c.spec.w / 2);

        // Tree trunks (solid) & bushes (drive-through drag + leaf burst)
        if (free) collideCarFoliage(c, dt);

        // Car-to-Car Collisions
        const near = carHash.query(c.x, c.y, 110, i); // cars after i within reach, ascending (same order as all-pairs)
        for (let k = 0; k < near; k++) {
            const o = cars[carHash.out[k]];
            let dx = o.x - c.x;
            let dy = o.y - c.y;
            let dist = Math.hypot(dx, dy);
            const minDist = (c.spec.w + o.spec.w) * 0.78;
            // a hooked pair is held by the tow bar: it must not fight its own contact push
            if (dist < minDist && sameLevel(c, o) && c.towing !== o && c.towedBy !== o) {
                if (dist < 0.001) {
                    // Exactly stacked: push apart along a fixed axis instead of dividing by zero
                    dx = -Math.sin(c.angle);
                    dy = Math.cos(c.angle);
                    dist = 0;
                }
                const len = dist || 1;
                const nxCol = dx / len;
                const nyCol = dy / len;
                const overlap = minDist - dist;
                const cm = c.spec.mass || 1;
                const om = o.spec.mass || 1;
                const cShare = om / (cm + om); // the lighter car gets shoved more
                c.x -= nxCol * overlap * cShare;
                c.y -= nyCol * overlap * cShare;
                o.x += nxCol * overlap * (1 - cShare);
                o.y += nyCol * overlap * (1 - cShare);

                const relV = Math.hypot(c.vx - o.vx, c.vy - o.vy);
                if (relV > 140) {
                    bump(c, relV);
                    spillRider(c, relV, SPILL.car);
                    spillRider(o, relV, SPILL.car);
                    if (c === player.inCar || o === player.inCar) {
                        const other = c === player.inCar ? o : c;
                        addCrime(other.spec.isPolice ? 'copBump' : 'bump', { x: other.x, y: other.y });
                    }
                    // Battle Tank crushes cars instantly!
                    if (c.spec.isTank && c === player.inCar && o.hp > 0) {
                        destroyCar(o, true);
                    } else if (o.spec.isTank && o === player.inCar && c.hp > 0) {
                        destroyCar(c, true);
                    } else {
                        damageCar(c, relV * 0.08 * cShare);
                        damageCar(o, relV * 0.08 * (1 - cShare));
                    }
                }
                const avgVx = (c.vx * cm + o.vx * om) / (cm + om);
                const avgVy = (c.vy * cm + o.vy * om) / (cm + om);
                c.vx = avgVx - nxCol * 90 * cShare;
                c.vy = avgVy - nyCol * 90 * cShare;
                o.vx = avgVx + nxCol * 90 * (1 - cShare);
                o.vy = avgVy + nyCol * 90 * (1 - cShare);
            }
        }

        // A hull the shove, a spin or a hitch step left inside a wall is pushed to the nearest clear spot
        depenetrateCar(c, c === player.inCar);

        // Cars vs people on foot. A fast car driving INTO someone hurts and bowls them over;
        // a parked, stopped or creeping car (or one driving away) is just a solid hull that shoves you clear.
        // Only bodies on the same floor touch (sameFloor: same stacked level, within CAR_H): the queries stay as they were.
        if (free) {
            const carSpd = Math.hypot(c.vx, c.vy);
            const reach = c.spec.l / 2 + 16;
            // Bounded ped query instead of a full sweep (this used to be O(cars x peds) every tick). The +64 slack
            // covers the shove applied to earlier peds in this same pass, which mutates positions after the bucket
            // build. Ascending ped index keeps the hit/damage order — and therefore the simRand stream — identical.
            const nearPeds = pedHash.query(c.x, c.y, reach + 64);
            for (let pk = 0; pk < nearPeds; pk++) {
                const p = peds[pedHash.out[pk]];
                if (p.hp <= 0 || p.role === 'medic' || !sameFloor(c, p)) continue;
                if (Math.abs(p.x - c.x) > reach || Math.abs(p.y - c.y) > reach) continue;
                const ct = carHullContact(c, p.x, p.y, 7);
                if (!ct) continue;
                if (!carStrikes(c, carSpd, ct)) {
                    // Parked, stopped or creeping, or driving away: just a solid hull that shoves them clear
                    if (!isSolidAt(p.x + ct.nx * ct.depth, p.y + ct.ny * ct.depth, 8)) {
                        p.x += ct.nx * ct.depth;
                        p.y += ct.ny * ct.depth;
                    }
                    continue;
                }
                if (carSpd < CAR_NUDGE_SPEED) {
                    // TIER 1: a low-speed bumper nudge. Zero damage, an annoyed step-back, no bloodshed.
                    shovePed(p, c, ct, carSpd);
                    p.panicTimer = Math.max(p.panicTimer, 1.2);
                    impact.nudges++;
                    if (c === player.inCar && carSpd > 50) audio.thump(p.x, p.y);
                    continue;
                }
                if (p.hurtCd > 0) {
                    // Already hit inside the immunity window (same hull on the next frame, or a second car): no
                    // further damage, just keep them sliding off the nose.
                    shovePed(p, c, ct, carSpd * 0.5);
                    continue;
                }
                if (carSpd < CAR_LETHAL_SPEED) {
                    // TIER 2: survivable fender-bender knockdown — 6..16 HP, stunned for 1.1 s, then they scurry
                    p.hurtCd = PED_HURT_CD;
                    p.knockdownT = PED_KNOCKDOWN_T;
                    shovePed(p, c, ct, carSpd);
                    impact.knockdowns++;
                    damagePed(p, impactDamage(carSpd), c === player.inCar);
                    if (c === player.inCar) audio.thump(p.x, p.y);
                } else {
                    // TIER 3: classic GTA plow (28..150): blood and a corpse, as it always was
                    p.hurtCd = PED_HURT_CD;
                    p.knockdownT = PED_KNOCKDOWN_T;
                    shovePed(p, c, ct, carSpd);
                    impact.plows++;
                    damagePed(p, impactDamage(carSpd), c === player.inCar);
                    if (c === player.inCar) audio.thump(p.x, p.y);
                }
            }
            if (
                !player.inCar &&
                player.deadTimer <= 0 &&
                sameFloor(c, player) &&
                Math.abs(player.x - c.x) < reach + 6
            ) {
                const ct = carHullContact(c, player.x, player.y, 11);
                if (ct && carStrikes(c, carSpd, ct) && player.carHitT <= 0) {
                    player.carHitT = 0.35;
                    audio.thump(player.x, player.y);
                    damagePlayer(carSpd * 0.12);
                    const kx = player.x + (c.vx / carSpd) * 26;
                    const ky = player.y + (c.vy / carSpd) * 26;
                    if (!walkBlockedAt(kx, player.y, 11, player.level, player.z)) player.x = kx;
                    if (!walkBlockedAt(player.x, ky, 11, player.level, player.z)) player.y = ky;
                } else if (ct) {
                    const px = player.x + ct.nx * ct.depth;
                    const py = player.y + ct.ny * ct.depth;
                    if (!walkBlockedAt(px, py, 11, player.level, player.z)) {
                        player.x = px;
                        player.y = py;
                    }
                }
            }
        }

        // Smoke & Fire when vehicle is heavily damaged
        if (c.hp < c.maxHp * 0.38 && c.hp > 0) {
            c.burnTimer += dt;
            if (simRand() < 0.35) {
                particles.spawn(
                    c.x + Math.cos(c.angle) * c.spec.l * 0.32 + (simRand() - 0.5) * 6,
                    c.y + Math.sin(c.angle) * c.spec.l * 0.32 + (simRand() - 0.5) * 6,
                    (simRand() - 0.5) * 25,
                    -20 - simRand() * 25,
                    2 + ((simRand() * 2) | 0),
                    c.hp < c.maxHp * 0.18 ? '#ff8a2a' : '#52525b',
                    0.45,
                    0.45,
                    PF.SQUARE
                );
            }
            if (c.hp < c.maxHp * 0.15) {
                c.hp -= dt * 9; // Catching fire!
            }
        }

        if (c.hp <= 0 && !c.sunk) {
            destroyCar(c, c === player.inCar);
        }
    }
    updateTow(dt); // hooked pairs: the tow bar has the last word on the towed car's position
    reapSunk();
    updateTiers();
    carHash.build(cars); // fresh positions for the pedestrian pass
    updateParkingLife(dt); // PR 22 park/walk handoffs (hash01 only: zero simRand draws)

    updateFoliage(dt);

    if (player.inCar) {
        player.x = player.inCar.x;
        player.y = player.inCar.y;
    }

    // --- UPDATE PEDESTRIANS ---
    drownPeds();
    // Cutaway shop crews hydrate/dehydrate and run their own (counter-aware) AI before the pedestrian pass owns each ped.
    updateInteriors(dt);
    const parkLoop = LANDMARKS.parkLoop;
    const pedDensity = life.enabled ? citizenDensity() : 1; // one clock read for the whole pass

    for (let i = peds.length - 1; i >= 0; i--) {
        const p = peds[i];
        if (p.hp <= 0) {
            freePed(peds.splice(i, 1)[0]);
            continue;
        }
        if (p.store) continue; // shop crew: owned by updateInteriors (below), not the generic street AI
        if (p.missionPed) {
            updateMissionPed(p, dt); // placed on purpose (mission / NPC schedule): no street AI, no random culling
            continue;
        }

        // Knocked back by a water cannon blast
        if (p.kbx || p.kby) {
            const kx = p.x + p.kbx * dt;
            const ky = p.y + p.kby * dt;
            if (!isSolidAt(kx, p.y, 8)) p.x = kx;
            if (!isSolidAt(p.x, ky, 8)) p.y = ky;
            const k = Math.max(0, 1 - 4 * dt);
            p.kbx *= k;
            p.kby *= k;
            if (Math.abs(p.kbx) + Math.abs(p.kby) < 12) p.kbx = p.kby = 0;
        }

        // Impact immunity + knockdown clock, and this ped's own temperament/attention state for the frame (PR 15)
        if (p.hurtCd > 0) p.hurtCd = Math.max(0, p.hurtCd - dt);
        if (p.knockdownT > 0) p.knockdownT = Math.max(0, p.knockdownT - dt);
        const temper = TEMPER[p.temper];
        const distracted = p.role === 'civilian' && isDistracted(p.traitSeed, simClock.now);

        // Reflexively dodge fast oncoming cars!
        if (p.role === 'civilian' || p.role === 'hallelujah') {
            const nearCars = carHash.query(p.x, p.y, 168);
            for (let k = 0; k < nearCars; k++) {
                const c = cars[carHash.out[k]];
                if (c.hp <= 0) continue;
                const cSpd = Math.hypot(c.vx, c.vy);
                const dx = p.x - c.x;
                const dy = p.y - c.y;
                const d = Math.hypot(dx, dy);
                // A horn within earshot snaps a distracted walker awake immediately, mid-stride
                if (c.hornAt > 0 && simClock.now - c.hornAt < 0.35 && d < 180) {
                    p.panicTimer = Math.max(p.panicTimer, 2.6);
                }
                const asleep = distracted && p.panicTimer <= 0; // pager-walkers react late to a car...
                if (cSpd < (asleep ? 175 : 135)) continue;
                if (d < (asleep ? 70 : 120)) {
                    const approachDot = (dx * c.vx + dy * c.vy) / (d * cSpd);
                    if (approachDot > 0.78) {
                        if (p.panicTimer <= 0) impact.nearMisses++; // a genuine "that was close" dive
                        p.panicTimer = 2.8;
                        // Dive perpendicular to oncoming vehicle toward nearest sidewalk. Keep the dive the walker is
                        // already running: re-aiming every frame flips a pinned ped 180 degrees on the spot.
                        const perpA = Math.atan2(c.vy, c.vx) + Math.PI * 0.5;
                        const perpB = perpA + Math.PI;
                        const dive = isSidewalkAt(p.x + Math.cos(perpA) * 28, p.y + Math.sin(perpA) * 28)
                            ? perpA
                            : perpB;
                        if (Math.abs(normalizeAngle(p.angle - dive)) < Math.PI * 0.75) p.angle = dive;
                        break;
                    }
                }
            }
        }

        const distP = Math.hypot(player.x - p.x, player.y - p.y);
        if (
            ((p.role === 'civilian' && distP > 2600) ||
                (p.role === 'gangster' && distP > 2200) ||
                (isLaw(p) && !p.cover && distP > 1800)) &&
            simRand() < dt * 0.4 * (2 - pedDensity)
        ) {
            freePed(peds.splice(i, 1)[0]);
            continue;
        }
        const canSeePlayer = distP < 420 && hasLineOfSight(p.x, p.y, player.x, player.y);

        // Dismounted crew: go back to the cruiser when you are far away (or the heat is off), unless it is gone
        if (p.cruiser && (p.cruiser.hp <= 0 || p.cruiser.aiMode === 'player' || !cars.includes(p.cruiser))) {
            p.cruiser = null;
        }
        if (p.cruiser) {
            if (distP > 420 || Math.floor(player.wanted) < 1 || player.deadTimer > 0) p.retreat = true;
            else if (distP < 300) p.retreat = false;
        }

        if (p.cruiser && p.retreat) {
            if (returnToCruiser(p, dt)) {
                freePed(peds.splice(i, 1)[0]);
                continue;
            }
        } else if (p.role === 'medic') {
            updateMedic(p, dt);
        } else if (isLaw(p) && Math.floor(player.wanted) >= 1 && distP < 520 && !playerIsDown()) {
            updateLawPed(p, dt, distP, canSeePlayer);
        } else if (p.cover) {
            p.angle = Math.atan2(player.y - p.y, player.x - p.x); // roadblock officer holding the line
        } else if ((p.role === 'boss' || p.role === 'guard') && distP < 400 && !playerIsDown()) {
            const aimAng = Math.atan2(player.y - p.y, player.x - p.x);
            p.angle = steerAroundTrunks(p.x, p.y, canSeePlayer ? aimAng : applyWallFeelers(p.x, p.y, aimAng, 30));
            if (!canSeePlayer || distP > 190) {
                const nx = p.x + Math.cos(p.angle) * p.speed * dt;
                const ny = p.y + Math.sin(p.angle) * p.speed * dt;
                if (!isSolidAt(nx, ny, 8) && !trunkBlocks(p.x, p.y, nx, ny, 8)) {
                    p.x = nx;
                    p.y = ny;
                }
            }
            p.shootTimer -= dt;
            if (canSeePlayer && p.shootTimer <= 0) {
                p.shootTimer = p.weapon === 'shotgun' ? 1.2 : 0.55;
                const wslot = p.weapon === 'shotgun' && distP < 220 ? WIDX.shotgun : WIDX.uzi;
                fireWeapon(p.x, p.y, aimAng, wslot, false, p.level);
            }
        } else if (p.role === 'gangster' && !playerIsDown()) {
            p.hostileTimer = Math.max(0, (p.hostileTimer || 0) - dt);
            if (p.hostileTimer > 0 && distP < 420) {
                // Provoked: pull a pistol and chase
                const aimAng = Math.atan2(player.y - p.y, player.x - p.x);
                p.angle = steerAroundTrunks(p.x, p.y, canSeePlayer ? aimAng : applyWallFeelers(p.x, p.y, aimAng, 30));
                if (!canSeePlayer || distP > 170) {
                    const nx = p.x + Math.cos(p.angle) * 85 * dt;
                    const ny = p.y + Math.sin(p.angle) * 85 * dt;
                    if (!isSolidAt(nx, ny, 8) && !trunkBlocks(p.x, p.y, nx, ny, 8)) {
                        p.x = nx;
                        p.y = ny;
                    }
                }
                p.shootTimer -= dt;
                if (canSeePlayer && p.shootTimer <= 0) {
                    p.shootTimer = 0.75;
                    p.angle = aimAng;
                    fireWeapon(p.x, p.y, aimAng, WIDX.pistol, false, p.level);
                }
            } else {
                // Idle: shuffle around the home courtyard
                const t = LANDMARKS.gangTurfs[p.turf];
                p.wpT = (p.wpT || 0) - dt;
                if (!p.wp || p.wpT <= 0 || Math.hypot(p.wp.x - p.x, p.wp.y - p.y) < 20) {
                    p.wp = {
                        x: t.x0 + 30 + simRand() * (t.x1 - t.x0 - 60),
                        y: t.y0 + 30 + simRand() * (t.y1 - t.y0 - 60)
                    };
                    p.wpT = 4 + simRand() * 4;
                }
                p.angle = steerAroundTrunks(p.x, p.y, Math.atan2(p.wp.y - p.y, p.wp.x - p.x));
                const nx = p.x + Math.cos(p.angle) * p.speed * dt;
                const ny = p.y + Math.sin(p.angle) * p.speed * dt;
                if (!isSolidAt(nx, ny, 8) && !trunkBlocks(p.x, p.y, nx, ny, 8)) {
                    p.x = nx;
                    p.y = ny;
                } else p.wpT = Math.min(p.wpT, 1.5); // blocked: hold before picking another spot, no per-frame re-aim
            }
        } else if (p.role === 'hallelujah' && p.panicTimer <= 0) {
            // Synchronized Central Park jogger conga patrol!
            const wp = parkLoop[p.waypointIdx || 0];
            if (Math.hypot(wp.x - p.x, wp.y - p.y) < 20) {
                p.waypointIdx = ((p.waypointIdx || 0) + 1) % parkLoop.length;
            }
            const nextWp = parkLoop[p.waypointIdx || 0];
            p.angle = steerAroundTrunks(p.x, p.y, Math.atan2(nextWp.y - p.y, nextWp.x - p.x));
            p.x += Math.cos(p.angle) * p.speed * dt;
            p.y += Math.sin(p.angle) * p.speed * dt;
        } else {
            // Normal sidewalk stroll, safe zebra-crosswalk crossing, or panic sprint
            if (p.knockdownT > 0) continue; // knocked down: lie still while the shove and the stun play out
            if (p.panicTimer > 0) p.panicTimer -= dt;
            const panic = p.panicTimer > 0;
            const rainHurry = p.role === 'civilian' && weather.rain01 > 0.35 ? 1.3 : 1;
            // Mid-crosswalk awareness: a car bearing down inside 1.3 s makes them HUSTLE (1.55x) toward the curb
            // they came from; caught mid-junction with no curb within a stride, they sprint straight across.
            let hustle = 1;
            let curbAim = null;
            if (tileAtWorld(p.x, p.y) === T_ROAD_X && !curbClear(p.x, p.y, 1.3, false)) {
                hustle = 1.55;
                curbAim = nearestCurbAngle(p.x, p.y, 28);
            }
            const spd = (panic ? 118 : p.speed * (p.role === 'civilian' ? temper.walk : 1) * rainHurry) * hustle;
            const heading = curbAim ?? steerAroundTrunks(p.x, p.y, p.angle);
            const onPavement = isSidewalkAt(p.x, p.y);
            let crossRoll; // at most one crossing roll per ped per frame, however many headings get tried

            // Pedestrians stay on sidewalks/parks, only entering roads at T_ROAD_X crosswalks when clear of cars!
            // `allowRoad` is the panicked last resort: only after every sidewalk escape angle has been tried.
            const tryStep = (ang, allowRoad) => {
                const nx = p.x + Math.cos(ang) * spd * dt;
                const ny = p.y + Math.sin(ang) * spd * dt;
                if (isSolidAt(nx, ny, 8) || trunkBlocks(p.x, p.y, nx, ny, 8)) return false;
                const curT = tileAtWorld(p.x, p.y);
                const nt = tileAtWorld(nx, ny);
                let ok = isSidewalkAt(nx, ny) || (allowRoad && panic && !isSolidTile(nt));
                if (!ok && nt === T_ROAD_X) {
                    // If already crossing, finish crossing; if stepping off curb, wait for a real TTC gap
                    if (curT === T_ROAD_X) ok = true;
                    else {
                        crossRoll ??= simRand() < 0.35; // the 35% "can be bothered to cross" roll, unchanged
                        ok =
                            crossRoll &&
                            walkSignalOk(nx, ny, nx - p.x, ny - p.y, panic || distracted) &&
                            curbClear(nx, ny, temper.ttc, distracted);
                    }
                }
                // If somehow mid-road, walk shortest way off road
                if (!ok && isRoadTileType(curT) && isRoadTileType(nt)) ok = true;
                // Stranded off the pavement (shoved into an alley or a bay, or spawned there): walk on open ground
                // until they are back on a sidewalk, instead of being frozen by the sidewalk-only rule
                if (!ok && !onPavement && !isSolidTile(curT) && !isSolidTile(nt) && !isRoadTileType(nt)) ok = true;
                if (!ok) return false;
                // A stopped car is a solid hull too: stepping into one only gets shoved straight back out, so a
                // walker would shuffle against it forever. Walk round the parked ones (moving traffic still shoves).
                const nearCars = carHash.query(nx, ny, 40);
                for (let k = 0; k < nearCars; k++) {
                    const c = cars[carHash.out[k]];
                    if (c.airborne || Math.hypot(c.vx, c.vy) > 40) continue;
                    if (carHullContact(c, nx, ny, 7)) return false;
                }
                p.x = nx;
                p.y = ny;
                return true;
            };

            // The wanted heading first, then the escape fan: a blocked walker must find a way round in this same
            // frame, or it just stands there snapping 90-180 degrees a frame (a wedged one spins forever).
            // Panic prefers sidewalks across the whole fan first; only a walker with every sidewalk angle blocked
            // falls back to running over asphalt (the old code let panic jump straight into live traffic lanes).
            let stepped = false;
            for (const off of PED_ESCAPE_FAN) {
                if (!tryStep(heading + off, false)) continue;
                p.angle = normalizeAngle(heading + off);
                stepped = true;
                break;
            }
            if (!stepped && panic) {
                for (const off of PED_ESCAPE_FAN) {
                    if (!tryStep(heading + off, true)) continue;
                    p.angle = normalizeAngle(heading + off);
                    stepped = true;
                    break;
                }
            }
            if (!stepped) {
                // Boxed in: step out to open ground rather than turning on the spot
                const spot = nearestOpenFootPoint(p.x, p.y);
                if (spot) {
                    p.x = spot.x;
                    p.y = spot.y;
                }
                p.angle = normalizeAngle(heading + Math.PI);
            }
        }
        if (nearInterior(p.x, p.y)) depenetrateInterior(p, 8); // every walker near an interior (incl. pursuing cops)
    }

    // Anything else standing on the deck (a walker who bailed onto it, the player on foot) rides along too, and the
    // solid containers keep them out of their footprint.
    if (!player.inCar) pierClamp(player); // a walker on a permanent pier stays inside its lane
    // `onBarge` sticks while the walker stays inside the hull, so one carried under a fixed (never-lifting) overpass,
    // where surfaceAt reports the deck above, is not dropped. A walker on that deck above never had the flag.
    const aboard = (o) => surfaceAt(o.x, o.y).barge || (o.onBarge === true && hullAt(o.x, o.y));
    for (const p of peds) if (p.onBarge) p.onBarge = hullAt(p.x, p.y);
    player.onBarge = !player.inCar && player.deadTimer <= 0 && aboard(player);
    if (barge.dx || barge.dy) {
        const bx = barge.x;
        const by = barge.y;
        for (const p of peds) {
            if (p.hp <= 0 || Math.abs(p.x - bx) > 70 || Math.abs(p.y - by) > 200) continue;
            if (!aboard(p)) continue;
            p.onBarge = true;
            p.x += barge.dx;
            p.y += barge.dy;
            bargeContainerResolve(p, 9);
        }
        if (player.onBarge && Math.abs(player.x - bx) <= 70 && Math.abs(player.y - by) <= 200) {
            player.x += barge.dx;
            player.y += barge.dy;
        }
    }
    // a walker on foot on the deck is stopped by a container even while the barge is stationary
    if (player.onBarge) bargeContainerResolve(player, 11);

    // Keep city lively with ambient pedestrians
    if (life.enabled) updateCitizens();
    if (peds.length < 90 && simRand() < dt * 2) {
        const lvl = Math.floor(player.wanted);
        const wants = lvl >= 2 && simRand() < 0.25 && footCopRoom(lvl);
        // with the living city on, a table citizen steps into the bubble; otherwise (or if none is in range) roll one.
        // The density gate lets late-night / heavy-rain spawns through at 55% / 60% without a single RNG draw.
        if (wants || !life.enabled) spawnRandomPed(wants ? 'cop' : 'civilian', true);
        else if (ambientWakeAllowed() && !wakeCitizen()) spawnRandomPed('civilian', true);
    }

    // --- UPDATE BULLETS (ECS projectile system) ---
    // updateBullets() rebuilds pedHash first thing (the pedestrian pass above splices peds, which shifts indices).
    // updateFire() below relies on that build, so keep these two calls in this order.
    updateBullets(dt);
    // --- BURNING GROUND (molotov pools, flame embers, NBFD blazes) ---
    updateFire(dt);

    // --- PICKUPS ---
    player.comboTimer = Math.max(0, player.comboTimer - dt); // PTS drawer tucks 3.5 s after the last score event
    for (let i = pickups.length - 1; i >= 0; i--) {
        const pk = pickups[i];
        pk.hintT = Math.max(0, (pk.hintT || 0) - dt);
        const offFloor = (pk.level || 0) !== player.level; // a pickup on another storey cannot be reached from here
        if (pk.kind === 'cash') {
            // Physical cash wad: ~22 s lifetime, on-foot-only collection (roadkill from a car = $0 auto-cash), never respawns.
            pk.ttl = (pk.ttl ?? 22) - dt;
            if (pk.ttl <= 0) {
                pickups.splice(i, 1);
                continue;
            }
            if (player.deadTimer > 0 || player.inCar) continue;
            if (offFloor || Math.hypot(player.x - pk.x, player.y - pk.y) >= 28) continue;
            player.cash += pk.amount;
            audio.cash();
            spawnFloatingText(`+$${pk.amount.toLocaleString('en-US')}`, pk.x, pk.y - 20, '#3fbf5f');
            pickups.splice(i, 1);
            updateHUD();
            continue;
        }
        if (pk.ttl !== undefined) {
            // Temporary enemy weapon drop: burns down (blinking in the last 4 s, see drawPickup) and never respawns.
            pk.ttl -= dt;
            if (pk.ttl <= 0) {
                pickups.splice(i, 1);
                continue;
            }
        }
        if (pk.timer > 0) {
            pk.timer -= dt;
            continue;
        }
        if (player.deadTimer > 0 || offFloor || Math.hypot(player.x - pk.x, player.y - pk.y) >= 28) continue;
        const px = player.x;
        const py = player.y - 34;
        let text = null;
        let color = pk.color;
        let full = null; // set when the pickup would be wasted: it stays put and says why
        if (pk.kind === 'health') {
            if (player.hp >= player.maxHp) full = 'HEALTH FULL';
            else {
                text = `+${Math.round(player.maxHp - player.hp)} HEALTH`;
                player.hp = player.maxHp;
            }
        } else if (pk.kind === 'armor') {
            if (player.armor >= 100) full = 'ARMOR FULL';
            else {
                text = `+${Math.round(100 - player.armor)} ARMOR`;
                player.armor = 100;
            }
        } else if (pk.kind === 'weapon') {
            const w = WEAPONS[pk.slot];
            if (player.ammo[pk.slot] >= w.maxAmmo) full = 'AMMO FULL';
            else {
                addAmmo(player, pk.slot, pk.amount);
                if (player.weaponIdx === WIDX.fist) player.weaponIdx = pk.slot;
                text = `+${pk.amount} ${w.name}`;
            }
        } else if (pk.kind === 'bribe') {
            if (player.wanted <= 0) full = 'NO HEAT';
            else {
                player.wanted = Math.max(0, player.wanted - 2);
                text = 'COP BRIBE!';
            }
        }
        if (full) {
            if (pk.hintT <= 0) {
                pk.hintT = 1.5;
                spawnFloatingText(full, px, py, '#ece6d2', 0.85);
            }
            continue;
        }
        // Temporary enemy drops vanish once taken; permanent map stashes come back on their own timer.
        if (pk.ttl !== undefined) pickups.splice(i, 1);
        else pk.timer = pk.respawn ?? PICKUP_RESPAWN;
        audio.pickup();
        spawnFloatingText(text, px, py, color, 1.1);
        updateHUD();
    }

    // --- PARTICLES & FLOATING TEXTS ---
    updateTireSpray(dt); // four-wheel mist off every speeding car on a wet street (visual only)
    updatePuddleSplash(dt); // gutter puddle: water fan, hiss, a startled step back (zero damage, zero heat)
    particles.update(dt);
    floatingTexts.update(dt);

    updateRiver(dt);

    // Update Missions & District Display
    if (game.state === 'play') {
        updateMission(dt);
        updateDistrictName(dt);
    }

    trackHpLoss();

    updateCamera(dt);
    camera.shake = Math.max(0, camera.shake - dt * 32);

    // Update mouse world position
    mouse.worldX = camera.x + (mouse.x - view.w * 0.5) / camera.zoom;
    mouse.worldY = camera.y + (mouse.y - view.h * 0.5) / camera.zoom;
}
