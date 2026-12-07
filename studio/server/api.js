import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// --- MISSION STUDIO API (dev only) ---
// A framework-free request handler over src/data/**. `createApi()` returns `handle(request) -> response`, so the Vite
// middleware (plugin.js) and the unit tests drive exactly the same code.
//
//   GET    /campaign                everything + { meta, etags }
//   GET    /missions/:id            one mission (+ ETag)
//   PUT    /missions/:id            write it   (If-Match required)
//   POST   /missions                create a draft { id, title? }
//   DELETE /missions/:id            delete it   (If-Match required)
//   GET|PUT /npcs | /flags | /factions
//   POST   /validate                validate an unsaved draft campaign
//
// Guards: loopback peers and a localhost Host header only, JSON bodies only for writes (blocks cross-site form posts),
// ids matched against a strict pattern (no path traversal), SHA-1 ETag + If-Match (409 on conflict), atomic writes,
// canonical Prettier-formatted output so the git diff of an edit is only the edit.

const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

// A save is refused (422) only for these: the shape is wrong in a way the loader and the Studio cannot represent.
// Everything else (unknown references, unreachable steps, missing fields, unimplemented archetypes in a draft...) is a
// draft-in-progress: it is saved and reported, and `missions:graph:check` is what gates it in CI.
export const STRUCTURAL = new Set([
    'bad-type',
    'bad-enum',
    'bad-schema-version',
    'bad-id',
    'bad-step',
    'bad-effect',
    'bad-condition',
    'bad-edge',
    'bad-location',
    'bad-trigger',
    'id-mismatch',
    'unknown-step-type',
    'unknown-effect',
    'unknown-condition'
]);

const MISSION_KEYS = [
    'schemaVersion',
    'id',
    'title',
    'act',
    'borough',
    'status',
    'giverId',
    'unlockConditions',
    'startTrigger',
    'briefing',
    'retryIntro',
    'rewards',
    'steps',
    'dialogues',
    'ui'
];
const STEP_KEYS = [
    'type',
    'objective',
    'marker',
    'target',
    'truck',
    'dialogue',
    'handlerId',
    'spawn',
    'at',
    'radiusPx',
    'minDistPx',
    'level',
    'stars',
    'holdSec',
    'minDamage',
    'fromDeck',
    'barge',
    'timerSec',
    'minHealthPct',
    'maxWanted',
    'requiredVehicle',
    'optional',
    'failIf',
    'onStart',
    'next',
    'onFail',
    'ui'
];

const sha1 = (text) => `"${createHash('sha1').update(text).digest('hex')}"`;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Re-keys `obj` in `order` first (in that order), then the remaining keys in their existing order. */
function ordered(obj, order) {
    if (!isObj(obj)) return obj;
    const out = {};
    for (const k of order) if (k in obj) out[k] = obj[k];
    for (const k of Object.keys(obj)) if (!(k in out)) out[k] = obj[k];
    return out;
}

export function canonicalMission(m) {
    const out = ordered(m, MISSION_KEYS);
    if (isObj(out.steps)) {
        const nodes = {};
        for (const [id, s] of Object.entries(out.steps.nodes ?? {})) nodes[id] = ordered(s, STEP_KEYS);
        out.steps = ordered({ ...out.steps, nodes }, ['entry', 'nodes', 'ui']);
    }
    return out;
}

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
    const fileOf = {
        npcs: join(dataDir, 'npcs.json'),
        flags: join(dataDir, 'flags.json'),
        factions: join(dataDir, 'factions.json')
    };
    const missionFile = (id) => join(dataDir, 'missions', `${id}.json`);
    const validId = (id) => typeof id === 'string' && ID_RE.test(id) && !id.includes('..') && id.length <= 80;

    const readText = (file) => readFile(file, 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));

    async function readAll() {
        const raw = { missions: {} };
        const etags = { missions: {} };
        for (const [k, file] of Object.entries(fileOf)) {
            const text = await readText(file);
            raw[k] = text ? JSON.parse(text) : null;
            etags[k] = text ? sha1(text) : null;
        }
        const names = (await readdir(join(dataDir, 'missions')).catch(() => []))
            .filter((f) => f.endsWith('.json'))
            .sort();
        for (const f of names) {
            const text = await readText(join(dataDir, 'missions', f));
            const id = f.slice(0, -5);
            raw.missions[id] = JSON.parse(text);
            etags.missions[id] = sha1(text);
        }
        return { raw, etags };
    }

    async function runValidate(raw) {
        const v = await validate();
        return v(raw, await getWorld());
    }

    // Writes `value` (already schema-checked) atomically. Returns the new ETag.
    async function writeCanonical(file, value) {
        const text = await format(JSON.stringify(value), file);
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
        await writeFile(tmp, text);
        await rename(tmp, file);
        return sha1(text);
    }

    // Shared PUT/POST pipeline: body check, ETag check, structural check, atomic write.
    async function commit({ kind, id, file, body, ifMatch, create }) {
        if (!isObj(body)) return fail(400, 'body must be a JSON object');
        const current = await readText(file);
        if (create) {
            if (current !== null) return fail(409, 'exists', { etag: sha1(current) });
        } else {
            if (!ifMatch) return fail(428, 'If-Match header required');
            const etag = current === null ? null : sha1(current);
            if (etag !== ifMatch) return fail(409, 'conflict', { etag });
        }
        const value = kind === 'mission' ? canonicalMission(body) : body;
        const { raw } = await readAll();
        const candidate = { ...raw, missions: { ...raw.missions } };
        const prefix = kind === 'mission' ? `/missions/${id}` : `/${kind}`;
        if (kind === 'mission') candidate.missions[id] = value;
        else candidate[kind] = value;
        const issues = (await runValidate(candidate)).filter(
            (i) => i.path === prefix || i.path.startsWith(`${prefix}/`)
        );
        const blocking = issues.filter((i) => i.severity === 'error' && STRUCTURAL.has(i.code));
        if (blocking.length) return fail(422, 'schema', { issues: blocking });
        const etag = await writeCanonical(file, value);
        return json(200, { etag, issues }, { ETag: etag });
    }

    function template(world, raw, id, title) {
        const phone = world.spotIds.find((s) => s.startsWith('payphone:')) ?? world.spotIds[0];
        return {
            schemaVersion: 1,
            id,
            title: title || id.toUpperCase(),
            act: 1,
            status: 'draft',
            giverId: Object.keys(raw.npcs?.npcs ?? {})[0] ?? '',
            unlockConditions: { type: 'all', of: [] },
            startTrigger: { type: 'payphone', at: { type: 'landmark', id: phone } },
            briefing: null,
            retryIntro: null,
            rewards: { cash: 0, effects: [] },
            steps: {
                entry: 'start',
                nodes: {
                    start: { type: 'go_to', objective: 'NEW STEP', at: { type: 'tile', tx: 48, ty: 48 }, next: null }
                }
            },
            dialogues: {}
        };
    }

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
                const { raw, etags } = await readAll();
                const world = await getWorld();
                return json(200, { ...raw, meta: { ...world, etags } });
            }
            if (head === 'validate' && req.method === 'POST' && seg.length === 1) {
                const b = req.body;
                if (!isObj(b) || !isObj(b.missions)) return fail(400, 'body must be a campaign');
                return json(200, { issues: await runValidate(b) });
            }
            if (head in fileOf && seg.length === 1) {
                if (req.method === 'GET') {
                    const text = await readText(fileOf[head]);
                    if (text === null) return fail(404, 'not found');
                    return json(200, JSON.parse(text), { ETag: sha1(text) });
                }
                if (req.method === 'PUT') {
                    return commit({ kind: head, file: fileOf[head], body: req.body, ifMatch });
                }
            }
            if (head === 'missions') {
                if (req.method === 'POST' && seg.length === 1) {
                    const b = req.body;
                    if (!isObj(b) || !validId(b.id)) return fail(400, 'invalid mission id');
                    const { raw } = await readAll();
                    const body = template(await getWorld(), raw, b.id, b.title);
                    return commit({ kind: 'mission', id: b.id, file: missionFile(b.id), body, create: true });
                }
                if (seg.length === 2) {
                    if (!validId(id)) return fail(400, 'invalid mission id');
                    const file = missionFile(id);
                    if (req.method === 'GET') {
                        const text = await readText(file);
                        if (text === null) return fail(404, 'not found');
                        return json(200, JSON.parse(text), { ETag: sha1(text) });
                    }
                    if (req.method === 'PUT') return commit({ kind: 'mission', id, file, body: req.body, ifMatch });
                    if (req.method === 'DELETE') {
                        const text = await readText(file);
                        if (text === null) return fail(404, 'not found');
                        if (!ifMatch) return fail(428, 'If-Match header required');
                        if (sha1(text) !== ifMatch) return fail(409, 'conflict', { etag: sha1(text) });
                        await unlink(file);
                        return json(200, { deleted: id });
                    }
                }
            }
            return fail(404, 'no such route');
        } catch (e) {
            if (e instanceof SyntaxError) return fail(500, `unreadable JSON on disk: ${e.message}`);
            return fail(500, String(e?.message ?? e));
        }
    }

    return { handle };
}
