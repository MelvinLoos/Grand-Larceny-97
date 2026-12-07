import factionsFile from '../../data/factions.json';
import flagsFile from '../../data/flags.json';
import npcsFile from '../../data/npcs.json';
import { buildCampaign } from './load.js';

// --- THE LOADED CAMPAIGN ---
// Vite/Vitest inline the JSON (src/data/**) at build time. `import.meta.glob` is eager, so adding a mission file needs
// no code change. Everything downstream (registry, contacts) reads this one immutable object. Node tooling
// (scripts/missions-graph.mjs) cannot use import.meta.glob; it reads the same files through fs and calls buildCampaign.
const files = import.meta.glob('../../data/missions/*.json', { eager: true, import: 'default' });
const missions = {};
for (const f of Object.values(files)) missions[f.id] = f;

export const CAMPAIGN = buildCampaign({ npcs: npcsFile, flags: flagsFile, factions: factionsFile, missions });
