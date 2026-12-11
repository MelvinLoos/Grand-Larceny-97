import { z } from 'zod';
import { committed } from '../context.js';
import { etagArg, fail, graphId, obj } from '../util.js';

// npcs.json / flags.json / factions.json are each one file: a tool reads it, changes one entry and writes it back with the
// etag of the version it read (so a concurrent edit makes the write fail instead of being clobbered).
export async function edit(ctx, { kind, coll, id, value, merge, remove, etag }) {
    const current = await ctx.store.read(kind);
    if (!current) return fail('not-found', { message: `${kind}.json is missing` });
    if (etag && etag !== current.etag)
        return fail('conflict', { etag: current.etag, message: `${kind} changed since you read it` });
    const body = structuredClone(current.value);
    body[coll] ??= {};
    if (remove) {
        if (!(id in body[coll])) return fail('not-found', { message: `no ${coll.slice(0, -1)} "${id}"` });
        delete body[coll][id];
    } else {
        if (value === undefined)
            return fail('missing-argument', { message: `give the ${coll.slice(0, -1)} object, or remove:true` });
        if (merge && !body[coll][id]) return fail('not-found', { message: `merge: no "${id}" to merge into` });
        body[coll][id] = merge ? { ...body[coll][id], ...value } : value;
    }
    const existed = id in current.value[coll];
    return committed(ctx, () => ctx.store.write({ kind, body, ifMatch: current.etag }), {
        [remove ? 'removed' : existed ? 'updated' : 'created']: id
    });
}

export function registerRegistryTools(server, ctx) {
    server.registerTool(
        'upsert_npc',
        {
            title: 'Add, change or remove an NPC',
            description:
                'Write one NPC in npcs.json: { name, role, color, faction, portrait, moods[], voice{f0,f1,vowel[2],gain,every,rate}, defaultLocation (LocationRef|null), schedule[{startHour,endHour,location,activity,when?}] } (a schedule entry with a `when` Condition is a story branch: the first entry whose hours AND condition hold wins, so an NPC can relocate after a mission; entries without `when` must not overlap) }. merge:true shallow-merges into the existing NPC; remove:true deletes it. The delta lists the missions a removal breaks. Read studio://campaign/roster for the existing ones (valid moods, portrait art on disk).',
            inputSchema: z.object({
                id: graphId,
                npc: obj.optional(),
                merge: z.boolean().default(false),
                remove: z.boolean().default(false),
                etag: etagArg
            })
        },
        ({ id, npc, merge, remove, etag }) =>
            edit(ctx, { kind: 'npcs', coll: 'npcs', id, value: npc, merge, remove, etag })
    );
    server.registerTool(
        'upsert_flag',
        {
            title: 'Register or remove a story flag',
            description:
                'Write one entry of flags.json: { type: "number", default, description }. Mission effects and conditions may only use registered keys (an unregistered key is an unknown-flag error). remove:true deletes it; the delta shows what that breaks.',
            inputSchema: z.object({
                key: z
                    .string()
                    .min(1)
                    .max(80)
                    .regex(/^[A-Za-z0-9_.-]+$/),
                flag: obj.optional(),
                merge: z.boolean().default(false),
                remove: z.boolean().default(false),
                etag: etagArg
            })
        },
        ({ key, flag, merge, remove, etag }) =>
            edit(ctx, { kind: 'flags', coll: 'flags', id: key, value: flag, merge, remove, etag })
    );
    server.registerTool(
        'upsert_faction',
        {
            title: 'Add, change or remove a faction',
            description:
                'Write one entry of factions.json: { name, color }. merge:true shallow-merges; remove:true deletes it (the delta shows NPCs that still point at it).',
            inputSchema: z.object({
                id: graphId,
                faction: obj.optional(),
                merge: z.boolean().default(false),
                remove: z.boolean().default(false),
                etag: etagArg
            })
        },
        ({ id, faction, merge, remove, etag }) =>
            edit(ctx, { kind: 'factions', coll: 'factions', id, value: faction, merge, remove, etag })
    );
}
