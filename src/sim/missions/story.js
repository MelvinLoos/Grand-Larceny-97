import { story } from '../../state.js';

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
    story.lastResult = null;
    story.lastCompleted = null;
    story.startedAt = 0;
    story.dirty = false;
}

export const storyDone = (id) => story.completed.includes(id);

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
        seenNodes: { ...story.seenNodes }
    };
}

export function storyLoad(data) {
    if (!data || typeof data !== 'object') return false;
    resetStory();
    story.flags = { ...(data.flags || {}) };
    story.rep = { ...(data.rep || {}) };
    story.completed = Array.isArray(data.completed) ? [...data.completed] : [];
    story.seenNodes = { ...(data.seenNodes || {}) };
    return true;
}
