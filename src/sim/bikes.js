import { damagePlayer } from '../combat.js';
import { isSolidAt } from '../city.js';
import { hideRadio, showBigBanner } from '../feedback.js';
import { surfaceAt } from '../river.js';
import { camera, player } from '../state.js';
import { audio } from './audio.js';

// --- STREETBIKE SPILL ---
// A two-wheeler throws its rider on a hard hit: car-to-car above SPILL.car, a wall above SPILL.wall, a landing above
// the archetype's landTol. The rider slides on the floor the bike stands on (never in mid-air) and takes
// (force - 200) * 0.08 damage, capped at 35. No simRand draws: replays stay bit-identical.
export const SPILL = { car: 260, wall: 230 };
const MAX_DMG = 35;

// A throw spot is valid when it is clear of walls, not water, and on (nearly) the bike's own height (no fall off a deck)
function groundedSpot(c, x, y) {
    if (isSolidAt(x, y, 10, c.level, c.z)) return false;
    const s = surfaceAt(x, y, c.level);
    return !s.water && Math.abs(s.z - c.z) <= 8;
}

/** @returns {boolean} true when the rider was thrown */
export function spillRider(c, force, threshold) {
    if (c !== player.inCar || !c.spec.bike || c.airborne || c.sink > 0 || force <= threshold) return false;
    const sp = Math.hypot(c.vx, c.vy);
    const dx = sp > 1 ? c.vx / sp : Math.cos(c.angle);
    const dy = sp > 1 ? c.vy / sp : Math.sin(c.angle);
    const reach = 26 + Math.min(30, force * 0.06);
    let x = c.x;
    let y = c.y;
    for (const k of [1, 0.6, 0.3]) {
        if (groundedSpot(c, c.x + dx * reach * k, c.y + dy * reach * k)) {
            x = c.x + dx * reach * k;
            y = c.y + dy * reach * k;
            break;
        }
    }
    player.level = c.level;
    player.z = c.level > 0 ? c.z : 0;
    player.x = x;
    player.y = y;
    player.vx = c.vx * 0.6;
    player.vy = c.vy * 0.6;
    player.px0 = player.py0 = player.pa0 = undefined;
    c.aiMode = 'parked'; // the bike slides on, riderless
    c.driver = false;
    c.doorT = 0;
    player.inCar = null;
    player.lastDrivenCar = c;
    player.exitGrace = 0.8;
    camera.shake = Math.max(camera.shake, 9);
    audio.crash(c.x, c.y, force);
    hideRadio();
    showBigBanner('SPILLED!', 'THE BIKE WON THAT ONE', '#d23a2a');
    damagePlayer(Math.min(MAX_DMG, (force - 200) * 0.08));
    return true;
}
