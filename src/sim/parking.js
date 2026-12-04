// @ts-check

import { LANDMARKS, angleToRoadDir, walkBlockedAt } from '../city.js';
import { freePed, newPed } from '../ecs/peds.js';
import { hash01 } from '../loot.js';
import { HAIR_COLORS, SHIRT_COLORS, SKIN_TONES } from '../palette.js';
import { bays, cars, mapGrid, peds, player } from '../state.js';
import { driveAICarToward } from '../ai.js';
import { simClock } from './clock.js';
import { getLaneCoord } from '../world/lanes.js';
import { TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../config.js';
import { isGarageLot } from '../world/garages.js';

// --- PR 22 PARK <-> WALK A-LIFE ---
// Ambient civilians occasionally pull into an open lot stall and step out as a sidewalk pedestrian; a pedestrian
// walking past an unclaimed parked car can open the driver door and pull out into the avenue. Every roll is a pure
// hash01() of (entity id, 0.5 s bucket, salt): the gameplay RNG stream is never touched, so seeded runs stay exact.
// Both directions may happen ON SCREEN: watching the headlights go dark and the door open is the point of the feature.
const PARK_RATE = 0.02; // per passing car per 0.5 s bucket (~6-8% across a slow pass)
const CLAIM_RATE = 0.05; // per pedestrian check; checks are throttled to one every 8-16 s
const PED_CAP = 220; // never let lot handoffs inflate the active pedestrian list without bound
const PARK_COOLDOWN = 20; // seconds before another pedestrian may re-claim the same parked car
const DRIVER_DOOR = 0.6; // door offset as a fraction of hull width + 10 px

const bucket = () => Math.floor(simClock.now * 2);

// A car other systems own must never be taken by A-Life (or by the player).
function reserved(c) {
    if (!c || c.hp <= 0 || c.sunk || c.airborne) return true;
    if (c === player.inCar || c === player.lastVehicle || c === player.lastDrivenCar) return true;
    if (c.station || c.impounded || c.missionCar || c.roadblock || c.rescue) return true;
    if (c.pursuit || c.stranded || c.deployed) return true;
    if (c.spec.isPolice || c.spec.isEmergency || c.spec.isTank) return true;
    if (bays.some((b) => b.car === c)) return true;
    return false;
}

// A car up on a garage deck, or in a lot a garage now covers (world/garages.js), is not part of the ambient pull-in /
// pull-out life: its straight stall -> mouth lines run through the ramp walls.
const inGarage = (c) => c.level > 0 || isGarageLot(c.parkLotId);

export function canPedClaimCar(c) {
    return (
        !!c &&
        c.aiMode === 'parked' &&
        !c.driver &&
        (c.parkCooldown || 0) <= 0 &&
        c.burnT <= 0 &&
        !reserved(c) &&
        !inGarage(c)
    );
}

function closestSidewalkPoint(x, y) {
    // deterministic scan: nearest point that is walkable on foot (no RNG)
    let best = null;
    let bestD = Infinity;
    for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        for (const d of [30, 50, 80]) {
            const px = x + Math.cos(ang) * d;
            const py = y + Math.sin(ang) * d;
            if (walkBlockedAt(px, py, 9)) continue;
            if (d < bestD) {
                bestD = d;
                best = { x: px, y: py, ang };
            }
            break;
        }
    }
    return best;
}

function spawnDriverPed(car) {
    if (peds.length >= PED_CAP) return null;
    // Driver door on the left of the hull, or the right side when the left is against a wall/lot edge.
    for (const side of [-1, 1]) {
        const a = car.angle + side * Math.PI * 0.5;
        const ox = Math.cos(a) * (car.spec.w * DRIVER_DOOR + 10);
        const oy = Math.sin(a) * (car.spec.w * DRIVER_DOOR + 10);
        const x = car.x + ox;
        const y = car.y + oy;
        if (walkBlockedAt(x, y, 9)) continue;
        const p = newPed({
            x,
            y,
            angle: a,
            speed: 46,
            color: SHIRT_COLORS[car.id % SHIRT_COLORS.length],
            hair: HAIR_COLORS[(car.id * 3 + 1) % HAIR_COLORS.length],
            skin: SKIN_TONES[(car.id * 5 + 2) % SKIN_TONES.length],
            role: 'civilian',
            hp: 25,
            hurtCd: 0,
            knockdownT: 0,
            panicTimer: 0,
            shootTimer: 0.6
        });
        // walk straight out of the stall toward the nearest open pavement
        const walkTo = closestSidewalkPoint(x, y);
        if (walkTo) p.angle = Math.atan2(walkTo.y - y, walkTo.x - x);
        car.doorT = 0.5;
        peds.push(p);
        return p;
    }
    return null;
}

function freeStall(lot, ignore) {
    for (let i = 0; i < lot.stalls.length; i++) {
        const s = lot.stalls[i];
        let taken = false;
        for (const c of cars) {
            if (c === ignore || c.hp <= 0) continue;
            if (Math.hypot(c.x - s.x, c.y - s.y) < 58) {
                taken = true;
                break;
            }
        }
        if (!taken) return s;
    }
    return null;
}

function nearestLot(x, y, max = 180) {
    let best = null;
    let bestD = max;
    for (const lot of LANDMARKS.parkingLots) {
        if (isGarageLot(lot.id)) continue;
        const d = Math.hypot(lot.mouth.x - x, lot.mouth.y - y);
        if (d < bestD) {
            bestD = d;
            best = lot;
        }
    }
    return best;
}

function finalizePark(c, x, y, angle) {
    c.x = x;
    c.y = y;
    c.angle = c.targetAngle = c.turretAngle = angle;
    c.vx = c.vy = c.speed = 0;
    c.aiMode = 'parked';
    c.driver = false;
    c.sirenOn = false;
    c.lightsOnly = false;
    c.headlightsOff = false;
    c.brakeLights = false;
    c.handbrake = true;
    c.parkTarget = null;
    c.parkCooldown = PARK_COOLDOWN;
    c.roadDir = c.nextRoadDir = angleToRoadDir(angle);
    c.intersectKey = -1;
    c.plannedJunctionKey = -1;
    c.plannedTurnDir = -1;
    c.stuckT = 0;
    c.doorT = 0.5;
    return spawnDriverPed(c);
}

// Ped -> car: walk up to the door, get in, pull out. Returns false when the car is reserved by the player or another
// system; this is the one hard guard the whole A-Life feature rests on.
export function claimCarForPed(ped, car) {
    if (!ped || !canPedClaimCar(car)) return false;
    const lot =
        LANDMARKS.parkingLots.find((l) => l.id === car.parkLotId) ||
        LANDMARKS.parkingLots.find(
            (l) => car.x >= l.world.x0 && car.x <= l.world.x1 && car.y >= l.world.y0 && car.y <= l.world.y1
        );
    car.driver = true;
    car.aiMode = 'unparking';
    car.doorT = 0.5;
    car.brakeLights = true;
    car.parkTarget = null;
    car.parkCooldown = 0;
    car.stuckT = 0;
    car.stuckTimer = 0;
    car.yieldGapMul = 1;
    car.vx = car.vy = car.speed = 0;
    car.unpark = lot
        ? {
              lotId: lot.id,
              stall: Math.max(
                  0,
                  lot.stalls.findIndex((s) => Math.hypot(s.x - car.x, s.y - car.y) < 20)
              ),
              // Top-bank cars already face the driveway: go straight for it. Bottom-bank cars face the aisle, so
              // they get the short aisle leg first before turning toward the mouth.
              stage: car.y < (lot.world.y0 + lot.world.y1) / 2 ? 'mouth' : 'aisle',
              t: 0
          }
        : null;
    if (lot) {
        car.parkLotId = lot.id;
        car.parkStall = car.unpark.stall;
    } else finishUnpark(car);
    const i = peds.indexOf(ped);
    if (i >= 0) freePed(peds.splice(i, 1)[0]);
    return true;
}

// Park -> driver: used by the lot pull-in, and directly by tests.
export function parkAndSpawnDriver(car, stall = null) {
    if (reserved(car)) return null;
    if (car.aiMode === 'player' || car.aiMode === 'police' || car.aiMode === 'rescue') return null;
    return finalizePark(car, stall ? stall.x : car.x, stall ? stall.y : car.y, stall ? stall.angle : car.angle);
}

function finishUnpark(c) {
    c.unpark = null;
    c.aiMode = 'traffic';
    c.driver = true;
    c.roadDir = c.nextRoadDir = 0; // pull out eastbound on the south lane of the avenue
    c.intersectKey = -1;
    c.plannedJunctionKey = -1;
    c.plannedTurnDir = -1;
    c.stuckT = 0;
    c.stuckTimer = 0;
    c.brakeLights = false;
}

// Staged lot exit: stall -> aisle -> driveway mouth -> eastbound lane, then hand back to the traffic AI. This replaces
// the generic off-road recovery, which used to pick a random nearest road tile and wedge claimed cars inside the lot.
export function updateUnparkAI(c, dt) {
    const u = c.unpark;
    if (!u) return finishUnpark(c);
    const lot = LANDMARKS.parkingLots.find((l) => l.id === u.lotId);
    if (!lot) return finishUnpark(c);
    u.t += dt;
    const stall = lot.stalls[Math.min(u.stall, lot.stalls.length - 1)];
    const w = lot.world;
    const centerY = (w.y0 + w.y1) / 2;
    if (u.stage === 'aisle') {
        driveAICarToward(c, stall.x, centerY, 52, dt, 11);
        if (Math.hypot(c.x - stall.x, c.y - centerY) < 30 || u.t > 3) {
            u.stage = 'mouth';
            u.t = 0;
        }
        return;
    }
    if (u.stage === 'mouth') {
        driveAICarToward(c, lot.mouth.x, lot.mouth.y - 10, 68, dt, 10);
        if (Math.hypot(c.x - lot.mouth.x, c.y - (lot.mouth.y - 10)) < 34 || u.t > 4) {
            u.stage = 'lane';
            u.t = 0;
        }
        return;
    }
    // Merge into the eastbound (south half) lane of the avenue directly below the lot.
    const aveTile = Math.floor(lot.mouth.y / TILE);
    const laneY = getLaneCoord(aveTile, 0);
    const tx = lot.mouth.x + 120;
    driveAICarToward(c, tx, laneY, 86, dt, 9);
    const t = mapGrid[Math.floor(c.y / TILE)]?.[Math.floor(c.x / TILE)];
    const onRoad = t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
    if ((onRoad && c.speed > 30) || Math.hypot(c.x - tx, c.y - laneY) < 38 || u.t > 4) finishUnpark(c);
}

export function updateParkingAI(c, dt) {
    const t = c.parkTarget;
    if (!t) {
        c.aiMode = 'parked';
        c.driver = false;
        return;
    }
    const d = Math.hypot(t.x - c.x, t.y - c.y);
    if (d < 7 && c.speed < 14) {
        finalizePark(c, t.x, t.y, t.angle);
        return;
    }
    driveAICarToward(c, t.x, t.y, 62, dt, 9);
    c.brakeLights = d < 120;
    c.parkT = (c.parkT || 0) + dt;
    if (c.parkT > 10) {
        // Could not line up (a wreck or another car moved in): give up and rejoin traffic.
        c.parkTarget = null;
        c.parkT = 0;
        c.aiMode = 'traffic';
        c.driver = true;
        c.parkCooldown = PARK_COOLDOWN;
    }
}

export function updateParkingLife(dt) {
    if (!LANDMARKS.parkingLots.length) return;
    const b = bucket();
    // 1) Moving civilians occasionally pull into a free lot stall.
    for (const c of cars) {
        if (c.aiMode !== 'traffic' || c.hp <= 0 || reserved(c)) continue;
        if (!c.driver || c.speed < 40 || (c.parkCooldown || 0) > 0) continue;
        const lot = nearestLot(c.x, c.y);
        if (!lot) continue;
        if (hash01(c.id, b, 31) >= PARK_RATE) continue;
        const stall = freeStall(lot, c);
        if (!stall) continue;
        c.aiMode = 'parking';
        c.parkTarget = { x: stall.x, y: stall.y, angle: stall.angle, lot: lot.id };
        c.parkLotId = lot.id;
        c.parkStall = lot.stalls.indexOf(stall);
        c.parkT = 0;
        c.brakeLights = true;
    }
    // 2) Pedestrians walking past an unclaimed parked car open the door and drive it away.
    for (let i = peds.length - 1; i >= 0; i--) {
        const p = peds[i];
        if (p.hp <= 0 || p.role !== 'civilian' || p.panicTimer > 0 || p.store || p.speed < 10) continue;
        if (p.claimCd > 0) {
            p.claimCd -= dt;
            continue;
        }
        const near = cars.filter((c) => canPedClaimCar(c) && Math.hypot(c.x - p.x, c.y - p.y) < 40);
        if (!near.length) continue;
        // one decision per walker every 8-16 s: a busy sidewalk never strips a lot in a single minute
        p.claimCd = 8 + hash01(p.eid, b, 47) * 8;
        if (hash01(p.eid, b, 41) >= CLAIM_RATE) continue;
        claimCarForPed(p, near[0]);
    }
}

export function parkingStats() {
    let parked = 0;
    let pulling = 0;
    for (const c of cars) {
        if (c.aiMode === 'parked') parked++;
        else if (c.aiMode === 'parking') pulling++;
    }
    return { lots: LANDMARKS.parkingLots.length, parked, pulling, peds: peds.length };
}
