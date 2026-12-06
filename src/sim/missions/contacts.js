import { MOODS } from './schema.js';

// --- CONTACT ROSTER ---
// A contact owns a name, a portrait key and a synthesized voice. `voice` is consumed by the shell's `audio.voiceBlip`
// (src/audio/sfx.js): f0/f1 are the glottal pitch, `vowel` a pair of formant frequencies, `every` how many characters
// share one blip. Nothing here is random, so a line always sounds the same in every session.
export const CONTACTS = {
    'mama-volta': {
        id: 'mama-volta',
        name: 'MAMA VOLTA',
        role: 'HARBOR MATRIARCH',
        color: '#ff6b2c',
        portrait: 'mama-volta',
        moods: MOODS,
        voice: { f0: 132, f1: 118, vowel: [520, 940], gain: 0.055, every: 2, rate: 1.08 }
    },
    'the-dentist': {
        id: 'the-dentist',
        name: 'THE DENTIST',
        role: 'FIXER',
        color: '#63e2b4',
        portrait: 'the-dentist',
        moods: MOODS,
        voice: { f0: 108, f1: 96, vowel: [430, 1650], gain: 0.06, every: 3, rate: 0.95 }
    },
    'cousin-ricky': {
        id: 'cousin-ricky',
        name: 'COUSIN RICKY',
        role: 'MUSCLE',
        color: '#d23a2a',
        portrait: 'cousin-ricky',
        moods: MOODS,
        voice: { f0: 164, f1: 152, vowel: [610, 1180], gain: 0.05, every: 2, rate: 1.22 }
    },
    dispatcher: {
        id: 'dispatcher',
        name: 'NBPD DISPATCH',
        role: 'RADIO',
        color: '#8fa3b8',
        portrait: 'dispatcher',
        moods: MOODS,
        voice: { f0: 148, f1: 140, vowel: [700, 1900], gain: 0.045, every: 3, rate: 1 }
    }
};

export const contactById = (id) => CONTACTS[id] ?? null;
