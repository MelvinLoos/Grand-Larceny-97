import { simRand } from './sim/rng.js';
// --- PRINT PALETTE (the foldout street map) ---
export const INK = '#14130f';
export const PAPER = '#ece6d2';
export const WALK = '#e1d8bf';
export const ROAD = '#3a3b3e';
export const WATER = '#2f6db5';
export const PARK = '#79a957';
export const HAZARD = '#ffd400';
export const ROUTE = '#d23a2a';
export const PHONE = '#35c8e0'; // payphone booth header + its nav arrow
export const STREETS_H = [
    '',
    'FERRY ST',
    'OLD MILL RD',
    'HARBOR AVE',
    'DIVISION ST',
    'CANAL ST',
    'KING ST',
    'BAYSHORE BLVD',
    'DOCK RD',
    'MERCHANT ST',
    'NEON ROW',
    'SALT ST',
    'RAILYARD RD',
    'CRANE AVE',
    'BREAKWATER RD',
    'LIGHTHOUSE ST',
    'QUARRY RD',
    'TIDEWATER WAY',
    'GARNET ST',
    'FOUNDRY LN',
    'MERIDIAN AVE',
    'PILOT ST',
    'CINDER RD',
    'KEEPER ST',
    'LANTERN WAY'
];
export const STREETS_V = [
    '',
    '1ST AVE',
    '3RD AVE',
    '5TH AVE',
    'PARK AVE',
    '9TH AVE',
    '11TH AVE',
    'MARKET ST',
    'PIER AVE',
    'LINDEN AVE',
    'SYCAMORE AVE',
    'ORCHARD ST',
    'GANTRY AVE',
    'TIDE ST',
    'ANCHOR AVE',
    'BEACON AVE',
    'CORMORANT AVE',
    'WHARF AVE',
    'GRANITE AVE',
    'PELICAN AVE',
    'SOVEREIGN AVE',
    'LEDGER AVE',
    'COURT AVE',
    'SUMMIT AVE',
    'HALCYON AVE'
];
export function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const c = (v) => Math.round(Math.min(255, v * f));
    return `rgb(${c(n >> 16)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
}
// --- NPC LOOKS (hair / skin recoloured onto the key-colour sprite; shirt comes from ped.color) ---
export const SKIN_TONES = ['#ffdbac', '#f1c9a0', '#e0ac69', '#c68642', '#8d5524', '#5c3a21'];
export const HAIR_COLORS = ['#14130f', '#2b1b10', '#4a2e1a', '#7a4a24', '#a8431f', '#d9b25a', '#bdbdb5', '#c13a8a'];
export const SHIRT_COLORS = [
    '#60a5fa',
    '#f472b6',
    '#34d399',
    '#c084fc',
    '#ffd400',
    '#e2e8f0',
    '#f87171',
    '#2dd4bf',
    '#a3e635'
];
const pick = (a) => a[Math.floor(simRand() * a.length)];
export const PUNK_HAIR = ['#c13a8a', '#22e5ff', '#a3e635', '#14130f', '#ff2bd6'];
// Shirt colours of the new on-foot roles
export const ROLE_COLORS = { swat: '#161d2e', fed: '#23262b', medic: '#f4f1ea', cop: '#1d4ed8' };
export function pedLook(role, hairPool = null) {
    const hair =
        role === 'boss'
            ? '#fef08a'
            : role === 'cop' || role === 'swat' || role === 'fed' || role === 'medic'
              ? pick(HAIR_COLORS.slice(0, 4))
              : pick(hairPool || HAIR_COLORS);
    return { hair, skin: pick(SKIN_TONES) };
}

// --- CAR PAINT: the base coats pre-baked onto the grey-mask civilian sprites (see vehicles.js) ---
export const VEHICLE_PALETTE = [
    '#c0332a', // 0 red
    '#1f3a6e', // 1 navy
    '#2e8b62', // 2 jade
    '#a8431f', // 3 rust
    '#d9a21f', // 4 ochre
    '#7a3a8a', // 5 plum
    '#2a8a96', // 6 teal
    '#e8dfc4', // 7 cream
    '#3a3c42', // 8 charcoal
    '#5aa0d0', // 9 sky
    '#6b7a2a', // 10 olive
    '#7a1f33' // 11 burgundy
];
