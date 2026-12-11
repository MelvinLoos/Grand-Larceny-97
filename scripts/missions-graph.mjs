#!/usr/bin/env node
// --- STORYLINE GRAPH GENERATOR & VALIDATOR ---
// Reads the declarative mission/dialogue data (no city, no state, no DOM), asserts the graph is sound, and writes
// docs/storyline.md with a Mermaid dependency chart, per-dialogue branching charts and a summary table.
//
//   npm run missions:graph          rewrite docs/storyline.md
//   npm run missions:graph:check    fail (exit 1) if invalid or if the checked-in doc is stale
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAP_SIZE } from '../src/config.js';
import { consequenceWorld, tileAt } from '../studio/server/city.js';
import { portraitKeys as portraitKeysOf } from '../studio/server/node-deps.js';
import { HANDLERS } from '../src/sim/missions/handlers/index.js';
import { buildCampaign } from '../src/sim/missions/load.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';
import { renderStoryline } from './lib/storyline.mjs';
import { validateCampaign } from '../src/sim/missions/validate.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// STUDIO_DOCS_FILE / STUDIO_DATA_DIR retarget the check (the Studio e2e suite runs it against its throwaway campaign)
const OUT = process.env.STUDIO_DOCS_FILE || join(ROOT, 'docs', 'storyline.md');
const DATA = process.env.STUDIO_DATA_DIR || join(ROOT, 'src', 'data');
const CHECK = process.argv.includes('--check');

// --- 1. LOAD ---------------------------------------------------------------------------------
// The same JSON the game bundles (src/data/**), read through fs: import.meta.glob only exists under Vite.
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const missionFiles = {};
for (const f of readdirSync(join(DATA, 'missions'))
    .filter((x) => x.endsWith('.json'))
    .sort()) {
    // keyed by *filename*: the validator checks it equals the file's own id
    missionFiles[f.slice(0, -'.json'.length)] = readJson(join(DATA, 'missions', f));
}
const raw = {
    npcs: readJson(join(DATA, 'npcs.json')),
    flags: readJson(join(DATA, 'flags.json')),
    factions: readJson(join(DATA, 'factions.json')),
    world: readJson(join(DATA, 'world.json')),
    favors: readJson(join(DATA, 'favors.json')),
    missions: missionFiles
};

const portraitKeys = await portraitKeysOf(ROOT);

// --- 2. VALIDATE (the same validator the Studio's POST /validate runs) -------------------------
const world = {
    spotIds: SPOT_IDS,
    portraitKeys,
    handlerIds: Object.keys(HANDLERS),
    mapSize: MAP_SIZE,
    tileAt,
    ...consequenceWorld()
};
const issues = validateCampaign(raw, world);
const errors = issues.filter((i) => i.severity === 'error').map((i) => `[${i.code}] ${i.path}: ${i.message}`);
for (const w of issues.filter((i) => i.severity === 'warning')) {
    console.warn(`storyline: warning [${w.code}] ${w.path}: ${w.message}`);
}

if (errors.length) {
    console.error(`storyline: ${errors.length} problem(s)`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
}

const campaign = buildCampaign(raw);

const doc = renderStoryline(campaign);

if (CHECK) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (current !== doc) {
        console.error('storyline: docs/storyline.md is stale — run `npm run missions:graph`');
        process.exit(1);
    }
    console.log(`storyline: ok (${campaign.missions.length} missions, ${campaign.dialogues.length} graphs)`);
} else {
    writeFileSync(OUT, doc);
    console.log(`storyline: wrote ${OUT} (${campaign.missions.length} missions, ${campaign.dialogues.length} graphs)`);
}
