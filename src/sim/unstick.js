import { blockerAt, walkBlockedAt } from '../city.js';
import { inSafehouseAt } from '../safehouses.js';

// --- DEPENETRATION SAFETY NET ---
// Sub-stepping stops a fast body tunnelling; this is the net under it for everything that still ends up overlapping
// solid geometry (a hull swung into a corner by a car-car shove, a spill / exit placed against a wall, a hitch-spike
// step). A body found inside is moved to the NEAREST clear spot: rings of 2..28 px, tried along the four cardinal and
// four diagonal directions, on its own stacked level. No random draws and nothing here runs for a body that is clear.
const STEP = 2;
const MAX = 28;
const R2 = Math.SQRT1_2;
const DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [R2, R2],
    [-R2, R2],
    [R2, -R2],
    [-R2, -R2]
];

/** Moves `ent` to the nearest spot `blocked` accepts. @returns {boolean} true when it had to move */
export function depenetrate(ent, blocked) {
    if (!Number.isFinite(ent.x) || !Number.isFinite(ent.y) || !blocked(ent.x, ent.y)) return false;
    for (let d = STEP; d <= MAX; d += STEP)
        for (const [dx, dy] of DIRS)
            if (!blocked(ent.x + dx * d, ent.y + dy * d)) {
                ent.x += dx * d;
                ent.y += dy * d;
                return true;
            }
    return false;
}

// What stops a car: a hard wall / world edge, or a low barrier it cannot smash (breakables yield to a fast car)
const carBlocked = (c, rad) => (x, y) => {
    const h = blockerAt(x, y, rad, c.z, c.level);
    return h === true || (!!h && !h.breakable);
};

/**
 * A moving (or player-driven) car that overlaps solid geometry is pushed clear and loses its into-the-wall speed.
 * Parked, service-locked, towed, barge-borne and safehouse-stored cars are left exactly where their own systems put them.
 */
export function depenetrateCar(c, isPlayerCar = false) {
    if (c.airborne || c.sink > 0 || c.hp <= 0 || c.serviceLock || c.towedBy || c.onBarge) return false;
    if (!isPlayerCar && Math.abs(c.vx) + Math.abs(c.vy) < 5) return false;
    if (inSafehouseAt(c.x, c.y)) return false;
    const x0 = c.x;
    const y0 = c.y;
    if (!depenetrate(c, carBlocked(c, c.spec.w * 0.52))) return false;
    // shed the velocity that pointed back into the wall: the push direction is the way out
    const nx = c.x - x0;
    const ny = c.y - y0;
    const n = Math.hypot(nx, ny) || 1;
    const into = c.vx * (nx / n) + c.vy * (ny / n);
    if (into < 0) {
        c.vx -= (into * nx) / n;
        c.vy -= (into * ny) / n;
    }
    return true;
}

/** A walker found inside a wall edge steps out onto walkable ground on its own floor. */
export function depenetrateWalker(p, r = 11) {
    return depenetrate(p, (x, y) => walkBlockedAt(x, y, r, p.level ?? 0, p.z ?? 0));
}
