import { addCar, createCar } from '../../entities.js';
import { cars, mission, peds, player } from '../../state.js';
import { freeCar } from '../../ecs/cars.js';
import { freePed, newPed } from '../../ecs/peds.js';
import { crossedHour } from './conditions.js';
import { missionPedFields } from './peds.js';
import { resolveLocation } from './spots.js';
import { worldClock } from '../worldclock.js';

// --- MISSION ENTITIES: spawn, schedule, clear ---
// One place that owns everything a mission puts in the world (cars and peds), so a fail / abort / retry / completion
// can always take it all back, including spawns that were still waiting for their `atHour`.

/** Spawns `spec` ({ entity: 'vehicle' | 'ped', model, at, ... }) under `handle`. Null when the location cannot be placed. */
export function spawnEntity(handle, spec) {
    const spot = resolveLocation(spec.at);
    if (!spot) return null;
    if (spec.entity === 'ped') {
        const ped = newPed(missionPedFields(handle, spec, spot));
        ped.missionOwned = true;
        peds.push(ped);
        mission.entities[handle] = ped;
        return ped;
    }
    const car = createCar(spec.model, spot.x, spot.y, spec.angle ?? 0, spec.aiMode ?? 'parked');
    if (spec.color) car.color = spec.color;
    car.missionCar = true;
    car.missionTag = handle;
    // A tow job must be able to hook a mission car: tow.js rejects `missionCar` unless this explicit flag is set.
    if (spec.towable) car.towableTarget = true;
    addCar(car);
    mission.entities[handle] = car;
    mission.pins.push(car);
    return car;
}

/** Spawns now, or - with `atHour` - queues the spawn for the moment the clock crosses that hour. */
export function spawnOrSchedule(handle, spec) {
    if (spec.atHour == null) return spawnEntity(handle, spec);
    mission.scheduled.push({ handle, spec, hour: spec.atHour, prev: worldClock.tod() });
    return null;
}

/** Fires every scheduled spawn whose hour the clock just crossed (wrap-aware: 23.9 -> 0.1 crosses 0). */
export function updateScheduledSpawns() {
    if (!mission.scheduled.length) return;
    const now = worldClock.tod();
    const keep = [];
    for (const item of mission.scheduled) {
        if (mission.active && crossedHour(item.prev, now, item.hour)) spawnEntity(item.handle, item.spec);
        else {
            item.prev = now;
            keep.push(item);
        }
    }
    mission.scheduled = keep;
}

/** Frees every car and ped the mission owns and drops its pending spawns. A retry must never stack a second spawn on the first. */
export function clearMissionEntities() {
    for (let i = cars.length - 1; i >= 0; i--) {
        const c = cars[i];
        if ((c.missionCar || mission.pins.includes(c)) && c !== player.inCar) {
            freeCar(cars.splice(i, 1)[0]);
        }
    }
    for (let i = peds.length - 1; i >= 0; i--) {
        if (peds[i].missionOwned) freePed(peds.splice(i, 1)[0]);
    }
    mission.pins.length = 0;
    mission.scheduled = [];
    mission.entities = {};
    mission.targetEntity = null;
}
