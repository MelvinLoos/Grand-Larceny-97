import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Everything the storage core needs from the game, for a plain `node` process (the MCP server and the tests). The Vite
// plugin supplies the same three functions through its module graph so schema edits hot-reload there.

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Portrait art on disk: `<key>__<mood>.png` -> { key: [moods] } */
export async function portraitKeys(root = REPO_ROOT) {
    const keys = {};
    for (const f of await readdir(join(root, 'src', 'assets', 'sprites', 'portraits'))) {
        const m = /^(.+)__([a-z]+)\.png$/.exec(f);
        if (m) (keys[m[1]] ??= []).push(m[2]);
    }
    return keys;
}

/** The repo's Prettier config applied to JSON, so an edit made through the Studio or MCP diffs as only the edit. */
export function makeFormat(root = REPO_ROOT) {
    return async (text, filepath) => {
        const prettier = await import('prettier');
        const config = await prettier.resolveConfig(join(root, 'src', 'data', 'npcs.json'));
        return prettier.format(text, { ...config, filepath, parser: 'json' });
    };
}

export function createNodeDeps({ root = REPO_ROOT } = {}) {
    return {
        format: makeFormat(root),
        validate: async () => (await import('../../src/sim/missions/validate.js')).validateCampaign,
        getWorld: async () => ({
            spotIds: (await import('../../src/sim/missions/spots.js')).SPOT_IDS,
            handlerIds: Object.keys((await import('../../src/sim/missions/handlers/index.js')).HANDLERS),
            mapSize: (await import('../../src/config.js')).MAP_SIZE,
            portraitKeys: await portraitKeys(root),
            tileAt: (await import('./city.js')).tileAt,
            ...(await import('./city.js')).consequenceWorld()
        })
    };
}
