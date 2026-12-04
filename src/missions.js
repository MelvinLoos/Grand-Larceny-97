// --- MISSION ADAPTER ---
// The declarative runner lives in src/sim/missions/ (headless, deterministic, unit-tested). This file keeps the two
// historical entry points so `update.js` and the existing `cars.test.js` retry assertion stay untouched.
import { missionForTrigger } from './sim/missions/registry.js';
import { startMission } from './sim/missions/runner.js';
import { payphoneSpotId } from './sim/missions/spots.js';

export { updateMissions as updateMission } from './sim/missions/runner.js';
export { completeMission } from './sim/missions/runner.js';

// Answering a booth starts whichever available mission is bound to that booth. A booth with no job simply rings on.
export function startPayphoneMission(phone) {
    const spot = payphoneSpotId(phone);
    const def = spot ? missionForTrigger('payphone', spot) : null;
    return def ? startMission(def.id) : false;
}
