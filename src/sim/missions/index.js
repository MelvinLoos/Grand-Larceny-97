import { applyEffects, dialogueAdvance, dialogueChoose, dialogueClose, dialogueNode, dlg } from './dialogue.js';
import { completeMission, failMission, resetMissions, retryMission, startMission, updateMissions } from './runner.js';
import { contactMissionNearby, missionPrompt, storyContextAction } from './runner.js';
import { resetStory, storyLoad, storySave } from './story.js';

// --- PUBLIC FACADE ---
// `src/missions.js` re-exports this, so `update.js` and older tests keep their import sites.
export {
    startMission,
    retryMission,
    updateMissions,
    resetMissions,
    storyContextAction,
    missionPrompt,
    contactMissionNearby,
    completeMission,
    failMission,
    resetStory,
    storyLoad,
    storySave,
    dialogueAdvance,
    dialogueChoose,
    dialogueClose,
    dialogueNode,
    dlg,
    applyEffects
};
export { CONTACTS, contactById } from './contacts.js';
export { availableMissions, dialogueById, dialogueList, missionById, missionList, requiresMet } from './registry.js';
export { SPOT_IDS, resolveLocation, resolveSpot, spotLabel, payphoneSpotId } from './spots.js';
