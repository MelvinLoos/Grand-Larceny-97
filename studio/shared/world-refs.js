import { evalCondition, inTimeWindow } from '../../src/sim/missions/conditions.js';

// Pure LocationRef / schedule helpers shared by the Studio map and the MCP footprint analysis. No DOM, no game state.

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
export function npcRefAt(npc, hour, ctx = null) {
    // an entry with a `when` is a story branch: it needs `ctx` (flags, completed missions...) and the condition to hold
    const hit = (npc?.schedule ?? []).find(
        (s) => inTimeWindow(hour, s.startHour, s.endHour) && (!s.when || (ctx !== null && evalCondition(s.when, ctx)))
    );
    return hit
        ? { ref: hit.location, activity: hit.activity, branch: hit.when ? 'conditional' : 'scheduled' }
        : { ref: npc?.defaultLocation, activity: null, branch: 'default' };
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
