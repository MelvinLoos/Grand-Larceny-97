import { lastStunt } from '../../stunts.js';

// --- STAGE PRIMITIVES ---
// One pure evaluator per stage kind. Each returns true when the stage is satisfied. The runner owns the spawns, the
// timers and the transitions; this file only answers "is it done yet?" from the current world state.
// `api` is built by the runner: { player, mission, now, dt, spot(id), entity(tag) }.

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const sameFloor = (a, level) => (level == null ? true : (a.level ?? 0) === level);

export function evalStage(stage, api) {
    const { player, mission, now, dt } = api;
    const p = stage.spot ? api.spot(stage.spot) : null;

    switch (stage.kind) {
        case 'go_to': {
            if (!p) return false;
            if (dist(player, p) > (stage.radius ?? 120)) return false;
            if (!sameFloor(player, stage.level)) return false;
            if (stage.inCar && !player.inCar) return false;
            if (stage.onFoot && player.inCar) return false;
            return true;
        }
        case 'acquire_car':
        case 'steal': {
            const car = api.entity(stage.entity ?? 'car');
            return !!car && player.inCar === car && car.hp > 0;
        }
        case 'deliver_car': {
            const car = api.entity(stage.entity ?? 'car');
            if (!car || !p) return false;
            return player.inCar === car && car.hp > 0 && dist(car, p) <= (stage.radius ?? 95);
        }
        case 'tow_deliver': {
            const truck = api.entity(stage.truck ?? 'truck');
            const target = api.entity(stage.entity ?? 'van');
            if (!truck || !target || !p) return false;
            if (target.towedBy !== truck) return false;
            return dist(truck, p) <= (stage.radius ?? 110);
        }
        case 'ram': {
            const target = api.entity(stage.entity ?? 'target');
            if (!target) return false;
            return target.maxHp - target.hp >= (stage.minDamage ?? 20);
        }
        case 'destroy':
        case 'eliminate': {
            const target = api.entity(stage.entity ?? 'target');
            return !!target && target.hp <= 0;
        }
        case 'stunt_jump': {
            if (!p || !Number.isFinite(lastStunt.at)) return false;
            if (now - lastStunt.at > 3) return false;
            if (dist(lastStunt, p) > (stage.radius ?? 420)) return false;
            if (stage.fromDeck && !lastStunt.fromDeck) return false;
            if (stage.barge && !lastStunt.barge) return false;
            return lastStunt.dist >= (stage.minDist ?? 0);
        }
        case 'survive_wanted': {
            const level = stage.wanted ?? 1;
            if (player.wanted < level) {
                mission.stageHold = 0;
                return false;
            }
            mission.stageHold = (mission.stageHold ?? 0) + dt;
            return mission.stageHold >= (stage.seconds ?? 5);
        }
        case 'lose_heat':
            return player.wanted <= 0;
        case 'talk':
            return false; // the runner watches the dialogue session
        default:
            return false;
    }
}

export { dist };
