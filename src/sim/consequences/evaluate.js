// @ts-check
// --- WORLD CONSEQUENCE EVALUATOR (pure) ---
// Turns world.json + favors.json + a story context into "what is true right now". The runtime (world.js), the validator,
// the Studio's Simulate Flags preview and the MCP `simulate_world_state` tool all call the same functions, so a preview
// can never disagree with the game. No state import, no DOM, no RNG: everything arrives as arguments.

import { evalCondition } from '../missions/conditions.js';
import { BOROUGHS, STORY_ONLY_CONDITIONS } from './schema.js';

/** Borough modifiers while no rule applies. Frozen: callers must not write to it. */
export const NEUTRAL_MODS = Object.freeze({
    crimeDelaySec: 0,
    maxMinorStars: null,
    policeSpawnDelayMul: 1,
    disableRoadblocks: false,
    fireResponseDelayMul: 1,
    payoutMul: 1,
    skimPct: 0,
    curfew: null
});

const entries = (/** @type {any} */ o) => Object.entries(o ?? {});

/**
 * Combine every active rule of one borough: multipliers multiply, caps take the lowest, delays the longest, flags OR,
 * and skims compound as 1 - prod(1 - s).
 * @param {any[]} rules
 */
export function resolveBoroughMods(rules) {
    if (!rules.length) return NEUTRAL_MODS;
    /** @type {any} */
    const m = { ...NEUTRAL_MODS };
    let keep = 1;
    for (const r of rules) {
        if (r.crimeDelaySec != null) m.crimeDelaySec = Math.max(m.crimeDelaySec, r.crimeDelaySec);
        if (r.maxMinorStars != null) m.maxMinorStars = Math.min(m.maxMinorStars ?? 5, r.maxMinorStars);
        if (r.policeSpawnDelayMul != null) m.policeSpawnDelayMul *= r.policeSpawnDelayMul;
        if (r.disableRoadblocks) m.disableRoadblocks = true;
        if (r.fireResponseDelayMul != null) m.fireResponseDelayMul *= r.fireResponseDelayMul;
        if (r.payoutMul != null) m.payoutMul *= r.payoutMul;
        if (r.skimPct != null) keep *= 1 - r.skimPct;
        if (r.curfew) {
            const c = m.curfew ?? { heatPerSec: 0, speedingPx: null, offroad: false, armedOnFoot: false };
            c.heatPerSec = Math.max(c.heatPerSec, r.curfew.heatPerSec ?? 0);
            if (r.curfew.speedingPx != null) c.speedingPx = Math.min(c.speedingPx ?? Infinity, r.curfew.speedingPx);
            if (r.curfew.offroad) c.offroad = true;
            if (r.curfew.armedOnFoot) c.armedOnFoot = true;
            m.curfew = c;
        }
    }
    m.skimPct = 1 - keep;
    return m;
}

/**
 * Which service ids does a rule target? `catalogue` is the list from world/services.js. A catalogue id may repeat (the two
 * Harbor export bays are both `bay:export-harbor`); the rule still hits that id once, or its multipliers would apply twice.
 * @param {any} rule @param {{id:string, kind:string, borough:string}[]} catalogue
 */
export function ruleTargets(rule, catalogue) {
    return [...new Set(catalogue.filter((s) => targetMatches(rule.target, s)).map((s) => s.id))];
}

/**
 * Does a serviceRule `target` ({ id } or { kind, borough? }) hit this service?
 * @param {any} target @param {{id:string, kind:string, borough:string}} svc
 */
export function targetMatches(target, svc) {
    const t = target ?? {};
    if (t.id) return svc.id === t.id;
    return svc.kind === t.kind && (!t.borough || t.borough === 'all' || svc.borough === t.borough);
}

/**
 * Merge the active rules that hit one service. Order is file order.
 * @param {{ruleId:string, rule:any}[]} hits
 */
export function mergeServiceState(hits) {
    const st = {
        ruleIds: /** @type {string[]} */ ([]),
        modes: /** @type {string[]} */ ([]),
        priceMul: 1,
        payoutMul: 1,
        stingEveryN: /** @type {number|null} */ (null),
        lockedItems: /** @type {string[]} */ ([]),
        unlockedItems: /** @type {string[]} */ ([]),
        effects: /** @type {any[]} */ ([]),
        bark: /** @type {any} */ (null)
    };
    for (const { ruleId, rule } of hits) {
        st.ruleIds.push(ruleId);
        if (!st.modes.includes(rule.mode)) st.modes.push(rule.mode);
        if (rule.priceMul != null) st.priceMul *= rule.priceMul;
        if (rule.payoutMul != null) st.payoutMul *= rule.payoutMul;
        if (rule.stingEveryN != null) st.stingEveryN = Math.min(st.stingEveryN ?? Infinity, rule.stingEveryN);
        for (const k of rule.lockedItems ?? []) if (!st.lockedItems.includes(k)) st.lockedItems.push(k);
        for (const k of rule.unlockedItems ?? []) if (!st.unlockedItems.includes(k)) st.unlockedItems.push(k);
        if (rule.effects) st.effects.push(...rule.effects);
        if (rule.bark && !st.bark) st.bark = rule.bark;
    }
    // an explicit unlock beats a lock from another rule
    st.lockedItems = st.lockedItems.filter((k) => !st.unlockedItems.includes(k));
    return st;
}

/**
 * Everything the world rules say for one story state.
 * @param {{ world?: any, favors?: any }} defs parsed world.json / favors.json
 * @param {import('../missions/types').ConditionCtx} ctx
 * @param {{id:string, kind:string, borough:string}[]} [catalogue] service catalogue; without it `services` stays empty
 */
export function evaluateWorld(defs, ctx, catalogue = []) {
    const world = defs.world ?? {};
    const favors = defs.favors?.favors ?? defs.favors ?? {};
    const on = (/** @type {any} */ c) => evalCondition(c, ctx);

    const patches = entries(world.patches)
        .filter(([, p]) => on(p.when))
        .map(([id, p]) => ({ id, mode: p.mode, rect: p.rect, decals: p.decals ?? [] }));

    const rulesByBorough = Object.fromEntries(BOROUGHS.map((b) => [b, /** @type {any[]} */ ([])]));
    const allRules = /** @type {any[]} */ ([]);
    const activeBorough = [];
    for (const [id, r] of entries(world.boroughRules)) {
        if (!on(r.when)) continue;
        activeBorough.push(id);
        if (r.borough === 'all') allRules.push(r);
        for (const b of r.borough === 'all' ? BOROUGHS : [r.borough]) rulesByBorough[b]?.push(r);
    }
    const boroughs = Object.fromEntries(BOROUGHS.map((b) => [b, resolveBoroughMods(rulesByBorough[b])]));

    /** @type {Record<string, {ruleId:string, rule:any}[]>} */
    const hitsById = {};
    const activeServiceRules = [];
    for (const [ruleId, rule] of entries(world.serviceRules)) {
        if (!on(rule.when)) continue;
        activeServiceRules.push(ruleId);
        for (const sid of ruleTargets(rule, catalogue)) (hitsById[sid] ??= []).push({ ruleId, rule });
    }
    const services = Object.fromEntries(Object.entries(hitsById).map(([sid, h]) => [sid, mergeServiceState(h)]));

    const gates = Object.fromEntries(
        entries(world.gates).map(([id, g]) => [
            id,
            { open: on(g.whenOpen), hostile: g.whenHostile ? on(g.whenHostile) : false }
        ])
    );

    const checkpoints = entries(world.checkpoints)
        .filter(([, c]) => on(c.when))
        .map(([id]) => id);

    const favorState = {
        unlocked: /** @type {string[]} */ ([]),
        revoked: /** @type {string[]} */ ([]),
        locked: /** @type {string[]} */ ([])
    };
    const passives = [];
    for (const [id, f] of entries(favors)) {
        if (f.revokedWhen && on(f.revokedWhen)) {
            favorState.revoked.push(id);
            if (f.onRevokedPassive) passives.push({ favorId: id, ...f.onRevokedPassive });
        } else if (on(f.unlockWhen)) favorState.unlocked.push(id);
        else favorState.locked.push(id);
    }

    // rules that name no single borough (a mission with no `borough`, a rule with borough 'all')
    const all = resolveBoroughMods(allRules);

    return {
        patches,
        boroughs,
        all,
        activeBorough,
        services,
        activeServiceRules,
        gates,
        checkpoints,
        favors: favorState,
        passives
    };
}

// ---- condition analysis ---------------------------------------------------------------------------------------------

/**
 * The story facts a condition reads, with the polarity they are read at (+1 = needs it true, -1 = needs it false).
 * @param {any} cond
 * @returns {{kind:'flag'|'mission'|'respect'|'time'|'money'|'param', key:string, polarity:1|-1, equals?:number}[]}
 */
export function conditionRefs(cond, polarity = /** @type {1|-1} */ (1)) {
    if (!cond || typeof cond !== 'object') return [];
    switch (cond.type) {
        case 'all':
        case 'any':
            return (cond.of ?? []).flatMap((/** @type {any} */ c) => conditionRefs(c, polarity));
        case 'not':
            return conditionRefs(cond.cond, /** @type {1|-1} */ (-polarity));
        case 'flag':
            return [
                { kind: 'flag', key: cond.key, polarity, ...(cond.equals !== undefined ? { equals: cond.equals } : {}) }
            ];
        case 'mission_completed':
            return [{ kind: 'mission', key: cond.id, polarity }];
        case 'respect':
            return [{ kind: 'respect', key: cond.npcId, polarity }];
        case 'time_window':
            return [{ kind: 'time', key: `${cond.startHour}-${cond.endHour}`, polarity }];
        case 'money':
            return [{ kind: 'money', key: 'money', polarity }];
        case 'mission_param':
            return [{ kind: 'param', key: cond.key, polarity }];
        default:
            return [];
    }
}

/** Condition types used in `cond` that a story-only slot may not use (empty = fine). */
export function nonStoryTypes(/** @type {any} */ cond, out = /** @type {string[]} */ ([])) {
    if (!cond || typeof cond !== 'object') return out;
    if (!STORY_ONLY_CONDITIONS.includes(cond.type)) out.push(cond.type);
    for (const c of cond.of ?? []) nonStoryTypes(c, out);
    if (cond.cond) nonStoryTypes(cond.cond, out);
    return out;
}

// ---- patch geometry -------------------------------------------------------------------------------------------------

/**
 * What the geometry check needs to know about one tile. Built from the real grid (src/world/services.js `tileFacts`).
 * @typedef {{
 *   terrain: 'water'|'grass'|'pavement'|'road'|'alley'|'bldg'|'bay'|'ramp'|'off',
 *   highway?: boolean, ring?: boolean, kind?: string|null, fp?: boolean, bid?: number,
 *   lot?: boolean, payphone?: boolean, entrance?: string|null
 * }} TileFacts
 */

/**
 * Is a patch rect legal, and why not? Shared by the validator, the MCP `check_patch_rect` op and the Studio badge.
 *
 * Every mode: the rect may only cover plain building tiles, pavement, grass or alley inside one city block. Never a road,
 * water, highway, bay, ramp or bridge tile, the map ring, a landmark building (shop, safehouse, compound, bank, mall,
 * container yard) or a parking lot. `rubble_alley` is stricter: one tile wide, crossing the block, each end touching a road,
 * and block-edge (`fp`) tiles allowed only at those two ends.
 *
 * @param {{x0:number,y0:number,x1:number,y1:number}} r
 * @param {string} mode
 * @param {(tx:number, ty:number) => TileFacts} facts
 */
export function patchTileVerdict(r, mode, facts) {
    /** @type {{tx:number,ty:number,terrain:string,code:string,reason:string}[]} */
    const illegal = [];
    /** @type {Record<string, number>} */
    const breakdown = {};
    const covers = { payphones: /** @type {number[][]} */ ([]), entrances: /** @type {string[]} */ ([]) };
    const w = r.x1 - r.x0 + 1;
    const h = r.y1 - r.y0 + 1;
    const inRect = (/** @type {number} */ x, /** @type {number} */ y) =>
        x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
    const bad = (
        /** @type {number} */ tx,
        /** @type {number} */ ty,
        /** @type {string} */ terrain,
        /** @type {string} */ code,
        /** @type {string} */ reason
    ) => illegal.push({ tx, ty, terrain, code, reason });

    const alley = mode === 'rubble_alley';
    const horizontal = alley && h === 1 && w === 3;
    const vertical = alley && w === 1 && h === 3;
    if (alley && !horizontal && !vertical) {
        bad(
            r.x0,
            r.y0,
            'rect',
            'patch-illegal-tile',
            'a rubble_alley is one tile wide and 3 tiles long: it crosses one block'
        );
    }

    const partial = new Set();
    for (let ty = r.y0; ty <= r.y1; ty++) {
        for (let tx = r.x0; tx <= r.x1; tx++) {
            const f = facts(tx, ty);
            breakdown[f.terrain] = (breakdown[f.terrain] ?? 0) + 1;
            if (f.terrain === 'off') bad(tx, ty, f.terrain, 'patch-out-of-bounds', 'outside the map');
            else if (f.ring) bad(tx, ty, f.terrain, 'patch-illegal-tile', 'map ring');
            else if (
                f.terrain === 'road' ||
                f.terrain === 'water' ||
                f.terrain === 'bay' ||
                f.terrain === 'ramp' ||
                f.highway
            )
                bad(tx, ty, f.terrain, 'patch-illegal-tile', `${f.highway ? 'highway' : f.terrain} tile`);
            else if (f.kind && f.kind !== 'building')
                bad(tx, ty, f.terrain, 'patch-illegal-tile', `landmark: ${f.kind}`);
            else if (f.lot) bad(tx, ty, f.terrain, 'patch-illegal-tile', 'parking lot');
            if (f.payphone) covers.payphones.push([tx, ty]);
            if (f.entrance) covers.entrances.push(f.entrance);
            if (f.bid) {
                for (const [dx, dy] of [
                    [1, 0],
                    [-1, 0],
                    [0, 1],
                    [0, -1]
                ]) {
                    const nx = tx + dx;
                    const ny = ty + dy;
                    if (!inRect(nx, ny) && facts(nx, ny).bid === f.bid) partial.add(`${tx},${ty}`);
                }
            }
        }
    }

    /** @type {{axis:string, from:number, to:number} | null} */
    let connects = null;
    if (horizontal || vertical) {
        // the tile just outside each end of the alley
        const outside = horizontal
            ? [
                  [r.x0 - 1, r.y0],
                  [r.x1 + 1, r.y1]
              ]
            : [
                  [r.x0, r.y0 - 1],
                  [r.x1, r.y1 + 1]
              ];
        const ok = outside.every(([ox, oy]) => facts(ox, oy).terrain === 'road');
        if (!ok) bad(r.x0, r.y0, 'rect', 'alley-no-connection', 'both ends of a rubble_alley must touch a road tile');
        else
            connects = horizontal
                ? { axis: 'x', from: r.x0 - 1, to: r.x1 + 1 }
                : { axis: 'y', from: r.y0 - 1, to: r.y1 + 1 };
        // block-edge (fp) tiles are allowed only at the two ends
        for (let ty = r.y0; ty <= r.y1; ty++) {
            for (let tx = r.x0; tx <= r.x1; tx++) {
                const isEnd = horizontal ? tx === r.x0 || tx === r.x1 : ty === r.y0 || ty === r.y1;
                if (!isEnd && facts(tx, ty).fp)
                    bad(
                        tx,
                        ty,
                        facts(tx, ty).terrain,
                        'patch-edge-not-end',
                        'block-edge tile in the middle of an alley'
                    );
            }
        }
    }

    return {
        legal: illegal.length === 0,
        size: { w, h },
        illegal,
        breakdown,
        covers,
        partialBuildings: partial.size,
        connects
    };
}
