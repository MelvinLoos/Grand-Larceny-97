// @ts-check
// --- CONDITIONS & EDGE ROUTING (pure) ---
// One evaluator shared by the runtime (mission unlocks, dialogue choice gates, step edges), the graph validator and the
// Studio (which dims time-gated missions at the scrubbed hour). No state import: everything arrives through `ctx`.
//
// ctx = { done(id)?, flags?, rep?, cash?, hour?, params? }

/**
 * Is `hour` (0..24, fractional ok) inside the window? `start > end` wraps midnight (22 -> 4 is night only);
 * `start === end` means the whole day.
 * @param {number} hour @param {number} start @param {number} end
 */
export function inTimeWindow(hour, start, end) {
    if (start === end) return true;
    const h = ((hour % 24) + 24) % 24;
    return start < end ? h >= start && h < end : h >= start || h < end;
}

/**
 * Did the clock cross `hour` while moving from `prev` to `now` (both 0..24)? The interval (prev, now] is taken modulo 24,
 * so 23.9 -> 0.1 crosses hour 0 and a clock that is already past `hour` waits for tomorrow. Never `tod() >= hour`.
 * @param {number} prev @param {number} now @param {number} hour
 */
export function crossedHour(prev, now, hour) {
    const span = (((now - prev) % 24) + 24) % 24;
    if (span === 0) return false;
    const off = (((hour - prev) % 24) + 24) % 24;
    return off > 0 && off <= span;
}

/**
 * @param {import('./types').Condition | null | undefined} c
 * @param {import('./types').ConditionCtx} ctx
 * @returns {boolean}
 */
export function evalCondition(c, ctx) {
    if (!c) return true;
    switch (c.type) {
        case 'all':
            return (c.of ?? []).every((x) => evalCondition(x, ctx));
        case 'any':
            return (c.of ?? []).some((x) => evalCondition(x, ctx));
        case 'not':
            return !evalCondition(c.cond, ctx);
        case 'mission_completed':
            return !!ctx.done?.(c.id);
        case 'flag': {
            const v = ctx.flags?.[c.key];
            return c.equals === undefined ? !!v : v === c.equals;
        }
        case 'respect':
            return (ctx.rep?.[c.npcId] ?? 0) >= c.min;
        case 'money':
            return (ctx.cash ?? 0) >= c.min;
        case 'time_window':
            return ctx.hour == null ? false : inTimeWindow(ctx.hour, c.startHour, c.endHour);
        case 'mission_param': {
            const v = ctx.params?.[c.key];
            if (c.equals !== undefined) return v === c.equals;
            return c.min !== undefined ? (v ?? 0) >= c.min : v !== undefined;
        }
        default:
            return false;
    }
}

/**
 * First target of a `next` / `entry` value whose edge passes: a step id, an `[{ to, when? }]` list, or null.
 * @param {import('./types').Next} next @param {import('./types').ConditionCtx} ctx
 * @returns {string | null}
 */
export function routeNext(next, ctx) {
    if (!next) return null;
    if (typeof next === 'string') return next;
    for (const edge of next) if (evalCondition(edge.when, ctx)) return edge.to;
    return null;
}

/** Every step id a `next` / `entry` value can reach. @param {import('./types').Next} next @returns {string[]} */
export function nextTargets(next) {
    if (!next) return [];
    return typeof next === 'string' ? [next] : next.map((e) => e.to);
}

/**
 * Flattens an unlock condition into what the storyline doc and the campaign ordering need.
 * `all` children are hard requirements; `any` children are the faction-branch alternatives.
 * @param {import('./types').Condition | null | undefined} cond
 */
export function unlockSummary(cond) {
    const out = { requires: [], anyOf: [], flags: [], notFlags: [], other: [] };
    /** @param {any} c @param {'all' | 'any'} mode */
    const walk = (c, mode) => {
        if (!c) return;
        if (c.type === 'all') for (const x of c.of ?? []) walk(x, mode);
        else if (c.type === 'any') for (const x of c.of ?? []) walk(x, 'any');
        else if (c.type === 'mission_completed') (mode === 'any' ? out.anyOf : out.requires).push(c.id);
        else if (c.type === 'flag') out.flags.push({ key: c.key, equals: c.equals });
        else if (c.type === 'not' && c.cond?.type === 'flag') out.notFlags.push(c.cond.key);
        else out.other.push(c);
    };
    walk(cond, 'all');
    return out;
}
