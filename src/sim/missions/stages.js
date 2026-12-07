import { lastStunt } from '../../stunts.js';
import { HANDLERS } from './handlers/index.js';

// --- STEP PRIMITIVES ---
// One pure evaluator per step archetype (schema.js STEP_ARCHETYPES). Each returns true when the step is satisfied. The
// runner owns the spawns, the timers, the generic modifiers and the transitions; this file only answers "is it done yet?"
// from the current world state.
// `api` is built by the runner: { player, mission, now, dt, loc(ref), entity(handle), fail(reason) }.
// Distances are world pixels, which is why the thresholds are named `radiusPx` / `minDistPx`.

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const sameFloor = (a, level) => (level == null ? true : (a.level ?? 0) === level);

/** The `requiredVehicle` modifier: 'any' = in a vehicle, 'none' = on foot, otherwise the vehicle model the player drives. */
function vehicleOk(req, player) {
    if (!req) return true;
    if (req === 'none') return !player.inCar;
    if (req === 'any') return !!player.inCar;
    return player.inCar?.typeKey === req;
}

export function evalStep(step, api) {
    const { player, mission, now, dt } = api;
    if (!vehicleOk(step.requiredVehicle, player)) return false;
    const p = step.at ? api.loc(step.at) : null;

    switch (step.type) {
        case 'go_to': {
            if (!p) return false;
            if (dist(player, p) > (step.radiusPx ?? 120)) return false;
            return sameFloor(player, step.level);
        }
        case 'steal_vehicle': {
            const car = api.entity(step.target ?? 'car');
            return !!car && player.inCar === car && car.hp > 0;
        }
        case 'deliver_vehicle': {
            const car = api.entity(step.target ?? 'car');
            if (!car || !p) return false;
            return player.inCar === car && car.hp > 0 && dist(car, p) <= (step.radiusPx ?? 95);
        }
        case 'tow_vehicle': {
            const truck = api.entity(step.truck ?? 'truck');
            const target = api.entity(step.target ?? 'van');
            if (!truck || !target || !p) return false;
            if (target.towedBy !== truck) return false;
            return dist(truck, p) <= (step.radiusPx ?? 110);
        }
        case 'ram_vehicle': {
            const target = api.entity(step.target ?? 'target');
            if (!target) return false;
            return target.maxHp - target.hp >= (step.minDamage ?? 20);
        }
        case 'destroy_vehicle':
        case 'kill_npc': {
            const target = api.entity(step.target ?? 'target');
            return !!target && target.hp <= 0;
        }
        case 'stunt_jump': {
            if (!p || !Number.isFinite(lastStunt.at)) return false;
            if (now - lastStunt.at > 3) return false;
            if (dist(lastStunt, p) > (step.radiusPx ?? 420)) return false;
            if (step.fromDeck && !lastStunt.fromDeck) return false;
            if (step.barge && !lastStunt.barge) return false;
            return lastStunt.dist >= (step.minDistPx ?? 0);
        }
        case 'reach_wanted': {
            const level = step.stars ?? 1;
            if (player.wanted < level) {
                mission.stageHold = 0;
                return false;
            }
            mission.stageHold = (mission.stageHold ?? 0) + dt;
            return mission.stageHold >= (step.holdSec ?? 5);
        }
        case 'lose_wanted':
            return player.wanted <= 0;
        case 'talk_to_npc':
            return false; // the runner watches the dialogue session
        case 'custom': {
            const result = HANDLERS[step.handlerId]?.update(api, dt);
            if (result === 'fail') {
                api.fail('MISSION FAILED');
                return false;
            }
            return result === 'done';
        }
        default:
            return false;
    }
}

export { dist };
