import { join } from 'node:path';
import { createApi } from './api.js';
import { makeFormat, portraitKeys } from './node-deps.js';

// Vite dev-server middleware for the Studio (`apply: 'serve'`: it can never be part of a build). The validator, the
// landmark table and the handler registry are loaded through the dev server's module graph, so editing the schema or the
// validator takes effect on the next request without restarting.
export function missionStudioApi({ root }) {
    return {
        name: 'mission-studio-api',
        apply: 'serve',
        configureServer(server) {
            // STUDIO_DATA_DIR points the Studio at another campaign (the Playwright suite uses a throwaway copy of the fixture)
            const dataDir = process.env.STUDIO_DATA_DIR || join(root, 'src', 'data');
            // The Studio's Vite root is studio/, so game modules are addressed by absolute path.
            const load = (file) => server.ssrLoadModule(join(root, file));
            const api = createApi({
                dataDir,
                format: makeFormat(root),
                validate: async () => (await load('/src/sim/missions/validate.js')).validateCampaign,
                getWorld: async () => ({
                    spotIds: (await load('/src/sim/missions/spots.js')).SPOT_IDS,
                    handlerIds: Object.keys((await load('/src/sim/missions/handlers/index.js')).HANDLERS),
                    mapSize: (await load('/src/config.js')).MAP_SIZE,
                    portraitKeys: await portraitKeys(root),
                    // through the module graph like the rest: the config bundler must never inline game modules
                    tileAt: (await load('/studio/server/city.js')).tileAt,
                    ...(await load('/studio/server/city.js')).consequenceWorld()
                })
            });

            // Live co-editing: when a file under src/data settles on disk (an MCP write, an editor), tell the open Studio
            // which file and its new ETag, over Vite's own dev websocket (localhost only, like the API). Our own saves
            // echo back through here too; the client ignores them by ETag. `*.tmp` files of the atomic write have no key.
            const timers = new Map();
            const announce = (file) => {
                const key = api.store.keyOf(file);
                if (!key) return;
                clearTimeout(timers.get(key));
                timers.set(
                    key,
                    setTimeout(async () => {
                        timers.delete(key);
                        const f = await (
                            key.startsWith('m:') ? api.store.read('mission', key.slice(2)) : api.store.read(key)
                        ).catch(() => undefined); // half-written or hand-broken JSON: the next event settles it
                        if (f !== undefined) server.hot.send('studio:file', { key, etag: f ? f.etag : null });
                    }, 120)
                );
            };
            server.watcher.add(dataDir);
            for (const ev of ['add', 'change', 'unlink']) server.watcher.on(ev, announce);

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
