import { inTimeWindow } from './missions/conditions.js';
import { CONTACTS } from './missions/contacts.js';
import { npcHook, resolveLocation } from './missions/spots.js';
import { worldClock } from './worldclock.js';
import { peds } from '../state.js';
import { newPed, freePed } from '../ecs/peds.js';
import { hash01 } from '../loot.js';
import { HAIR_COLORS, SKIN_TONES } from '../palette.js';

// --- NPC SCHEDULES ---
// A contact stands where its `schedule` puts it at the current hour, else at its `defaultLocation`. Both are plain
// LocationRefs (data). Nothing here draws from the simulation PRNG.

/**
 * The LocationRef an NPC occupies at `hour` (0..24). The first schedule entry whose window holds the hour wins (windows wrap
 * midnight, see inTimeWindow); no entry = the default location. Unknown NPC = null.
 * @param {string} id @param {number} hour @param {Record<string, any>} [roster] the NPC table (tests pass their own)
 */
export function npcLocationAt(id, hour, roster = CONTACTS) {
    const n = roster[id];
    if (!n) return null;
    const hit = (n.schedule ?? []).find((s) => inTimeWindow(hour, s.startHour, s.endHour));
    return hit ? hit.location : (n.defaultLocation ?? null);
}

npcHook.at = (id) => npcLocationAt(id, worldClock.tod()); // LocationRef { type: 'npc' } resolves through here

// --- SCHEDULED NPCs AS PEDS ---
// Only an NPC that actually HAS a schedule becomes a world ped, and only while the player is near its spot. The default
// roster (no schedules, e.g. `the-dentist`) never spawns anything, so the shared ped array, the civilian ordering and the
// seeded run (golden.test.js) are untouched. Spawning is placement-only: fixed look from hash01, no simRand.
const NEAR = 700; // px: spawn when the player is this close to the NPC's spot
const FAR = 1100; // px: despawn beyond this
const present = new Map(); // npcId -> ped
const killed = new Set(); // a dead NPC does not respawn this session

const idSeed = (id) => {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return h;
};

export function scheduledNpcPed(id) {
    return present.get(id) ?? null;
}

export function resetScheduledNpcs() {
    for (const p of present.values()) {
        const i = peds.indexOf(p);
        if (i >= 0) freePed(peds.splice(i, 1)[0]);
    }
    present.clear();
    killed.clear();
}

/** @param {{x:number,y:number}} player */
export function updateScheduledNpcs(player, roster = CONTACTS) {
    const hour = worldClock.tod();
    for (const [id, n] of Object.entries(roster)) {
        if (!n.schedule?.length || killed.has(id)) continue;
        const spot = resolveLocation(npcLocationAt(id, hour, roster));
        let ped = present.get(id);
        if (ped && ped.hp <= 0) {
            killed.add(id);
            present.delete(id);
            continue;
        }
        if (!spot) continue;
        const d = Math.hypot(player.x - spot.x, player.y - spot.y);
        if (!ped) {
            if (d > NEAR) continue;
            const seed = idSeed(id);
            ped = newPed({
                x: spot.x,
                y: spot.y,
                level: spot.level ?? 0,
                angle: 0,
                speed: 46,
                color: n.color || '#888888',
                role: 'civilian',
                hair: HAIR_COLORS[Math.floor(hash01(seed, 3, 1) * HAIR_COLORS.length)],
                skin: SKIN_TONES[Math.floor(hash01(seed, 1, 1) * SKIN_TONES.length)],
                hp: 100,
                panicTimer: 0,
                shootTimer: 0.6,
                missionPed: true,
                npcId: id,
                aiMode: 'route',
                route: [{ x: spot.x, y: spot.y }],
                routeIdx: 0
            });
            peds.push(ped);
            present.set(id, ped);
        } else if (d > FAR && Math.hypot(player.x - ped.x, player.y - ped.y) > FAR) {
            const i = peds.indexOf(ped);
            if (i >= 0) freePed(peds.splice(i, 1)[0]);
            present.delete(id);
        } else if (Math.hypot(ped.x - spot.x, ped.y - spot.y) > 60 && ped.route?.[0]?.x !== spot.x) {
            // the schedule moved on: walk to the new spot
            ped.route = [{ x: spot.x, y: spot.y }];
            ped.routeIdx = 0;
            ped.routeDone = false;
        }
    }
}
