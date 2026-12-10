import { heat, mission, player, story } from '../../state.js';
import { simClock } from '../clock.js';
import { worldClock } from '../worldclock.js';

// --- STORY STATE (headless) ---
// Progress lives in `state.story` so `boot()` gets a clean copy per Vitest run and never touches localStorage. The
// shell owns persistence (`src/dialogue/persist.js`): it loads `gl97_story_v1` at boot and saves on milestones.
// Everything here is plain JSON-serialisable data: no Sets, no entity pointers.

export function resetStory() {
    story.flags = {};
    story.rep = {};
    story.completed = [];
    story.seenNodes = {};
    story.retry = null;
    story.pendingCalls = [];
    story.lastResult = null;
    story.lastCompleted = null;
    story.startedAt = 0;
    story.dirty = false;
    story.apbs = [];
    story.favorCooldowns = {};
    story.counters = {};
    heat.freeze = null;
    heat.deferred.length = 0;
    story.rev++; // never reset to 0: a re-evaluation must always see a different number
}

/** A condition input may have changed (flag, respect, mission done, load): the world rules re-evaluate. */
export const bumpRev = () => {
    story.rev++;
};

export const storyDone = (id) => story.completed.includes(id);

/** The world as conditions see it (conditions.js): story progress, cash, the clock hour and the active mission's knobs. */
export function conditionCtx() {
    return {
        done: storyDone,
        flags: story.flags,
        rep: story.rep,
        cash: player.cash,
        hour: worldClock.tod(),
        params: mission.params
    };
}

export const storySeen = (graphId) => !!story.seenNodes[graphId];

export function markSeen(graphId) {
    if (!graphId || story.seenNodes[graphId]) return;
    story.seenNodes[graphId] = 1;
    story.dirty = true;
}

export function setFlag(key, value = 1) {
    story.flags[key] = value;
    story.dirty = true;
    story.rev++;
}

export function addRep(contact, delta) {
    story.rep[contact] = (story.rep[contact] ?? 0) + delta;
    story.dirty = true;
    story.rev++;
}

/** The persisted slice: only serialisable progress, never an active stage or an entity. */
export function storySave() {
    return {
        v: 1,
        flags: { ...story.flags },
        rep: { ...story.rep },
        completed: [...story.completed],
        seenNodes: { ...story.seenNodes },
        // `queuedAt` is a sim-clock stamp and the clock restarts at 0 every session: save it relative to now (<= 0)
        pendingCalls: story.pendingCalls.map((c) => ({ ...c, queuedAt: c.queuedAt - simClock.now })),
        // Phase 6. Absolute clocks restart every session, so each is saved as time LEFT and rebased on load.
        apbs: story.apbs
            .map((a) => ({ model: a.model, hoursLeft: a.until - worldClock.absHours() }))
            .filter((a) => a.hoursLeft > 0),
        favorCooldowns: Object.fromEntries(
            Object.entries(story.favorCooldowns)
                .map(([id, readyAt]) => [id, readyAt - simClock.now])
                .filter(([, left]) => left > 0)
        ),
        counters: { ...story.counters }
    };
}

export function storyLoad(data) {
    if (!data || typeof data !== 'object') return false;
    resetStory();
    story.flags = { ...(data.flags || {}) };
    story.rep = { ...(data.rep || {}) };
    story.completed = Array.isArray(data.completed) ? [...data.completed] : [];
    story.seenNodes = { ...(data.seenNodes || {}) };
    // saves older than v1.1 have none; the relative `queuedAt` is rebased onto this session's clock
    story.pendingCalls = Array.isArray(data.pendingCalls)
        ? data.pendingCalls.map((c) => ({ ...c, queuedAt: (c.queuedAt ?? 0) + simClock.now }))
        : [];
    // saves older than Phase 6 have none of these
    const now = worldClock.absHours();
    story.apbs = Array.isArray(data.apbs)
        ? data.apbs
              .filter((a) => a && typeof a.model === 'string' && a.hoursLeft > 0)
              .map((a) => ({ model: a.model, until: now + a.hoursLeft }))
        : [];
    story.favorCooldowns = Object.fromEntries(
        Object.entries(data.favorCooldowns ?? {})
            .filter(([, left]) => typeof left === 'number' && left > 0)
            .map(([id, left]) => [id, simClock.now + left])
    );
    story.counters = { ...(data.counters || {}) };
    story.rev++;
    return true;
}
