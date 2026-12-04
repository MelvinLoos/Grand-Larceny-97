#!/usr/bin/env node
// --- STORYLINE GRAPH GENERATOR & VALIDATOR ---
// Reads the declarative mission/dialogue data (no city, no state, no DOM), asserts the graph is sound, and writes
// docs/storyline.md with a Mermaid dependency chart, per-dialogue branching charts and a summary table.
//
//   npm run missions:graph          rewrite docs/storyline.md
//   npm run missions:graph:check    fail (exit 1) if invalid or if the checked-in doc is stale
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTACTS } from '../src/sim/missions/contacts.js';
import { DIALOGUES, MISSIONS } from '../src/sim/missions/data/act1.js';
import { EFFECT_TYPES, MOODS, STAGE_KINDS } from '../src/sim/missions/schema.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'storyline.md');
const CHECK = process.argv.includes('--check');

const errors = [];
const err = (msg) => errors.push(msg);

// --- 1. IDENTITY ---
const missionIds = new Set();
const dialogueIds = new Set();
for (const m of MISSIONS) {
    if (missionIds.has(m.id)) err(`duplicate mission id: ${m.id}`);
    missionIds.add(m.id);
}
for (const d of DIALOGUES) {
    if (dialogueIds.has(d.id)) err(`duplicate dialogue id: ${d.id}`);
    dialogueIds.add(d.id);
}

// --- 2. REQUIRES / UNLOCKS ---
for (const m of MISSIONS) {
    for (const id of [...m.requires.missions, ...m.requires.anyOf]) {
        if (!missionIds.has(id)) err(`${m.id}: requires unknown mission "${id}"`);
    }
    for (const id of m.unlocks) {
        if (!missionIds.has(id)) err(`${m.id}: unlocks unknown mission "${id}"`);
        else {
            const other = MISSIONS.find((x) => x.id === id);
            const back = [...other.requires.missions, ...other.requires.anyOf];
            if (!back.includes(m.id)) err(`${m.id}: unlocks ${id} but ${id} does not require it (asymmetric edge)`);
        }
    }
    if (m.trigger.kind === 'auto-chain' && !missionIds.has(m.trigger.after)) {
        err(`${m.id}: auto-chain after unknown mission "${m.trigger.after}"`);
    }
    if (m.trigger.kind === 'auto-chain' && ![...m.requires.missions, ...m.requires.anyOf].includes(m.trigger.after)) {
        err(`${m.id}: auto-chain after "${m.trigger.after}" is not listed in requires`);
    }
    if (m.trigger.spot && !SPOT_IDS.includes(m.trigger.spot))
        err(`${m.id}: trigger spot "${m.trigger.spot}" is unknown`);
    if (!CONTACTS[m.giver]) err(`${m.id}: giver "${m.giver}" is not a known contact`);
    if (m.briefing && !dialogueIds.has(m.briefing)) err(`${m.id}: briefing "${m.briefing}" is not a known graph`);
    if (m.retry.intro && !dialogueIds.has(m.retry.intro)) err(`${m.id}: retry intro "${m.retry.intro}" is not a graph`);
    if (!m.stages.length) err(`${m.id}: has no stages`);
}

// requires must be a DAG (no mutually dependent pair / longer cycle)
const state = new Map();
function visit(id, stack) {
    const s = state.get(id);
    if (s === 1) {
        err(`requires cycle: ${[...stack, id].join(' -> ')}`);
        return;
    }
    if (s === 2) return;
    state.set(id, 1);
    const m = MISSIONS.find((x) => x.id === id);
    if (m) for (const dep of [...m.requires.missions, ...m.requires.anyOf]) visit(dep, [...stack, id]);
    state.set(id, 2);
}
for (const m of MISSIONS) visit(m.id, []);

// --- 3. STAGES ---
for (const m of MISSIONS) {
    for (const [i, s] of m.stages.entries()) {
        if (!STAGE_KINDS.includes(s.kind)) err(`${m.id} stage ${i}: unknown kind "${s.kind}"`);
        for (const key of ['spot', 'dropSpot', 'truckSpot', 'targetSpot']) {
            if (s[key] && !SPOT_IDS.includes(s[key])) err(`${m.id} stage ${i}: ${key} "${s[key]}" is unknown`);
        }
        for (const spawn of [s.spawn, s.spawn?.truck, s.spawn?.target]) {
            if (spawn && spawn.spot && !SPOT_IDS.includes(spawn.spot)) {
                err(`${m.id} stage ${i}: spawn spot "${spawn.spot}" is unknown`);
            }
        }
        for (const e of [...(s.onStart || []), ...(s.effects || [])]) {
            if (e.type && !EFFECT_TYPES.includes(e.type)) err(`${m.id} stage ${i}: unknown effect "${e.type}"`);
        }
        if (s.graph && !dialogueIds.has(s.graph))
            err(`${m.id} stage ${i}: talk graph "${s.graph}" is not a known graph`);
    }
}

// --- 4. DIALOGUE GRAPHS ---
for (const d of DIALOGUES) {
    const nodes = Object.keys(d.nodes);
    if (!nodes.length) err(`${d.id}: empty graph`);
    if (!d.nodes[d.entry]) err(`${d.id}: entry "${d.entry}" is not a node`);
    for (const [id, node] of Object.entries(d.nodes)) {
        if (!CONTACTS[node.speaker]) err(`${d.id}/${id}: speaker "${node.speaker}" is not a contact`);
        if (node.mood && !MOODS.includes(node.mood)) err(`${d.id}/${id}: mood "${node.mood}" is invalid`);
        if (node.choices.length > 4) err(`${d.id}/${id}: ${node.choices.length} choices (max 4)`);
        for (const c of node.choices) {
            const target = c.goto ?? c.next ?? node.next;
            if (target && !d.nodes[target]) err(`${d.id}/${id}: choice "${c.id}" points at unknown node "${target}"`);
            for (const e of c.effects || []) {
                if (!EFFECT_TYPES.includes(e.type))
                    err(`${d.id}/${id}: choice "${c.id}" effect "${e.type}" is unknown`);
            }
            if (e0(c)) err(`${d.id}/${id}: choice "${c.id}" has no label`);
        }
        if (node.next && !d.nodes[node.next]) err(`${d.id}/${id}: next points at unknown node "${node.next}"`);
        for (const e of node.effects || []) {
            if (!EFFECT_TYPES.includes(e.type)) err(`${d.id}/${id}: effect "${e.type}" is unknown`);
        }
        if (!node.lines.length && !node.choices.length) err(`${d.id}/${id}: no lines and no choices`);
    }
    // every node must be reachable from the entry
    const seen = new Set();
    const walk = (id) => {
        if (!id || seen.has(id) || !d.nodes[id]) return;
        seen.add(id);
        const n = d.nodes[id];
        if (n.next) walk(n.next);
        for (const c of n.choices) walk(c.goto ?? c.next ?? n.next);
    };
    walk(d.entry);
    for (const id of nodes) if (!seen.has(id)) err(`${d.id}/${id}: unreachable from "${d.entry}"`);
}
function e0(c) {
    return !c.label || typeof c.label !== 'string';
}

// --- 5. RENDER ---------------------------------------------------------------------------
const safeId = (s) => s.replace(/[^A-Za-z0-9_]/g, '_');
const esc = (s) => String(s).replace(/"/g, "'");
const contactName = (id) => CONTACTS[id]?.name ?? id;

function missionChart() {
    const out = ['```mermaid', 'flowchart TD'];
    for (const m of MISSIONS) {
        out.push(`    ${safeId(m.id)}["${esc(m.id)} · ${esc(m.title)}"]`);
    }
    for (const m of MISSIONS) {
        for (const id of m.requires.missions) out.push(`    ${safeId(id)} --> ${safeId(m.id)}`);
        for (const id of m.requires.anyOf) out.push(`    ${safeId(id)} -.->|any of| ${safeId(m.id)}`);
        if (m.trigger.kind === 'auto-chain') {
            out.push(`    ${safeId(m.trigger.after)} ==>|auto-chain| ${safeId(m.id)}`);
        }
        for (const [k, v] of Object.entries(m.requires.flags)) {
            out.push(`    ${safeId(m.id)} -.- ${safeId(`flag_${k}_${v}`)}["flag ${esc(k)}=${v}"]`);
        }
        for (const k of Object.keys(m.requires.notFlags)) {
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
                const target = c.goto ?? c.next ?? node.next;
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
        '| Mission | Act | Giver | Trigger | Stages | Reward | Requires |',
        '| --- | --- | --- | --- | --- | --- | --- |'
    ];
    for (const m of MISSIONS) {
        const trigger = m.trigger.spot
            ? `${m.trigger.kind} · ${m.trigger.spot}`
            : `${m.trigger.kind} · ${m.trigger.after}`;
        const stages = m.stages.map((s) => s.kind).join(' → ');
        const reqs = [...m.requires.missions, ...m.requires.anyOf.map((x) => `any:${x}`)].join(', ') || '—';
        out.push(
            `| \`${m.id}\` ${m.title} | ${m.act} | ${contactName(m.giver)} | ${trigger} | ${stages} | $${m.rewards.cash.toLocaleString('en-US')} | ${reqs} |`
        );
    }
    return out;
}

const doc = [
    '# Storyline — missions, dialogue & branching',
    '',
    '<!-- GENERATED by `npm run missions:graph` (scripts/missions-graph.mjs). Do not edit by hand. -->',
    '',
    `Sources: \`src/sim/missions/data/*.js\` — ${MISSIONS.length} missions, ${DIALOGUES.length} dialogue graphs.`,
    '',
    '## Mission dependency graph',
    '',
    'Solid arrow = `requires.missions`, dashed = `requires.anyOf` (faction branch), thick = auto-chain trigger,',
    'dotted = flag gate. `unlocks` is validated to be the exact inverse of `requires`.',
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

if (errors.length) {
    console.error(`storyline: ${errors.length} problem(s)`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
}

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
