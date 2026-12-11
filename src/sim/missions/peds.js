import { WIDX } from '../../config.js';
import { fireWeapon } from '../../combat.js';
import { hasLineOfSight, isSolidAt } from '../../city.js';
import { hash01 } from '../../loot.js';
import { HAIR_COLORS, SKIN_TONES } from '../../palette.js';
import { cutscene, player } from '../../state.js';
import { simClock } from '../clock.js';
import { resolveLocation } from './spots.js';

// --- MISSION PEDS ---
// Peds a mission (or the NPC schedule) places on purpose. They are ordinary entries of `peds` flagged `missionPed`, and
// update.js hands them to `updateMissionPed` instead of the street AI, which also keeps the street's random culling off them.
// Everything here is deterministic: the look and every wander heading come from hash01, never from simRand.

const SPEED = { stationary: 0, wander: 38, route: 58, follow: 92, hostile: 85 };
const ARRIVE = 14; // px: a waypoint counts as reached
const WANDER_LEASH = 150; // px a wanderer may stray from its spawn
const HOSTILE_SIGHT = 520;

const idSeed = (s) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
};

/** The plain record `newPed` takes for a mission ped. `spec` = { model (role), color?, angle?, aiMode?, route? }, `spot` = {x,y,level}. */
export function missionPedFields(handle, spec, spot) {
    const role = spec.model === 'gangster' || spec.model === 'boss' || spec.model === 'guard' ? spec.model : 'civilian';
    const seed = idSeed(`${handle}:${spec.model}`);
    const aiMode = spec.aiMode ?? (role === 'gangster' ? 'hostile' : 'stationary');
    return {
        x: spot.x,
        y: spot.y,
        level: spot.level ?? 0,
        angle: spec.angle ?? 0,
        speed: SPEED[aiMode] ?? 0,
        color: spec.color ?? (role === 'gangster' ? '#7a3a8a' : '#6b7280'),
        role,
        hair: HAIR_COLORS[Math.floor(hash01(seed, 3, 1) * HAIR_COLORS.length)],
        skin: SKIN_TONES[Math.floor(hash01(seed, 1, 1) * SKIN_TONES.length)],
        hp: role === 'boss' ? 120 : role === 'gangster' ? 55 : 40,
        panicTimer: 0,
        shootTimer: 0.6,
        traitSeed: seed,
        missionPed: true,
        missionHandle: handle,
        aiMode,
        homeX: spot.x,
        homeY: spot.y,
        route: (spec.route ?? [])
            .map(resolveLocation)
            .filter(Boolean)
            .map((p) => ({ x: p.x, y: p.y })),
        routeIdx: 0,
        routeDone: false
    };
}

// Moves toward (tx, ty) at `speed`, sliding along walls axis by axis. Returns the remaining distance.
function walk(p, tx, ty, speed, dt) {
    const dx = tx - p.x;
    const dy = ty - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) return d;
    p.angle = Math.atan2(dy, dx);
    const k = Math.min(1, (speed * dt) / d);
    const nx = p.x + dx * k;
    const ny = p.y + dy * k;
    if (!isSolidAt(nx, p.y, 8, p.level ?? 0)) p.x = nx;
    if (!isSolidAt(p.x, ny, 8, p.level ?? 0)) p.y = ny;
    return d;
}

/** One tick of a mission ped's behaviour (`aiMode`: stationary | wander | route | follow | hostile). */
export function updateMissionPed(p, dt) {
    // a cutscene puppets its actors: a railed ped is placed by the script, a hostile one holds fire (scripted `gunfire` beats stand in)
    if (cutscene.active && (p.rail || p.aiMode === 'hostile')) return;
    const sp = SPEED[p.aiMode] ?? 0;
    switch (p.aiMode) {
        case 'route': {
            const w = p.route?.[p.routeIdx];
            if (!w) {
                p.routeDone = true;
                break;
            }
            if (walk(p, w.x, w.y, sp, dt) < ARRIVE) {
                if (p.routeIdx < p.route.length - 1) p.routeIdx++;
                else p.routeDone = true;
            }
            break;
        }
        case 'wander': {
            const away = Math.hypot(p.x - p.homeX, p.y - p.homeY);
            if (away > WANDER_LEASH) walk(p, p.homeX, p.homeY, sp, dt);
            else {
                const slot = Math.floor(simClock.now / 2.5);
                if (hash01(p.traitSeed | 0, slot, 5) < 0.35) break; // stand still some of the time
                const a = hash01(p.traitSeed | 0, slot, 9) * Math.PI * 2;
                walk(p, p.x + Math.cos(a) * 60, p.y + Math.sin(a) * 60, sp, dt);
            }
            break;
        }
        case 'follow': {
            if (Math.hypot(player.x - p.x, player.y - p.y) > 80) walk(p, player.x, player.y, sp, dt);
            break;
        }
        case 'hostile': {
            if (player.deadTimer > 0 || player.hp <= 0) break;
            const d = Math.hypot(player.x - p.x, player.y - p.y);
            if (d > HOSTILE_SIGHT) break;
            const see = hasLineOfSight(p.x, p.y, player.x, player.y);
            const aim = Math.atan2(player.y - p.y, player.x - p.x);
            if (!see || d > 170) walk(p, player.x, player.y, sp, dt);
            p.shootTimer -= dt;
            if (see && p.shootTimer <= 0) {
                p.shootTimer = 0.75;
                p.angle = aim;
                fireWeapon(p.x, p.y, aim, WIDX.pistol, false, p.level);
            }
            break;
        }
        default:
            break;
    }
}
