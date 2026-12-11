import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

// --- MISSION STUDIO STORAGE CORE (dev only, pure Node) ---
// The disk layer shared by the Vite middleware (api.js) and the MCP server (studio/mcp): the id guard, the SHA-1 ETag
// concurrency check, the canonical Prettier-formatted atomic write and the structural gate in front of every save.
// No HTTP and no Vite in here, so it runs unchanged under a plain `node` process.

export const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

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
    'unknown-condition',
    'bad-world-file',
    'bad-favor-file'
]);

export const MISSION_KEYS = [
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
export const STEP_KEYS = [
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
    'durationSec',
    'skippable',
    'suppress',
    'camera',
    'beats',
    'handoff',
    'onStart',
    'next',
    'onFail',
    'ui'
];

export const REGISTRIES = ['npcs', 'flags', 'factions', 'world', 'favors'];

export const sha1 = (text) => `"${createHash('sha1').update(text).digest('hex')}"`;
export const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export const validId = (id) => typeof id === 'string' && ID_RE.test(id) && !id.includes('..') && id.length <= 80;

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

/**
 * @param {{
 *   dataDir: string,
 *   format: (text: string, filepath: string) => Promise<string>,
 *   validate: () => Promise<(raw: any, world: any) => any[]>,
 *   getWorld: () => Promise<any>
 * }} deps
 */
export function createStore({ dataDir, format, validate, getWorld }) {
    const fileOf = {
        npcs: join(dataDir, 'npcs.json'),
        flags: join(dataDir, 'flags.json'),
        factions: join(dataDir, 'factions.json'),
        world: join(dataDir, 'world.json'),
        favors: join(dataDir, 'favors.json')
    };
    const missionFile = (id) => join(dataDir, 'missions', `${id}.json`);
    const fileFor = (kind, id) => (kind === 'mission' ? missionFile(id) : fileOf[kind]);
    const readText = (file) => readFile(file, 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));

    // One writer at a time per file inside this process. (A second process, e.g. a hand edit, is caught by the ETag.)
    const locks = new Map();
    const exclusive = (file, fn) => {
        const run = (locks.get(file) ?? Promise.resolve()).then(fn, fn);
        locks.set(
            file,
            run.catch(() => {})
        );
        return run;
    };

    /** The parsed campaign exactly as on disk, plus the ETag of every file. */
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

    /** One file: `{ value, text, etag }` or null when it does not exist. */
    async function read(kind, id) {
        const text = await readText(fileFor(kind, id));
        return text === null ? null : { value: JSON.parse(text), text, etag: sha1(text) };
    }

    async function runValidate(raw) {
        const v = await validate();
        return v(raw, await getWorld());
    }

    /** `npcs` | `flags` | `factions` | `world` | `favors` | `m:<id>` for a path under the data dir, else null. */
    function keyOf(abs) {
        const rel = relative(dataDir, abs).split(sep).join('/');
        if (rel.startsWith('..')) return null;
        const m = /^missions\/([^/]+)\.json$/.exec(rel);
        if (m) return validId(m[1]) ? `m:${m[1]}` : null;
        const reg = /^(npcs|flags|factions|world|favors)\.json$/.exec(rel);
        return reg ? reg[1] : null;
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

    const fail = (status, error, extra = {}) => ({ ok: false, status, error, ...extra });

    /**
     * The one save pipeline: body check, ETag check, structural check, atomic write.
     * `{ ok: true, etag, issues, value }` (issues scoped to this file) or `{ ok: false, status, error, etag?, issues? }`:
     * 400 bad body, 409 exists/conflict (with the current ETag), 428 If-Match missing, 422 structural errors.
     */
    function write({ kind, id, body, ifMatch, create }) {
        const file = fileFor(kind, id);
        return exclusive(file, async () => {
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
            return { ok: true, etag, issues, value };
        });
    }

    /** Deletes a mission file. `{ ok: true }` or `{ ok: false, status: 404|428|409, ... }`. */
    function remove(id, ifMatch) {
        const file = missionFile(id);
        return exclusive(file, async () => {
            const text = await readText(file);
            if (text === null) return fail(404, 'not found');
            if (!ifMatch) return fail(428, 'If-Match header required');
            if (sha1(text) !== ifMatch) return fail(409, 'conflict', { etag: sha1(text) });
            await unlink(file);
            return { ok: true };
        });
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
                    start: { type: 'go_to', objective: 'NEW STEP', at: { type: 'landmark', id: phone }, next: null }
                }
            },
            dialogues: {}
        };
    }

    return {
        dataDir,
        fileFor,
        readAll,
        read,
        write,
        remove,
        keyOf,
        template,
        validate: runValidate,
        getWorld
    };
}
