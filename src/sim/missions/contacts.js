import { CAMPAIGN } from './campaign.js';

// --- CONTACT ROSTER ---
// The NPC registry is data: src/data/npcs.json (name, role, colour, faction, portrait key, voice, default location and
// daily schedule). A contact's `voice` is consumed by the shell's `audio.voiceBlip` (src/audio/sfx.js): f0/f1 are the
// glottal pitch, `vowel` a pair of formant frequencies, `every` how many characters share one blip. Nothing here is
// random, so a line always sounds the same in every session.
export const CONTACTS = CAMPAIGN.npcs;

export const contactById = (id) => CONTACTS[id] ?? null;
