import { mission, player, story } from '../../state.js';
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
}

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
}

export function addRep(contact, delta) {
    story.rep[contact] = (story.rep[contact] ?? 0) + delta;
    story.dirty = true;
}

/** The persisted slice: only serialisable progress, never an active stage or an entity. */
export function storySave() {
    return {
        v: 1,
        flags: { ...story.flags },
        rep: { ...story.rep },
        completed: [...story.completed],
        seenNodes: { ...story.seenNodes },
        pendingCalls: [...story.pendingCalls]
    };
}

export function storyLoad(data) {
    if (!data || typeof data !== 'object') return false;
    resetStory();
    story.flags = { ...(data.flags || {}) };
    story.rep = { ...(data.rep || {}) };
    story.completed = Array.isArray(data.completed) ? [...data.completed] : [];
    story.seenNodes = { ...(data.seenNodes || {}) };
    story.pendingCalls = Array.isArray(data.pendingCalls) ? [...data.pendingCalls] : []; // saves older than v1.1 have none
    return true;
}
