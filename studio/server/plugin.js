import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as prettier from 'prettier';
import { createApi } from './api.js';

// Vite dev-server middleware for the Studio (`apply: 'serve'`: it can never be part of a build). The validator, the
// landmark table and the handler registry are loaded through the dev server's module graph, so editing the schema or the
// validator takes effect on the next request without restarting.
export function missionStudioApi({ root }) {
    return {
        name: 'mission-studio-api',
        apply: 'serve',
        configureServer(server) {
            const dataDir = join(root, 'src', 'data');
            // The Studio's Vite root is studio/, so game modules are addressed by absolute path.
            const load = (file) => server.ssrLoadModule(join(root, file));
            const api = createApi({
                dataDir,
                format: async (text, filepath) =>
                    prettier.format(text, { ...(await prettier.resolveConfig(filepath)), filepath, parser: 'json' }),
                validate: async () => (await load('/src/sim/missions/validate.js')).validateCampaign,
                getWorld: async () => {
                    const portraitKeys = {};
                    const dir = join(root, 'src', 'assets', 'sprites', 'portraits');
                    for (const f of await readdir(dir)) {
                        const m = /^(.+)__([a-z]+)\.png$/.exec(f);
                        if (m) (portraitKeys[m[1]] ??= []).push(m[2]);
                    }
                    return {
                        spotIds: (await load('/src/sim/missions/spots.js')).SPOT_IDS,
                        handlerIds: Object.keys((await load('/src/sim/missions/handlers/index.js')).HANDLERS),
                        mapSize: (await load('/src/config.js')).MAP_SIZE,
                        portraitKeys
                    };
                }
            });

            server.middlewares.use('/__studio/api', async (req, res) => {
                let body;
                if (req.method !== 'GET') {
                    const chunks = [];
                    for await (const c of req) chunks.push(c);
                    const text = Buffer.concat(chunks).toString('utf8');
                    try {
                        body = text ? JSON.parse(text) : undefined;
                    } catch {
                        res.statusCode = 400;
                        res.setHeader('content-type', 'application/json');
                        res.end(JSON.stringify({ error: 'invalid JSON' }));
                        return;
                    }
                }
                const out = await api.handle({
                    method: req.method,
                    path: (req.url ?? '/').split('?')[0],
                    headers: req.headers,
                    body,
                    remote: req.socket.remoteAddress
                });
                res.statusCode = out.status;
                res.setHeader('content-type', 'application/json');
                res.setHeader('cache-control', 'no-store');
                for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
                res.end(JSON.stringify(out.body));
            });
        }
    };
}
