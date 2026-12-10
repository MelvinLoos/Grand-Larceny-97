import { z } from 'zod';
import { MAP_SIZE } from '../../../src/config.js';
import { footprint } from '../digest.js';
import { BOROUGHS, rect, snap, spots, tileInfo } from '../map.js';
import { hour, ok, tile } from '../util.js';
import { fail } from '../util.js';

const borough = z.enum(BOROUGHS);
const KINDS = ['payphone', 'hub', 'flavor', 'safehouse', 'garage', 'mission'];

export function registerMapTools(server, ctx) {
    server.registerTool(
        'query_city_map',
        {
            title: 'Query the 96x96 city',
            description: `Look at the real map before placing anything. op:"landmarks" {borough?, kind?} lists named spots; "tile" {tx,ty} says what one tile is (terrain, walkable, drivable, road, highway, borough); "rect" {x0,y0,x1,y1} (max 24x24) draws it in ASCII; "snap" {tx,ty,mode} moves a rough coordinate to the nearest valid tile and returns a ready LocationRef: mode "walk" = anywhere a person can stand, "drive" = anywhere the player can park a car (alleys, lots, bays), "road" = an active AI traffic lane. Tiles are 0..${MAP_SIZE - 1}.`,
            inputSchema: z.discriminatedUnion('op', [
                z.object({ op: z.literal('landmarks'), borough: borough.optional(), kind: z.enum(KINDS).optional() }),
                z.object({ op: z.literal('tile'), tx: tile, ty: tile }),
                z.object({ op: z.literal('rect'), x0: tile, y0: tile, x1: tile, y1: tile }),
                z.object({
                    op: z.literal('snap'),
                    tx: tile,
                    ty: tile,
                    mode: z.enum(['walk', 'drive', 'road']),
                    maxRadius: z.number().int().min(0).max(12).default(8)
                })
            ]),
            annotations: { readOnlyHint: true }
        },
        async (a) => {
            if (a.op === 'landmarks') {
                const list = spots().filter(
                    (s) => (!a.borough || s.borough === a.borough) && (!a.kind || s.kind === a.kind)
                );
                return ok({ ok: true, count: list.length, landmarks: list });
            }
            if (a.op === 'tile') {
                return ok({
                    ok: true,
                    ...tileInfo(a.tx, a.ty),
                    spotsHere: spots()
                        .filter((s) => s.tx === a.tx && s.ty === a.ty)
                        .map((s) => s.id)
                });
            }
            if (a.op === 'rect') {
                if (a.x1 < a.x0 || a.y1 < a.y0) return fail('bad-rect', { message: 'x1 >= x0 and y1 >= y0' });
                if (a.x1 - a.x0 >= 24 || a.y1 - a.y0 >= 24)
                    return fail('rect-too-large', { message: 'at most 24x24 tiles' });
                return ok({ ok: true, ...rect(a.x0, a.y0, a.x1, a.y1) });
            }
            return ok({ ok: true, ...snap(a.tx, a.ty, a.mode, a.maxRadius) });
        }
    );

    server.registerTool(
        'analyze_campaign_footprint',
        {
            title: 'Where the campaign touches the map',
            description:
                'Per-borough counts of mission starts, steps and spawns, landmark use, landmarks no mission uses, dead zones (12x12-tile areas of walkable city with nothing in them) and, when hour (0-23) is given, where every NPC stands then and which missions are open at that hour.',
            inputSchema: z.object({ hour: hour.optional(), includeDrafts: z.boolean().default(true) }),
            annotations: { readOnlyHint: true }
        },
        async ({ hour: h, includeDrafts }) => {
            const { raw } = await ctx.store.readAll();
            return ok({ ok: true, ...footprint(raw, { hour: h, includeDrafts }) });
        }
    );
}
