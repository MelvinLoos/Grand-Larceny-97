import { inTimeWindow } from '@game/sim/missions/conditions.js';

// --- THE GAME WORLD, BUILT IN THE BROWSER ---
// Same seed and builder as the game, so the Studio paints the very map the player sees and resolves landmarks to the
// very tiles the runtime does. Loaded lazily (dynamic imports): the graph views never pay for it.
let pending = null;

export function loadWorld() {
    pending ||= (async () => {
        const { seed } = await import('@game/sim/rng.js');
        const { buildCity } = await import('@game/city.js');
        const { TILE, MAP_SIZE } = await import('@game/config.js');
        const { PX, bakeCityCanvas } = await import('@game/citybake.js');
        const { SPOT_IDS, resolveSpot, spotLabel } = await import('@game/sim/missions/spots.js');
        seed(1997);
        buildCity();
        const base = bakeCityCanvas(document.createElement('canvas'));
        const spots = {};
        for (const id of SPOT_IDS) {
            const p = resolveSpot(id);
            if (p) spots[id] = { id, label: spotLabel(id), tx: p.x / TILE, ty: p.y / TILE };
        }
        return { base, spots, PX, TILE, MAP_SIZE };
    })();
    return pending;
}

/** The tile (float) a LocationRef points at, or null. `npc` refs resolve through that NPC's default location. */
export function refTile(ref, world, npcs, depth = 0) {
    if (!ref || !world) return null;
    if (ref.type === 'landmark') {
        const s = world.spots[ref.id];
        return s ? { tx: s.tx, ty: s.ty } : null;
    }
    if (ref.type === 'tile') return { tx: ref.tx + 0.5, ty: ref.ty + 0.5 };
    if (ref.type === 'rect') return { tx: (ref.x0 + ref.x1 + 1) / 2, ty: (ref.y0 + ref.y1 + 1) / 2 };
    if (ref.type === 'npc' && depth < 2) return refTile(npcs?.[ref.id]?.defaultLocation, world, npcs, depth + 1);
    return null;
}

/** Where an NPC stands at `hour`: the schedule entry covering it, else its default location. */
export function npcRefAt(npc, hour) {
    const hit = (npc?.schedule ?? []).find((s) => inTimeWindow(hour, s.startHour, s.endHour));
    return hit ? { ref: hit.location, activity: hit.activity } : { ref: npc?.defaultLocation, activity: null };
}

const STEP_COLORS = ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#9775fa', '#f783ac'];

/** Every LocationRef a mission uses, with a colour per step: the mission's footprint on the map. */
export function missionFootprint(m) {
    const out = [];
    const add = (ref, label, color, radiusPx) => ref && out.push({ ref, label, color, radiusPx });
    add(m.startTrigger?.at, `${m.id}: start`, '#ffffff');
    Object.entries(m.steps?.nodes ?? {}).forEach(([id, s], i) => {
        const color = STEP_COLORS[i % STEP_COLORS.length];
        add(s.at, `${id}`, color, s.radiusPx);
        for (const [h, sp] of Object.entries(s.spawn ?? {})) add(sp.at, `${id}/${h}`, color);
        for (const e of s.onStart ?? []) if (e.type === 'map_tip') add(e.at, `${id}: tip`, color);
    });
    return out;
}

/** True when `cond` can hold at `hour`: only time_window leaves are judged, every other leaf is assumed satisfiable. */
export function passesHour(cond, hour) {
    if (!cond) return true;
    switch (cond.type) {
        case 'time_window':
            return inTimeWindow(hour, cond.startHour, cond.endHour);
        case 'all':
            return (cond.of ?? []).every((c) => passesHour(c, hour));
        case 'any':
            return !(cond.of ?? []).length || (cond.of ?? []).some((c) => passesHour(c, hour));
        case 'not':
            return !hasTime(cond.cond) || !passesHour(cond.cond, hour);
        default:
            return true;
    }
}
const hasTime = (c) => !!c && (c.type === 'time_window' || (c.of ?? []).some(hasTime) || hasTime(c.cond));
