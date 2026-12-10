import { tileAtWorld } from '../../city.js';
import { lawSeesPoint, trickleHeat } from '../../heat.js';
import { player } from '../../state.js';
import { isRoadTileType } from '../../world/lanes.js';
import { activeApb, modsAt } from './world.js';

// --- PASSIVE ENFORCEMENT ---
// Heat that is not a crime event: a patrol that recognises a model on the APB list, a borough curfew. Sampled at 4 Hz and only
// while a cop can actually see the player (lawSeesPoint), so a rule that is not active costs two lookups and no draws.

const STEP = 0.25;
const APB_HEAT_PER_SEC = 0.35; // about three seconds in a patrol's sight per star
const APB_CEIL = 2.99; // an APB alone never brings in SWAT
const CURFEW_CEIL = 2.99;
let acc = 0;

export function updateEnforcement(/** @type {number} */ dt) {
    acc += dt;
    if (acc < STEP) return;
    const step = acc;
    acc = 0;
    if (player.deadTimer > 0) return;

    const car = player.inCar;
    if (car && !car.clean && car.hp > 0 && activeApb(car.typeKey) && lawSeesPoint(player.x, player.y)) {
        trickleHeat(APB_HEAT_PER_SEC * step, APB_CEIL);
    }

    const curfew = modsAt(player.x, player.y).curfew;
    if (!curfew) return;
    let breach;
    if (car) {
        breach =
            (curfew.speedingPx != null && Math.abs(car.speed) > curfew.speedingPx) ||
            (curfew.offroad && !isRoadTileType(tileAtWorld(car.x, car.y)));
    } else breach = !!curfew.armedOnFoot && player.weaponIdx > 0;
    if (breach && lawSeesPoint(player.x, player.y)) trickleHeat(curfew.heatPerSec * step, CURFEW_CEIL);
}

export const resetEnforcement = () => {
    acc = 0;
};
