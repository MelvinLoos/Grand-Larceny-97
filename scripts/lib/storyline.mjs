import { unlockSummary } from '../../src/sim/missions/conditions.js';
import { stepOrder } from '../../src/sim/missions/load.js';

// Renders docs/storyline.md (Mermaid) from a built campaign (`buildCampaign(raw)`). Pure: shared by
// scripts/missions-graph.mjs (CI) and the Mission Studio MCP server's `sync_storyline_doc`, so both write the same bytes.
export function renderStoryline(campaign) {
    const MISSIONS = campaign.missions;
    const DIALOGUES = campaign.dialogues;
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

    const stepLabel = (s) => (s.type === 'cutscene' ? `cutscene (${s.durationSec}s)` : s.type);

    /** One row per cutscene step: how long, what it shows, where it hands the wheel back. Empty (so the doc is unchanged) without any. */
    function cutscenes() {
        const rows = [];
        for (const m of MISSIONS) {
            for (const id of stepOrder(m)) {
                const s = m.steps.nodes[id];
                if (s.type !== 'cutscene') continue;
                const by = {};
                for (const b of s.beats) by[b.type] = (by[b.type] ?? 0) + 1;
                const beats = Object.entries(by)
                    .map(([t, n]) => `${n} ${t}`)
                    .join(', ');
                const h = s.handoff;
                const hand = [
                    h.player ? `seats player in \`${h.player}\`${h.rolling ? ' (rolling)' : ''}` : 'no seat change',
                    ...h.effects.map((e) => e.type)
                ].join(', ');
                const next = typeof s.next === 'string' ? s.next : s.next ? 'branches' : 'END';
                rows.push(
                    `| \`${m.id}\` · \`${id}\` | ${s.durationSec}s | ${s.camera.length} | ${beats || '—'} | ${hand} | retry tail ${h.retry.tailSec}s → ${next} |`
                );
            }
        }
        return rows.length
            ? [
                  '',
                  '## Cutscenes',
                  '',
                  '| Step | Length | Camera keys | Beats | Hand-off | Retry → next |',
                  '| --- | --- | --- | --- | --- | --- |',
                  ...rows
              ]
            : [];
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
                .map((id) => stepLabel(m.steps.nodes[id]))
                .join(' → ');
            const u = unlockSummary(m.unlockConditions);
            const reqs = [...u.requires, ...u.anyOf.map((x) => `any:${x}`)].join(', ') || '—';
            out.push(
                `| \`${m.id}\` ${m.title} | ${m.act} | ${contactName(m.giverId)} | ${t.type} · ${at} | ${steps} | $${m.rewards.cash.toLocaleString('en-US')} | ${reqs} |`
            );
        }
        return out;
    }

    return [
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
        ...cutscenes(),
        ''
    ].join('\n');
}
