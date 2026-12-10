import { STRUCTURAL, canonicalMission, createStore, isObj, validId } from './store.js';

// --- MISSION STUDIO API (dev only) ---
// A framework-free request handler over src/data/**. `createApi()` returns `handle(request) -> response`, so the Vite
// middleware (plugin.js) and the unit tests drive exactly the same code.
//
//   GET    /campaign                everything + { meta, etags }
//   GET    /missions/:id            one mission (+ ETag)
//   PUT    /missions/:id            write it   (If-Match required)
//   POST   /missions                create a draft { id, title? }
//   DELETE /missions/:id            delete it   (If-Match required)
//   GET|PUT /npcs | /flags | /factions | /world | /favors
//   POST   /validate                validate an unsaved draft campaign
//
// Guards: loopback peers and a localhost Host header only, JSON bodies only for writes (blocks cross-site form posts),
// ids matched against a strict pattern (no path traversal), SHA-1 ETag + If-Match (409 on conflict), atomic writes,
// canonical Prettier-formatted output so the git diff of an edit is only the edit.

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export { STRUCTURAL, canonicalMission };

const json = (status, body, headers = {}) => ({ status, headers, body });
const fail = (status, error, extra = {}) => json(status, { error, ...extra });

/**
 * @param {{
 *   dataDir: string,
 *   format: (text: string, filepath: string) => Promise<string>,
 *   validate: () => Promise<(raw: any, world: any) => any[]>,
 *   getWorld: () => Promise<any>
 * }} deps
 */
export function createApi({ dataDir, format, validate, getWorld }) {
    const store = createStore({ dataDir, format, validate, getWorld });
    const REGISTRIES = new Set(['npcs', 'flags', 'factions', 'world', 'favors']);

    // A store result -> the HTTP response the Studio has always received.
    const reply = (r) =>
        r.ok
            ? json(200, { etag: r.etag, issues: r.issues }, { ETag: r.etag })
            : fail(r.status, r.error, {
                  ...(r.etag !== undefined && { etag: r.etag }),
                  ...(r.issues && { issues: r.issues })
              });

    /**
     * @param {{ method: string, path: string, headers: Record<string, string | undefined>, body?: any, remote?: string }} req
     */
    async function handle(req) {
        try {
            if (!LOOPBACK.has(req.remote ?? '')) return fail(403, 'loopback only');
            if (!HOST_RE.test(req.headers.host ?? '')) return fail(403, 'bad host');
            const write = req.method !== 'GET';
            if (write && !/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
                return fail(415, 'application/json required');
            }
            const seg = req.path.replace(/^\/+|\/+$/g, '').split('/');
            const [head, id] = seg;
            const ifMatch = req.headers['if-match'];

            if (head === 'campaign' && req.method === 'GET' && seg.length === 1) {
                const { raw, etags } = await store.readAll();
                const world = await getWorld();
                return json(200, { ...raw, meta: { ...world, etags } });
            }
            if (head === 'validate' && req.method === 'POST' && seg.length === 1) {
                const b = req.body;
                if (!isObj(b) || !isObj(b.missions)) return fail(400, 'body must be a campaign');
                return json(200, { issues: await store.validate(b) });
            }
            if (REGISTRIES.has(head) && seg.length === 1) {
                if (req.method === 'GET') {
                    const f = await store.read(head);
                    if (!f) return fail(404, 'not found');
                    return json(200, f.value, { ETag: f.etag });
                }
                if (req.method === 'PUT') return reply(await store.write({ kind: head, body: req.body, ifMatch }));
            }
            if (head === 'missions') {
                if (req.method === 'POST' && seg.length === 1) {
                    const b = req.body;
                    if (!isObj(b) || !validId(b.id)) return fail(400, 'invalid mission id');
                    const { raw } = await store.readAll();
                    const body = store.template(await getWorld(), raw, b.id, b.title);
                    return reply(await store.write({ kind: 'mission', id: b.id, body, create: true }));
                }
                if (seg.length === 2) {
                    if (!validId(id)) return fail(400, 'invalid mission id');
                    if (req.method === 'GET') {
                        const f = await store.read('mission', id);
                        if (!f) return fail(404, 'not found');
                        return json(200, f.value, { ETag: f.etag });
                    }
                    if (req.method === 'PUT') {
                        return reply(await store.write({ kind: 'mission', id, body: req.body, ifMatch }));
                    }
                    if (req.method === 'DELETE') {
                        const r = await store.remove(id, ifMatch);
                        return r.ok ? json(200, { deleted: id }) : reply(r);
                    }
                }
            }
            return fail(404, 'no such route');
        } catch (e) {
            if (e instanceof SyntaxError) return fail(500, `unreadable JSON on disk: ${e.message}`);
            return fail(500, String(e?.message ?? e));
        }
    }

    return { handle, store };
}
