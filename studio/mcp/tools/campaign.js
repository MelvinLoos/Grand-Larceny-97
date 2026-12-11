import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { buildCampaign } from '../../../src/sim/missions/load.js';
import { renderStoryline } from '../../../scripts/lib/storyline.mjs';
import { lineage, orphanRules } from '../consequences.js';
import { overview } from '../digest.js';
import { bucket, fail, missionId, obj, ok } from '../util.js';

const under = (issues, path) => issues.filter((i) => i.path === path || i.path.startsWith(`${path}/`));

export function registerCampaignTools(server, ctx) {
    server.registerTool(
        'get_campaign_overview',
        {
            title: 'Campaign overview',
            description:
                'Digest of every mission: id, title, act, borough, live/draft, giver, trigger, unlock DAG edges (req = must complete, any = one of, chain = auto-chain) and its current error/warning counts and etag. Start here, then get_mission for the one you will edit.',
            inputSchema: z.object({}),
            annotations: { readOnlyHint: true }
        },
        async () => {
            const { raw, etags } = await ctx.store.readAll();
            const ov = overview(raw, etags, await ctx.store.validate(raw));
            for (const m of ov.missions) {
                const l = lineage(raw, raw.missions[m.id]);
                m.consequenceCount = l.activates.length + l.revokes.length;
            }
            return ok({ ...ov, orphanRules: orphanRules(raw) });
        }
    );

    server.registerTool(
        'get_mission',
        {
            title: 'Read a mission',
            description:
                'The full mission JSON exactly as on disk, its etag (pass it back on the next write) and the validation issues under it.',
            inputSchema: z.object({ id: missionId }),
            annotations: { readOnlyHint: true }
        },
        async ({ id }) => {
            const f = await ctx.store.read('mission', id);
            if (!f)
                return fail('not-found', {
                    message: `no mission "${id}"`,
                    hint: 'get_campaign_overview lists the ids'
                });
            const issues = under(await ctx.issuesNow(), `/missions/${id}`);
            const { raw } = await ctx.store.readAll();
            return ok({
                ok: true,
                mission: f.value,
                etag: f.etag,
                issues: bucket(issues),
                // world rules, favors and NPC schedule branches this mission's flags / completion can switch on or off
                consequences: lineage(raw, f.value)
            });
        }
    );

    server.registerTool(
        'validate_campaign',
        {
            title: 'Validate the campaign',
            description:
                'Run the full validator (the one CI and the Studio run, including placement warnings from the real city grid) on the disk state, or on the disk state overlaid with a draft. Never writes. Issues carry JSON-pointer paths.',
            inputSchema: z.object({
                draft: z
                    .object({
                        missions: z
                            .record(z.string(), obj)
                            .optional()
                            .describe('id -> full mission, replaces that mission'),
                        npcs: obj.optional(),
                        flags: obj.optional(),
                        factions: obj.optional()
                    })
                    .optional()
                    .describe('Unsaved content to check as if it were on disk'),
                missionId: missionId.optional().describe('Only issues under this mission'),
                severity: z.enum(['error', 'warning']).optional(),
                limit: z.number().int().min(1).max(500).default(100)
            }),
            annotations: { readOnlyHint: true }
        },
        async ({ draft, missionId: only, severity, limit }) => {
            const { raw } = await ctx.store.readAll();
            const candidate = {
                ...raw,
                ...(draft?.npcs && { npcs: draft.npcs }),
                ...(draft?.flags && { flags: draft.flags }),
                ...(draft?.factions && { factions: draft.factions }),
                missions: { ...raw.missions, ...draft?.missions }
            };
            let issues = await ctx.store.validate(candidate);
            if (only) issues = under(issues, `/missions/${only}`);
            const byCode = {};
            for (const i of issues) byCode[i.code] = (byCode[i.code] ?? 0) + 1;
            const totals = {
                errors: issues.filter((i) => i.severity === 'error').length,
                warnings: issues.filter((i) => i.severity === 'warning').length,
                byCode
            };
            if (severity) issues = issues.filter((i) => i.severity === severity);
            return ok({
                ok: true,
                draft: !!draft,
                totals,
                truncated: issues.length > limit,
                issues: issues
                    .slice(0, limit)
                    .map(({ severity: s, code, path, message }) => ({ severity: s, code, path, message }))
            });
        }
    );

    server.registerTool(
        'sync_storyline_doc',
        {
            title: 'Regenerate docs/storyline.md',
            description:
                'Rewrite docs/storyline.md (Mermaid mission + dialogue graphs) from the data on disk so `npm run missions:graph:check` stays green. check:true only compares and reports ok|stale. Refuses while the campaign has validation errors (CI does too).',
            inputSchema: z.object({ check: z.boolean().default(false) })
        },
        async ({ check }) => {
            const { raw } = await ctx.store.readAll();
            const errors = (await ctx.store.validate(raw)).filter((i) => i.severity === 'error');
            if (errors.length)
                return fail('invalid-campaign', {
                    message: 'fix the validation errors first',
                    issues: bucket(errors.slice(0, 25))
                });
            const doc = renderStoryline(buildCampaign(raw));
            const current = await readFile(ctx.docsFile, 'utf8').catch(() => '');
            const stale = current !== doc;
            if (check) return ok({ ok: true, status: stale ? 'stale' : 'ok', file: ctx.docsFile });
            if (stale) await writeFile(ctx.docsFile, doc);
            return ok({ ok: true, status: 'ok', written: stale, file: ctx.docsFile });
        }
    );
}
