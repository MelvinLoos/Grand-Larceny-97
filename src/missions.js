// --- MISSION ADAPTER ---
// The declarative runner lives in src/sim/missions/ (headless, deterministic, unit-tested). This file keeps the two
// historical entry points so `update.js` and the existing `cars.test.js` retry assertion stay untouched.
import { nextPayphoneMission, startMission } from './sim/missions/runner.js';

export { updateMissions as updateMission } from './sim/missions/runner.js';
export { completeMission } from './sim/missions/runner.js';

// Answering a booth starts the job it hands out (its own, or the next available payphone job). A booth with no job
// simply rings on.
export function startPayphoneMission(phone) {
    const def = nextPayphoneMission(phone);
    return def ? startMission(def.id) : false;
}
