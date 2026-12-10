import { z } from 'zod';
import { MAX_CHOICES } from '../../src/sim/missions/validate.js';
import { footprint, overview } from './digest.js';
import { BOROUGHS } from './map.js';
import { readRoster, readSchema } from './resources.js';

const msg = (text) => ({ messages: [{ role: 'user', content: { type: 'text', text } }] });
const j = (v) => JSON.stringify(v);
const hours = (c, out = []) => {
    if (!c || typeof c !== 'object') return out;
    if (c.type === 'time_window') out.push([c.startHour, c.endHour]);
    for (const k of ['of', 'cond']) for (const x of [].concat(c[k] ?? [])) hours(x, out);
    return out;
};

export function registerPrompts(server, ctx) {
    server.registerPrompt(
        'pitch_new_mission',
        {
            title: 'Pitch a grounded new mission',
            description:
                'Brainstorm a mission that uses neglected boroughs and landmarks, an existing contact and the current flags.',
            argsSchema: z.object({
                act: z.string().optional(),
                borough: z.enum(BOROUGHS).optional(),
                giverId: z.string().optional()
            })
        },
        async ({ act, borough, giverId }) => {
            const { raw, etags } = await ctx.store.readAll();
            const issues = await ctx.store.validate(raw);
            const fp = footprint(raw);
            const roster = await readRoster(ctx);
            const ov = overview(raw, etags, issues);
            const giver = giverId ? roster.npcs.filter((n) => n.id === giverId) : roster.npcs;
            return msg(
                `Pitch ONE new mission${act ? ` for act ${act}` : ''}${borough ? ` in ${borough}` : ''}${giverId ? ` given by ${giverId}` : ''} for Grand Larceny '97, then (once I agree) build it as a draft.\n\n` +
                    `Underused ground (steps per borough): ${j(Object.fromEntries(Object.entries(fp.byBorough).map(([b, v]) => [b, v.steps + v.spawns + v.triggers])))}\n` +
                    `Landmarks no mission uses${borough ? ` in ${borough}` : ''}: ${j(fp.unusedSpots.filter((s) => !borough || s.borough === borough).slice(0, 14))}\n` +
                    `Dead zones: ${j(fp.deadZones.slice(0, 4))}\n` +
                    `Contacts: ${j(giver.map((n) => ({ id: n.id, name: n.name, role: n.role, faction: n.faction })))}\n` +
                    `Registered flags: ${j(Object.keys(roster.flags))}\n` +
                    `Existing missions: ${j(ov.missions.map((m) => ({ id: m.id, title: m.title, act: m.act, borough: m.borough, giverId: m.giverId, requires: m.requires })))}\n\n` +
                    `Pitch: title, giver, borough + 2-4 landmarks, the beat-by-beat steps (archetypes from studio://schema), the choice or consequence that sets a flag, and what unlocks it. Ground every place in the list above; verify tiles with query_city_map, then create it with upsert_mission as status "draft" and fix whatever the returned issues say.`
            );
        }
    );

    server.registerPrompt(
        'author_dialogue_scene',
        {
            title: 'Write a dialogue scene',
            description:
                "Write or revise one dialogue graph with the speaker's profile, valid moods, registered flags and the choice cap in front of you.",
            argsSchema: z.object({ missionId: z.string(), speakerId: z.string(), dialogueKey: z.string().optional() })
        },
        async ({ missionId, speakerId, dialogueKey }) => {
            const roster = await readRoster(ctx);
            const speaker = roster.npcs.find((n) => n.id === speakerId);
            if (!speaker) throw new Error(`no NPC "${speakerId}": ${roster.npcs.map((n) => n.id).join(', ')}`);
            const m = (await ctx.store.read('mission', missionId))?.value;
            if (!m) throw new Error(`no mission "${missionId}"`);
            const schema = await readSchema(ctx);
            return msg(
                `Write${dialogueKey ? ` (or revise) the dialogue "${dialogueKey}"` : ' a new dialogue'} in mission ${missionId} ("${m.title}") with ${speaker.name} as the main speaker.\n\n` +
                    `Speaker: ${j(speaker)}\n` +
                    `Use only these moods (a mood without portrait art falls back to a procedural bust): ${j(speaker.moods)}; art on disk: ${j(speaker.portraitMoodsOnDisk)}\n` +
                    `HARD RULE: at most ${MAX_CHOICES} choices per node. Modes: "modal" pauses the game, "comms" never does.\n` +
                    `Registered flags (a choice's effects may only set these): ${j(Object.keys(roster.flags))}\n` +
                    `Existing dialogues in this mission: ${j(Object.keys(m.dialogues ?? {}))}. Its steps: ${j(Object.keys(m.steps?.nodes ?? {}))}\n` +
                    `Shape of a dialogue (real example): ${j(schema.examples.dialogue)}\n` +
                    `Effect types: ${j(Object.keys(schema.effectTypes))}\n\n` +
                    `Apply it with patch_mission_graph (upsert_dialogue / upsert_dialogue_node); nodes without ui are auto-laid-out. Read the returned issues and fix them before you reply. Keep each line short and in the speaker's voice.`
            );
        }
    );

    server.registerPrompt(
        'audit_campaign',
        {
            title: 'Audit the campaign',
            description:
                'Review unlock bottlenecks, borough balance, time-of-day usage and validation warnings, with fixes.',
            argsSchema: z.object({})
        },
        async () => {
            const { raw, etags } = await ctx.store.readAll();
            const issues = await ctx.store.validate(raw);
            const ov = overview(raw, etags, issues);
            const fp = footprint(raw);
            const gates = {};
            for (const m of ov.missions) for (const id of [...m.requires, ...m.anyOf]) (gates[id] ??= []).push(m.id);
            const hist = Array(24).fill(0);
            for (const m of Object.values(raw.missions)) {
                for (const [s, e] of hours(m.unlockConditions))
                    for (let h = 0; h < 24; h++) if (s === e || (s < e ? h >= s && h < e : h >= s || h < e)) hist[h]++;
            }
            const warnings = {};
            for (const i of issues) (warnings[`${i.severity}:${i.code}`] ??= []).push(i.path);
            return msg(
                `Audit this campaign and propose concrete fixes (as tool calls I can approve).\n\n` +
                    `Missions + unlock edges: ${j(ov.missions.map((m) => ({ id: m.id, act: m.act, status: m.status, borough: m.borough, requires: m.requires, anyOf: m.anyOf, flags: m.flags, errors: m.errors, warnings: m.warnings })))}\n` +
                    `Unlock bottlenecks (missions gating others): ${j(Object.fromEntries(Object.entries(gates).map(([k, v]) => [k, v])))}\n` +
                    `Borough balance: ${j(fp.byBorough)}\nUnused landmarks: ${j(fp.unusedSpots.length)} of them; dead zones: ${j(fp.deadZones.slice(0, 5))}\n` +
                    `Missions open by hour (time_window gates, 0-23): ${j(hist)}\n` +
                    `Validation issues grouped by code: ${j(warnings)}\n` +
                    `Draft vs live: ${j({ live: ov.totals.live, draft: ov.totals.missions - ov.totals.live })}\n\n` +
                    `Cover: (1) chains where one mission blocks everything after it, (2) boroughs / hours with nothing to do, (3) every warning above and how to clear it, (4) flags set but never read or read but never set. Do not edit anything until I choose.`
            );
        }
    );
}
