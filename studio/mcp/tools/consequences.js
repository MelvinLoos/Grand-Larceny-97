import { z } from 'zod';
import { WORLD_COLLECTIONS } from '../../../src/sim/consequences/schema.js';
import { simulate } from '../consequences.js';
import { etagArg, hour, obj, ok } from '../util.js';
import { edit } from './registries.js';

const ruleId = z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9._-]*$/);

export function registerConsequenceTools(server, ctx) {
    server.registerTool(
        'simulate_world_state',
        {
            title: 'What does the world look like in this story state?',
            description:
                'Read-only. Given story flags, completed missions, respect, money and an hour, returns every active patch (crater / rubble alley), gate (closed / open / hostile), checkpoint, compromised service (trap, extort, seized, burned, supply, sting), borough modifier, where every NPC stands (and whether that is a story branch), and which Rolodex favors are unlocked, revoked or locked. Uses the same evaluator as the game.',
            inputSchema: z.object({
                flags: z.record(z.string(), z.number()).optional(),
                completedMissions: z.array(z.string()).optional(),
                respect: z.record(z.string(), z.number()).optional(),
                money: z.number().optional(),
                hour: hour.optional()
            }),
            annotations: { readOnlyHint: true }
        },
        async (a) => ok(await simulate(ctx, a))
    );

    server.registerTool(
        'upsert_world_patch',
        {
            title: 'Add, change or remove a building scar / cut-through',
            description:
                'Write one entry of world.json `patches`: { label, when (story-only Condition), rect {x0,y0,x1,y1}, mode: crater | rubble_alley | construction | restored, decals? }. Check the rect first with query_city_map op:"check_patch_rect". merge:true shallow-merges; remove:true deletes. Returns { issues, delta } like every write.',
            inputSchema: z.object({
                id: ruleId,
                patch: obj.optional(),
                merge: z.boolean().default(false),
                remove: z.boolean().default(false),
                etag: etagArg
            })
        },
        ({ id, patch, merge, remove, etag }) =>
            edit(ctx, { kind: 'world', coll: 'patches', id, value: patch, merge, remove, etag })
    );

    server.registerTool(
        'upsert_world_rule',
        {
            title: 'Add, change or remove a borough rule, service rule, gate or checkpoint',
            description: `Write one entry of world.json. collection: ${WORLD_COLLECTIONS.filter((c) => c !== 'patches').join(' | ')} (patches have their own tool). Shapes are in studio://schema (consequences). Target service ids come from studio://world/consequences. merge:true shallow-merges; remove:true deletes.`,
            inputSchema: z.object({
                collection: z.enum(['boroughRules', 'serviceRules', 'gates', 'checkpoints']),
                id: ruleId,
                rule: obj.optional(),
                merge: z.boolean().default(false),
                remove: z.boolean().default(false),
                etag: etagArg
            })
        },
        ({ collection, id, rule, merge, remove, etag }) =>
            edit(ctx, { kind: 'world', coll: collection, id, value: rule, merge, remove, etag })
    );

    server.registerTool(
        'upsert_favor',
        {
            title: 'Add, change or remove a payphone Rolodex favor',
            description:
                'Write one entry of favors.json: { title, contactId, description, unlockWhen, revokedWhen?, cost, cooldownSec, phones?, action: lift_bridge | drop_clean_car | clear_apb | bribe_dispatch, onRevokedPassive? (hostile_bridge_lift) }. merge:true shallow-merges; remove:true deletes.',
            inputSchema: z.object({
                id: ruleId,
                favor: obj.optional(),
                merge: z.boolean().default(false),
                remove: z.boolean().default(false),
                etag: etagArg
            })
        },
        ({ id, favor, merge, remove, etag }) =>
            edit(ctx, { kind: 'favors', coll: 'favors', id, value: favor, merge, remove, etag })
    );
}
