import { story } from '../state.js';
import { storyLoad, storySave } from '../sim/missions/index.js';

// --- STORY PERSISTENCE (shell only) ---
// The simulation never touches localStorage: it only sets `story.dirty`. This module is the single owner of the
// `gl97_story_v1` key, so a headless `boot()` in Vitest stays completely isolated and a New Run clears the key.
export const STORY_KEY = 'gl97_story_v1';

export function loadStory() {
    try {
        const raw = localStorage.getItem(STORY_KEY);
        if (raw) storyLoad(JSON.parse(raw));
    } catch {
        // storage blocked / corrupt: play with a fresh story
    }
}

export function saveStory() {
    try {
        localStorage.setItem(STORY_KEY, JSON.stringify(storySave()));
        story.dirty = false;
    } catch {
        // storage blocked: progress simply does not survive the tab
    }
}

export function persistIfDirty() {
    if (story.dirty) saveStory();
}

export function clearStory() {
    story.dirty = false;
    try {
        localStorage.removeItem(STORY_KEY);
    } catch {
        // ignore
    }
}
