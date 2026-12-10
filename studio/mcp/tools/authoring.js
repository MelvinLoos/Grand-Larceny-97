import { z } from 'zod';
import {
    layoutDialogueMissing,
    layoutMacroMissing,
    layoutMissionMissing,
    layoutStepsMissing
} from '../../shared/layout.js';
import { committed, storeFailure } from '../context.js';
import { applyOps } from '../patch.js';
import { etagArg, fail, graphId, missionId, obj, ok } from '../util.js';

const OP = [
    z.object({
        op: z.literal('set_fields'),
        fields: obj.describe(
            'top-level mission keys (title, act, borough, status, giverId, unlockConditions, startTrigger, briefing, retryIntro, rewards)'
        )
    }),
    z.object({
        op: z.literal('upsert_step'),
        id: graphId,
        step: obj,
        merge: z.boolean().default(false).describe('true: shallow-merge into the existing step')
    }),
    z.object({ op: z.literal('remove_step'), id: graphId }),
    z.object({ op: z.literal('rename_step'), from: graphId, to: graphId }),
    z.object({ op: z.literal('set_entry'), entry: z.union([graphId, z.array(obj), z.null()]) }),
    z.object({
        op: z.literal('connect'),
        from: z.union([graphId, z.literal('ENTRY')]),
        to: graphId,
        when: obj.optional().describe('a Condition for a conditional edge')
    }),
    z.object({
        op: z.literal('disconnect'),
        from: z.union([graphId, z.literal('ENTRY')]),
        to: graphId.optional(),
        index: z.number().int().min(0).optional()
    }),
    z.object({ op: z.literal('upsert_dialogue'), key: graphId, dialogue: obj }),
    z.object({ op: z.literal('remove_dialogue'), key: graphId }),
    z.object({
        op: z.literal('upsert_dialogue_node'),
        key: graphId,
        nodeId: graphId,
        node: obj,
        merge: z.boolean().default(false)
    }),
    z.object({ op: z.literal('remove_dialogue_node'), key: graphId, nodeId: graphId }),
    z.object({ op: z.literal('delete_mission') })
];

export function registerAuthoringTools(server, ctx) {
    server.registerTool(
        'upsert_mission',
        {
            title: 'Create or replace a whole mission',
            description:
                "Write one complete mission file. A new id creates it; an existing id REPLACES it and then needs the etag from get_mission (so a human's unsaved-then-saved edit is never silently overwritten). Steps, dialogue nodes and the ENTRY node without ui:{x,y} are auto-laid-out next to the positioned ones. Writes canonical Prettier JSON and returns the validation issues for this file plus what the write changed elsewhere (delta) so you can fix and resend in one turn. Structural errors are rejected and nothing is written; everything else saves as a draft. Prefer patch_mission_graph for a small change.",
            inputSchema: z.object({
                mission: obj.describe('the full mission (see studio://schema for the shape and a template)'),
                etag: etagArg,
                layout: z.enum(['missing', 'none']).default('missing')
            })
        },
        async ({ mission, etag, layout }) => {
            const id = mission.id;
            if (typeof id !== 'string' || !missionId.safeParse(id).success)
                return fail('bad-id', { message: 'mission.id must be a lowercase id like "act2.new_job"' });
            const current = await ctx.store.read('mission', id);
            if (current && !etag) {
                return fail('etag-required', {
                    etag: current.etag,
                    message: `"${id}" exists: pass the etag from get_mission to replace it, or use patch_mission_graph`
                });
            }
            const body = structuredClone(mission);
            const positioned = layout === 'missing' ? layoutMissionMissing(body) : [];
            return committed(
                ctx,
                () => ctx.store.write({ kind: 'mission', id, body, ifMatch: etag, create: !current }),
                { created: !current, positioned }
            );
        }
    );

    server.registerTool(
        'patch_mission_graph',
        {
            title: 'Edit a mission with small operations',
            description:
                'Apply ops in order to the CURRENT mission file, then write once; if any op fails nothing is written ({error:"op-failed", index}). Ops: set_fields, upsert_step{id,step,merge?}, remove_step (rewires edges), rename_step, set_entry, connect{from,to,when?}, disconnect{from,to|index}, upsert_dialogue, remove_dialogue, upsert_dialogue_node{key,nodeId,node,merge?}, remove_dialogue_node, delete_mission (alone; needs etag). Nodes left without ui are auto-positioned next to their neighbours and returned in `positioned`. Optional etag pins the version you read. Returns this file\'s issues and the campaign delta.',
            inputSchema: z.object({
                missionId,
                etag: etagArg,
                ops: z.array(z.discriminatedUnion('op', OP)).min(1).max(100)
            })
        },
        async ({ missionId: id, etag, ops }) => {
            const current = await ctx.store.read('mission', id);
            if (!current) return fail('not-found', { message: `no mission "${id}"` });
            if (etag && etag !== current.etag)
                return storeFailure({ status: 409, error: 'conflict', etag: current.etag });
            if (ops.some((o) => o.op === 'delete_mission')) {
                if (ops.length > 1) return fail('op-failed', { message: 'delete_mission must be the only op' });
                if (!etag)
                    return fail('etag-required', { etag: current.etag, message: 'deleting a mission needs the etag' });
                return committed(
                    ctx,
                    async () => {
                        const r = await ctx.store.remove(id, etag);
                        return r.ok ? { ok: true, issues: [] } : r;
                    },
                    { deleted: id }
                );
            }
            const body = structuredClone(current.value);
            const failed = applyOps(body, ops);
            if (failed) return fail('op-failed', failed);
            const positioned = layoutMissionMissing(body);
            // the ETag of the version we just read: the write is refused if anything else touched the file meanwhile
            return committed(ctx, () => ctx.store.write({ kind: 'mission', id, body, ifMatch: current.etag }), {
                positioned
            });
        }
    );

    server.registerTool(
        'auto_layout_graph',
        {
            title: 'Re-run the Dagre layout',
            description:
                'Arrange a mission\'s step DAG (target:"steps"), one dialogue tree (target:"dialogue" + dialogueKey) or the macro campaign view (target:"campaign", writes mission.ui into every mission). mode:"missing" only places nodes without ui and never moves positioned ones; "all" re-lays everything out.',
            inputSchema: z.object({
                target: z.enum(['steps', 'dialogue', 'campaign']),
                missionId: missionId.optional(),
                dialogueKey: graphId.optional(),
                mode: z.enum(['missing', 'all']).default('missing')
            })
        },
        async ({ target, missionId: id, dialogueKey, mode }) => {
            const all = mode === 'all';
            if (target === 'campaign') {
                const { raw, etags } = await ctx.store.readAll();
                const missions = Object.values(raw.missions);
                const placed = layoutMacroMissing(missions, { all });
                const files = {};
                for (const [mid, pos] of Object.entries(placed)) {
                    const body = structuredClone(raw.missions[mid]);
                    body.ui = pos;
                    const r = await ctx.store.write({ kind: 'mission', id: mid, body, ifMatch: etags.missions[mid] });
                    files[mid] = r.ok ? { etag: r.etag } : { error: r.error, etag: r.etag };
                }
                return ok({ ok: true, target, placed: Object.keys(placed).length, files });
            }
            if (!id) return fail('missing-argument', { message: 'missionId is required for steps / dialogue' });
            const current = await ctx.store.read('mission', id);
            if (!current) return fail('not-found', { message: `no mission "${id}"` });
            const body = structuredClone(current.value);
            let positioned;
            if (target === 'steps') positioned = layoutStepsMissing(body, { all });
            else {
                if (!dialogueKey || !body.dialogues?.[dialogueKey])
                    return fail('not-found', {
                        message: `no dialogue "${dialogueKey}" in ${id}`,
                        dialogues: Object.keys(body.dialogues ?? {})
                    });
                positioned = layoutDialogueMissing(body, dialogueKey, { all });
            }
            return committed(ctx, () => ctx.store.write({ kind: 'mission', id, body, ifMatch: current.etag }), {
                positioned
            });
        }
    );
}
