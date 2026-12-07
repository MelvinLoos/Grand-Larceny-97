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
import { unlockSummary } from '../src/sim/missions/conditions.js';
import { HANDLERS } from '../src/sim/missions/handlers/index.js';
import { buildCampaign, stepOrder } from '../src/sim/missions/load.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';
import { validateCampaign } from '../src/sim/missions/validate.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'storyline.md');
const DATA = join(ROOT, 'src', 'data');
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
    missions: missionFiles
};

// Portrait art on disk: `<key>__<mood>.png` -> { key: [moods] }
const portraitKeys = {};
for (const f of readdirSync(join(ROOT, 'src', 'assets', 'sprites', 'portraits'))) {
    const m = /^(.+)__([a-z]+)\.png$/.exec(f);
    if (m) (portraitKeys[m[1]] ??= []).push(m[2]);
}

// --- 2. VALIDATE (the same validator the Studio's POST /validate runs) -------------------------
const world = { spotIds: SPOT_IDS, portraitKeys, handlerIds: Object.keys(HANDLERS), mapSize: MAP_SIZE };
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
const MISSIONS = campaign.missions;
const DIALOGUES = campaign.dialogues;

// --- 5. RENDER ---------------------------------------------------------------------------
const safeId = (s) => s.replace(/[^A-Za-z0-9_]/g, '_');
const esc = (s) => String(s).replace(/"/g, "'");
const contactName = (id) => campaign.npcs[id]?.name ?? id;

function missionChart() {
    const out = ['```mermaid', 'flowchart TD'];
    for (const m of MISSIONS) {
        out.push(`    ${safeId(m.id)}["${esc(m.id)} · ${esc(m.title)}"]`);
    }
    for (const m of MISSIONS) {
        const u = unlockSummary(m.unlockConditions);
        for (const id of u.requires) out.push(`    ${safeId(id)} --> ${safeId(m.id)}`);
        for (const id of u.anyOf) out.push(`    ${safeId(id)} -.->|any of| ${safeId(m.id)}`);
        if (m.startTrigger.type === 'auto_chain') {
            out.push(`    ${safeId(m.startTrigger.after)} ==>|auto-chain| ${safeId(m.id)}`);
        }
        for (const { key, equals } of u.flags) {
            const label = equals === undefined ? `flag ${esc(key)}` : `flag ${esc(key)}=${equals}`;
            out.push(`    ${safeId(m.id)} -.- ${safeId(`flag_${key}_${equals}`)}["${label}"]`);
        }
        for (const k of u.notFlags) {
            out.push(`    ${safeId(m.id)} -.- ${safeId(`notflag_${k}`)}["flag ${esc(k)} unset"]`);
        }
    }
    out.push('```');
    return out;
}

function dialogueCharts() {
    const out = [];
    for (const d of DIALOGUES) {
        out.push(
            `### \`${d.id}\` (${d.mode})`,
            '',
            '```mermaid',
            'flowchart LR',
            `    subgraph ${safeId(d.id)}[${esc(d.id)}]`
        );
        for (const [id, node] of Object.entries(d.nodes)) {
            const lines = node.lines.length
                ? `${node.lines.length} line${node.lines.length > 1 ? 's' : ''}`
                : 'no lines';
            out.push(
                `        ${safeId(d.id)}_${safeId(id)}["${esc(id)} · ${esc(contactName(node.speaker))} · ${lines}"]`
            );
        }
        for (const [id, node] of Object.entries(d.nodes)) {
            for (const c of node.choices) {
                const target = c.next ?? node.next;
                if (target)
                    out.push(
                        `        ${safeId(d.id)}_${safeId(id)} -->|"${esc(c.label)}"| ${safeId(d.id)}_${safeId(target)}`
                    );
            }
            if (node.next && !node.choices.length) {
                out.push(`        ${safeId(d.id)}_${safeId(id)} --> ${safeId(d.id)}_${safeId(node.next)}`);
            }
            if (node.completes) out.push(`        ${safeId(d.id)}_${safeId(id)}:::done`);
        }
        out.push('        classDef done fill:#ffd400,color:#14130f,stroke:#14130f', '    end', '```', '');
    }
    return out;
}

function summary() {
    const out = [
        '| Mission | Act | Giver | Trigger | Steps | Reward | Requires |',
        '| --- | --- | --- | --- | --- | --- | --- |'
    ];
    for (const m of MISSIONS) {
        const t = m.startTrigger;
        const at = t.type === 'auto_chain' ? t.after : (t.at?.id ?? t.npcId);
        const steps = stepOrder(m)
            .map((id) => m.steps.nodes[id].type)
            .join(' → ');
        const u = unlockSummary(m.unlockConditions);
        const reqs = [...u.requires, ...u.anyOf.map((x) => `any:${x}`)].join(', ') || '—';
        out.push(
            `| \`${m.id}\` ${m.title} | ${m.act} | ${contactName(m.giverId)} | ${t.type} · ${at} | ${steps} | $${m.rewards.cash.toLocaleString('en-US')} | ${reqs} |`
        );
    }
    return out;
}

const doc = [
    '# Storyline — missions, dialogue & branching',
    '',
    '<!-- GENERATED by `npm run missions:graph` (scripts/missions-graph.mjs). Do not edit by hand. -->',
    '',
    `Sources: \`src/data/missions/*.json\` — ${MISSIONS.length} missions, ${DIALOGUES.length} dialogue graphs.`,
    '',
    '## Mission dependency graph',
    '',
    'Solid arrow = required mission (`unlockConditions`), dashed = `any` of (faction branch), thick = auto-chain trigger,',
    "dotted = flag gate. Derived from each mission's `unlockConditions`; there is no separate `unlocks` list.",
    '',
    ...missionChart(),
    '',
    '## Dialogue graphs',
    '',
    ...dialogueCharts(),
    '## Mission summary',
    '',
    ...summary(),
    ''
].join('\n');

if (CHECK) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (current !== doc) {
        console.error('storyline: docs/storyline.md is stale — run `npm run missions:graph`');
        process.exit(1);
    }
    console.log(`storyline: ok (${MISSIONS.length} missions, ${DIALOGUES.length} graphs)`);
} else {
    writeFileSync(OUT, doc);
    console.log(`storyline: wrote ${OUT} (${MISSIONS.length} missions, ${DIALOGUES.length} graphs)`);
}
