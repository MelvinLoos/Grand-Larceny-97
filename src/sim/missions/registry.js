import { evalCondition } from './conditions.js';
import { CAMPAIGN } from './campaign.js';
import { CONTACTS } from './contacts.js';
import { conditionCtx, storyDone } from './story.js';

// --- DECLARATIVE REGISTRY ---
// The campaign (src/data/**, loaded by campaign.js) flattened into the lookup tables the runner asks: is a mission
// unlocked, which mission answers this trigger, which graph is this? Draft missions (`status: "draft"`) are part of the
// data but invisible to the game. `MISSIONS` / `DIALOGUES` are plain arrays (the defs inside are frozen) so a test can
// register a fixture mission after a fresh `boot()`.
export const MISSIONS = CAMPAIGN.missions.filter((m) => m.status === 'live');
const liveIds = new Set(MISSIONS.map((m) => m.id));
export const DIALOGUES = CAMPAIGN.dialogues.filter((d) => liveIds.has(d.missionId));
export const MISSION_BY_ID = new Map(MISSIONS.map((m) => [m.id, m]));
export const DIALOGUE_BY_ID = new Map(DIALOGUES.map((d) => [d.id, d]));

export const missionById = (id) => MISSION_BY_ID.get(id) ?? null;
export const dialogueById = (id) => DIALOGUE_BY_ID.get(id) ?? null;
export const missionList = () => MISSIONS;
export const dialogueList = () => DIALOGUES;
export const contactById = (id) => CONTACTS[id] ?? null;

/** The landmark id a payphone/npc trigger is bound to (null for an auto-chain, or a non-landmark location). */
export function triggerSpotId(def) {
    const t = def.startTrigger;
    const at = t.at ?? (t.type === 'npc' ? CONTACTS[t.npcId]?.defaultLocation : null);
    return at?.type === 'landmark' ? at.id : null;
}

/** The location a contact (npc) trigger stands at: the trigger's own `at`, else the NPC's default location. */
export function triggerLocation(def) {
    const t = def.startTrigger;
    return t.at ?? (t.type === 'npc' ? (CONTACTS[t.npcId]?.defaultLocation ?? null) : null);
}

/**
 * Unlock test: the mission's `unlockConditions` against the story (completed missions, flags, respect, cash, clock hour).
 * `ctx` overrides pieces of the live context, e.g. `{ done, flags }` in a test.
 */
export function requiresMet(def, ctx = {}) {
    return evalCondition(def.unlockConditions, { ...conditionCtx(), ...ctx });
}

export const isCompleted = (id) => storyDone(id);

/** Missions that are not completed yet but whose unlock conditions are met (ignoring their trigger). */
export function availableMissions() {
    const ctx = conditionCtx();
    return MISSIONS.filter((m) => !storyDone(m.id) && evalCondition(m.unlockConditions, ctx));
}

/** The mission a payphone/npc interaction should start, or null. `spotId` = the landmark id of the booth/contact. */
export function missionForTrigger(type, spotId) {
    return availableMissions().find((m) => m.startTrigger.type === type && triggerSpotId(m) === spotId) ?? null;
}

/** Missions chained off `completedId` (auto-chain triggers). */
export function chainedMissions(completedId) {
    return availableMissions().filter(
        (m) => m.startTrigger.type === 'auto_chain' && m.startTrigger.after === completedId
    );
}
