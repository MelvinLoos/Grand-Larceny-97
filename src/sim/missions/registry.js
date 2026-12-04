import { CONTACTS } from './contacts.js';
import { DIALOGUES, MISSIONS } from './data/act1.js';
import { storyDone } from './story.js';

// --- DECLARATIVE REGISTRY ---
// Act modules export `MISSIONS` / `DIALOGUES`; this file flattens them into lookup tables and answers the questions the
// runner and the graph checker ask: is a mission unlocked, which mission answers this trigger, which graph is this?
export const MISSION_BY_ID = new Map(MISSIONS.map((m) => [m.id, m]));
export const DIALOGUE_BY_ID = new Map(DIALOGUES.map((d) => [d.id, d]));

export const missionById = (id) => MISSION_BY_ID.get(id) ?? null;
export const dialogueById = (id) => DIALOGUE_BY_ID.get(id) ?? null;
export const missionList = () => MISSIONS;
export const dialogueList = () => DIALOGUES;
export const contactById = (id) => CONTACTS[id] ?? null;

/**
 * Unlock test: every listed mission is completed, at least one `anyOf` mission (when the list is non-empty) is
 * completed, every required flag matches, and no `notFlags` key is set. Faction alignment uses `anyOf` / `notFlags`.
 */
export function requiresMet(def, { done = storyDone, flags = {} } = {}) {
    const r = def.requires;
    if (r.missions.some((id) => !done(id))) return false;
    if (r.anyOf.length && !r.anyOf.some((id) => done(id))) return false;
    for (const [k, v] of Object.entries(r.flags)) if (flags[k] !== v) return false;
    for (const k of Object.keys(r.notFlags)) if (flags[k]) return false;
    return true;
}

export const isCompleted = (id) => storyDone(id);

/** Missions that are not completed yet but whose requirements are met (ignoring their trigger). */
export function availableMissions() {
    return MISSIONS.filter((m) => !storyDone(m.id) && requiresMet(m));
}

/** The mission a payphone/contact/safehouse interaction should start, or null. */
export function missionForTrigger(kind, spotId) {
    return availableMissions().find((m) => m.trigger.kind === kind && m.trigger.spot === spotId) ?? null;
}

/** Missions chained off `completedId` (auto-chain triggers). */
export function chainedMissions(completedId) {
    return availableMissions().filter((m) => m.trigger.kind === 'auto-chain' && m.trigger.after === completedId);
}
