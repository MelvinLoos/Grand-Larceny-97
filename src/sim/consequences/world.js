import { getDistrictAt } from '../../districts.js';
import { story } from '../../state.js';
import { conditionCtx } from '../missions/story.js';
import { worldClock } from '../worldclock.js';
import { defs } from './data.js';
import { patchesPending, syncPatches } from './patches.js';
import { NEUTRAL_MODS, evaluateWorld, mergeServiceState, targetMatches } from './evaluate.js';
import { BOROUGHS } from './schema.js';

// --- LIVE WORLD RULES (runtime) ---
// world.json / favors.json decide, through the same pure evalCondition the missions use, what is true of Neon Bay right
// now. The result is cached and recomputed only when the story changes (`story.rev`) or the clock enters a new hour (a
// `time_window` can flip then), so with no rule active every accessor below is a number compare and a constant.
// Nothing here draws from simRand, and nothing here imports heat / shops / interiors (they import this).

const rules = { rev: -1, hour: -1, current: /** @type {ReturnType<typeof evaluateWorld>} */ (evaluateWorld({}, {})) };
const serviceCache = new Map();

/** Re-evaluates when the story or the hour moved. Returns true when something was recomputed. */
export function updateWorldRules() {
    const hour = Math.floor(worldClock.tod());
    if (story.rev === rules.rev && hour === rules.hour) {
        // a gate or patch that could not re-solidify (someone standing on it) retries every tick
        if (patchesPending()) applyPatches();
        return false;
    }
    rules.rev = story.rev;
    rules.hour = hour;
    rules.current = evaluateWorld(defs, conditionCtx());
    serviceCache.clear();
    applyPatches();
    return true;
}

function applyPatches() {
    // an allied compound's gate is a patch too: its solid tiles open to a drive-through while whenOpen holds
    const gates = Object.entries(rules.current.gates)
        .filter(([, g]) => g.open)
        .map(([id]) => ({ id: `gate:${id}`, mode: 'gate_open', rect: defs.world.gates[id].at }));
    const active = [...rules.current.patches, ...gates];
    syncPatches(active, active.map((p) => `${p.id}:${p.mode}:${JSON.stringify(p.rect)}`).join('|'));
}

/** The last evaluation (fresh). */
export function currentWorld() {
    updateWorldRules();
    return rules.current;
}

export const boroughAtPoint = (/** @type {number} */ x, /** @type {number} */ y) => BOROUGHS[getDistrictAt(x, y)];

/** Combined law / economy modifiers where (x, y) is. */
export function modsAt(/** @type {number} */ x, /** @type {number} */ y) {
    return currentWorld().boroughs[boroughAtPoint(x, y)] ?? NEUTRAL_MODS;
}

/** Modifiers of a named borough (a mission's `borough`). */
export const modsFor = (/** @type {string|null|undefined} */ borough) =>
    (borough ? currentWorld().boroughs[borough] : currentWorld().all) ?? NEUTRAL_MODS;

/**
 * The merged state of every active serviceRule that targets this service, or null.
 * @param {{id:string, kind:string, borough:string}} svc
 */
export function serviceState(svc) {
    if (!defs.world.serviceRules) return null;
    const cur = currentWorld();
    if (!cur.activeServiceRules.length) return null;
    if (serviceCache.has(svc.id)) return serviceCache.get(svc.id);
    const hits = cur.activeServiceRules
        .map((ruleId) => ({ ruleId, rule: defs.world.serviceRules[ruleId] }))
        .filter((h) => targetMatches(h.rule.target, svc));
    const st = hits.length ? mergeServiceState(hits) : null;
    serviceCache.set(svc.id, st);
    return st;
}

// Descriptors the hook sites pass to serviceState(): { id, kind, borough }. The ids are the ones in studio://world/consequences.
export const baySvc = (/** @type {{type:string, x:number, y:number}} */ b) => {
    const borough = boroughAtPoint(b.x, b.y);
    return { id: `bay:${b.type}-${borough}`, kind: b.type, borough };
};
export const shopSvc = (/** @type {{id:string, rect:{x0:number,y0:number}}} */ s) => ({
    id: `shop:${s.id}`,
    kind: 'gun',
    borough: boroughAtPoint(s.rect.x0, s.rect.y0)
});
export const houseSvc = (/** @type {{id:string, rect:{x0:number,y0:number}}} */ h) => ({
    id: `safehouse:${h.id}`,
    kind: 'safehouse',
    borough: boroughAtPoint(h.rect.x0, h.rect.y0)
});

// ---- APBs -----------------------------------------------------------------------------------------------------------
// An APB is on a vehicle MODEL and lapses on its own after `durationHours` of world time.

const prune = () => {
    if (!story.apbs.length) return;
    const now = worldClock.absHours();
    story.apbs = story.apbs.filter((a) => a.until > now);
};

export function addApb(/** @type {string} */ model, /** @type {number} */ hours) {
    prune();
    const until = worldClock.absHours() + hours;
    const have = story.apbs.find((a) => a.model === model);
    if (have) have.until = Math.max(have.until, until);
    else story.apbs.push({ model, until });
    story.dirty = true;
}

export function clearApb(/** @type {string | undefined} */ model) {
    story.apbs = model ? story.apbs.filter((a) => a.model !== model) : [];
    story.dirty = true;
}

export function activeApb(/** @type {string} */ model) {
    prune();
    return story.apbs.some((a) => a.model === model);
}

export const activeApbs = () => {
    prune();
    return story.apbs.map((a) => a.model);
};
