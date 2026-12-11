import { consequencesResource } from './consequences.js';
import { describeSchema, roster } from './digest.js';
import { spots } from './map.js';
import { BOROUGHS } from './map.js';

// Read-only context an agent loads once: what the JSON may contain, where the landmarks are, who the NPCs are.
// Rebuilt on every read, so an edit to the schema, the data or the art on disk shows up without restarting the server.

const json = (uri, data) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(data) }]
});

export async function readRoster(ctx) {
    const { raw } = await ctx.store.readAll();
    const world = await ctx.store.getWorld();
    return roster(raw, await ctx.portraitKeys(), world.handlerIds);
}

export async function readSchema(ctx) {
    const { raw } = await ctx.store.readAll();
    const world = await ctx.store.getWorld();
    return describeSchema(raw, ctx.store.template(world, raw, 'act1.example', 'EXAMPLE'));
}

export function registerResources(server, ctx) {
    server.registerResource(
        'schema',
        'studio://schema',
        {
            title: 'Mission schema',
            description:
                'Step archetypes, effect / condition / location types with their fields and units (px vs tiles, heat points vs stars), enums (moods, markers, ped roles), the 4-choice dialogue cap, which validation codes block a save, and a mission template plus real step and dialogue examples.',
            mimeType: 'application/json'
        },
        async (uri) => json(uri, await readSchema(ctx))
    );
    server.registerResource(
        'world-spots',
        'studio://world/spots',
        {
            title: 'Landmarks',
            description: `Every landmark id a LocationRef may name, with its tile (0..95), borough (${BOROUGHS.join('/')}) and whether it is walkable / drivable. Built from the deterministic seed(1997) city.`,
            mimeType: 'application/json'
        },
        (uri) => json(uri, { count: spots().length, spots: spots() })
    );
    server.registerResource(
        'world-consequences',
        'studio://world/consequences',
        {
            title: 'World consequences',
            description:
                'Everything a world.json / favors.json rule can target (safehouses, Spray-B-Gone and bomb bays, gun shops, compounds, bascule bridges, parking lots, payphones, vehicle models) with its tile and borough, plus the current world and favors definitions, their etags and issues.',
            mimeType: 'application/json'
        },
        async (uri) => json(uri, await consequencesResource(ctx))
    );
    server.registerResource(
        'campaign-roster',
        'studio://campaign/roster',
        {
            title: 'Roster, flags and factions',
            description:
                'Every NPC (faction, role, valid moods, portrait art on disk, voice, 24h schedule), the registered story flags, the factions and the custom handler ids.',
            mimeType: 'application/json'
        },
        async (uri) => json(uri, await readRoster(ctx))
    );
}
