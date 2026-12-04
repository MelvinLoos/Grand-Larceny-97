import { BF } from './world/buildings.js';
import { AK, anchorOfOwner, nearestRespawnAnchor } from './world/anchors.js';
import { LANDMARKS } from './city.js';
import { audio } from './sim/audio.js';
import { camera, cars, mission, player, view } from './state.js';
import { footZoomTarget } from './camera-zoom.js';
import { showPager, updateHUD } from './feedback.js';
import { PrevPosition } from './ecs/world.js';
import { freeCar } from './ecs/cars.js';
import { worldClock } from './sim/worldclock.js';

// --- WASTED / BUSTED RESPAWN (PR 13a) ---
// WASTED! / SLEEPING WITH THE FISHES go to the nearest HOSPITAL, BUSTED! to the nearest PRECINCT, chosen from the
// AnchorTable by Euclidean distance from where the player fell. Both compounds emit AK.RESPAWN anchors, so the
// BuildingFlags respawn bit stored in `anchors.arg` is what keeps the two apart. The fallback is today's
// LANDMARKS.playerSpawn, which keeps the game playable if the compounds are ever missing.
// Wasted/Busted fee: 10% of spendable cash, capped at $1,000 (see applyRespawn). Kept exported for callers/tests.
export const HOSPITAL_FEE = 500;
export const BAIL_FEE = 1000;

// Civilian / custom cars only: no cruisers, SWAT vans, FBI cars, ambulances, fire engines or tanks, and nothing that
// is already a wreck, going under, or wired to a mission.
export function impoundableVehicle(car) {
    if (!car || !car.spec) return false;
    if (car.hp <= 0 || car.sink > 0 || car.sunk) return false;
    const s = car.spec;
    if (s.isPolice || s.isEmergency || s.isTank) return false;
    if (car.missionCar || car.serviceLock) return false;
    return true;
}

export function respawnAnchor(busted, x = player.x, y = player.y) {
    const hit = nearestRespawnAnchor(busted ? BF.RESPAWN_BUSTED : BF.RESPAWN_WASTED, x, y);
    if (!hit) {
        return {
            x: LANDMARKS.playerSpawn.x,
            y: LANDMARKS.playerSpawn.y,
            name: 'NEON BAY GENERAL',
            kind: busted ? 'precinct' : 'hospital',
            owner: 0,
            fallback: true
        };
    }
    const list = busted ? LANDMARKS.precincts : LANDMARKS.hospitals;
    const place = list.find((p) => Math.abs(p.x - hit.x) < 0.5 && Math.abs(p.y - hit.y) < 0.5);
    return {
        x: hit.x,
        y: hit.y,
        name: place?.name ?? 'NEON BAY GENERAL',
        kind: busted ? 'precinct' : 'hospital',
        owner: hit.owner,
        fallback: false
    };
}

// A precinct has exactly one reserved impound bay. Clear anything already sitting in it (an older impounded car, or
// a stray parked car that happens to be within 60 px) so two hulls never stack on the slab and explode.
function clearImpoundSlot(slot, keep) {
    for (let i = cars.length - 1; i >= 0; i--) {
        const c = cars[i];
        if (c === keep) continue;
        const atSlot = Math.hypot(c.x - slot.x, c.y - slot.y) < 60;
        if (!c.impounded && !atSlot) continue;
        const held = c === player.inCar || c === mission.targetEntity || c.missionCar;
        if (held || c.rescue || c.roadblock || c.pursuit || c.hasBomb) {
            c.impounded = false; // something else still points at it: drop the claim, leave it standing
            continue;
        }
        c.impounded = false;
        cars.splice(i, 1);
        freeCar(c);
    }
}

// Parks the car the player was busted in on the precinct's IMPOUND_SLOT. Skips (and un-pins) the car if tiers already
// shelved it, it is not impoundable, or the precinct has no slot; record-level impound arrives with the saves.
function impoundAt(spot) {
    const car = player.lastVehicle;
    player.lastVehicle = null;
    if (!car) return false;
    if (!cars.includes(car) || !impoundableVehicle(car)) {
        car.impounded = false;
        return false;
    }
    const slot = spot.owner ? anchorOfOwner(AK.IMPOUND_SLOT, spot.owner) : null;
    if (!slot) {
        car.impounded = false;
        return false;
    }
    clearImpoundSlot(slot, car);
    car.impounded = true;
    car.x = slot.x;
    car.y = slot.y;
    car.vx = car.vy = car.vz = 0;
    car.speed = 0;
    car.throttle = 0;
    car.spin = 0;
    car.z = 0;
    car.level = 0;
    car.airborne = false;
    car.angle = Math.PI * 0.5;
    car.aiMode = 'parked';
    car.driver = false;
    car.px0 = car.py0 = car.pa0 = undefined; // no interpolation streak into the bay
    PrevPosition.x[car.eid] = slot.x;
    PrevPosition.y[car.eid] = slot.y;
    return true;
}

// Teleports the player, resets the death streak, charges the fee and announces where they woke up. Deliberately no
// big banner: the WASTED! / BUSTED! one is still fresh from triggerWastedOrBusted, so this is a pager line only.
export function applyRespawn(busted) {
    const spot = respawnAnchor(busted);
    // A hospital stay or a night in the cells costs real time: +4 h WASTED, +6 h BUSTED
    const skipH = busted ? 6 : 4;
    worldClock.advanceHours(skipH);
    player.hp = 100;
    player.armor = 25;
    player.x = spot.x;
    player.y = spot.y;
    player.level = 0; // every respawn anchor is on the ground plane
    player.z = 0;
    // PrevPosition = Position, and no previous pose for the interpolator to lerp from (sim/interp.js does not smooth
    // jumps over 200 px, so a short hop would otherwise smear the player across the screen)
    PrevPosition.x[player.eid] = spot.x;
    PrevPosition.y[player.eid] = spot.y;
    player.px0 = player.py0 = player.pa0 = undefined;
    camera.x = spot.x;
    camera.zoom = camera.targetZoom = footZoomTarget(view.short, 0, false);
    camera.zoomHold = 0;
    camera.footSpeed = 0;
    camera.footX = spot.x;
    camera.footY = spot.y;
    camera.prevInCar = false;
    camera.y = spot.y - view.shiftY / camera.zoom; // the steady state updateCamera() converges to
    camera.px0 = camera.py0 = undefined;

    let bailUsed = false;
    let confiscated = false;
    if (busted) {
        if (player.jailCards > 0) {
            player.jailCards--;
            bailUsed = true; // a Bail Bond Card waives the fee AND keeps the guns
        } else {
            player.ammo = [Infinity, 0, 0, 0, 0, 0, 0, 0];
            player.weaponIdx = 0;
            confiscated = true;
        }
    }

    // Wasted/Busted fee: 10% of spendable cash, capped at $1,000 and floored at $0 (a broke player can always respawn).
    const fee = bailUsed ? 0 : Math.min(1000, Math.floor(Math.max(0, player.cash) * 0.1));
    player.cash = Math.max(0, player.cash - fee);

    let impounded = false;
    if (busted) impounded = impoundAt(spot);
    else player.lastVehicle = null;

    const money = fee > 0 ? ` (-$${fee.toLocaleString('en-US')})` : '';
    const later = ` - ${skipH} HOURS LATER`;
    let msg;
    if (!busted)
        msg = (fee > 0 ? `PATCHED UP AT ${spot.name}${money}` : `PATCHED UP AT ${spot.name} - ON THE HOUSE`) + later;
    else if (bailUsed) msg = `RELEASED FROM ${spot.name}${money} - BAIL CARD USED${later}`;
    else msg = `RELEASED FROM ${spot.name}${money} - WEAPONS CONFISCATED${later}`;

    if (busted) audio.buzzer(spot.x, spot.y);
    else audio.defib(spot.x, spot.y);
    showPager(msg);
    updateHUD();
    return { ...spot, fee, bailUsed, confiscated, impounded };
}
