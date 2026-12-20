import { cp, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { beforeEach, describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';
import { validateCampaign } from '../src/sim/missions/validate.js';
import { canonicalMission, createApi } from '../studio/server/api.js';
import { FIXTURE_DIR } from './helpers/campaign-fixture.js';

// The Studio API runs against a throwaway copy of the frozen placeholder campaign (tests/fixtures/campaign), never src/data. Prettier still uses the repo's config.
const REPO_FILE = fileURLToPath(new URL('../src/data/npcs.json', import.meta.url)); // only locates the prettier config
const formatJson = async (text, filepath) =>
    prettier.format(text, { ...(await prettier.resolveConfig(REPO_FILE)), filepath, parser: 'json' });
const WORLD = { spotIds: SPOT_IDS, portraitKeys: {}, handlerIds: [], mapSize: MAP_SIZE };
let dir;
let api;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gl97-studio-'));
    await cp(FIXTURE_DIR, dir, { recursive: true, filter: (p) => !p.endsWith('storyline.md') });
    api = createApi({
        dataDir: dir,
        format: formatJson,
        validate: async () => validateCampaign,
        getWorld: async () => WORLD
    });
});

const req = (method, path, extra = {}) => ({
    method,
    path,
    headers: {
        host: 'localhost:5180',
        ...(method !== 'GET' && { 'content-type': 'application/json' }),
        ...extra.headers
    },
    body: extra.body,
    remote: extra.remote ?? '127.0.0.1'
});
const file = (rel) => join(dir, rel);
const read = (rel) => readFile(file(rel), 'utf8');
const get = async (path) => await api.handle(req('GET', path));
const clone = (o) => JSON.parse(JSON.stringify(o));

async function mission(id = 'act1.pinkslip') {
    const r = await get(`/missions/${id}`);
    return { body: r.body, etag: r.headers.ETag };
}

describe('studio api: guards', () => {
    it('serves loopback peers with a localhost Host header only', async () => {
        for (const remote of ['10.0.0.5', '192.168.1.2', '::ffff:10.0.0.5', '']) {
            expect((await api.handle(req('GET', '/campaign', { remote }))).status).toBe(403);
        }
        for (const remote of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
            expect((await api.handle(req('GET', '/campaign', { remote }))).status).toBe(200);
        }
        // DNS rebinding: a loopback socket but an attacker-controlled Host
        const r = await api.handle(req('GET', '/campaign', { headers: { host: 'evil.example:5180' } }));
        expect(r.status).toBe(403);
    });

    it('requires a JSON content type for every write (blocks cross-site form posts)', async () => {
        const { body, etag } = await mission();
        const r = await api.handle(
            req('PUT', '/missions/act1.pinkslip', { body, headers: { 'content-type': 'text/plain', 'if-match': etag } })
        );
        expect(r.status).toBe(415);
    });

    it('rejects path traversal in mission ids and never writes outside the data dir', async () => {
        const evil = [
            '..',
            '../x',
            'a..b',
            '.hidden',
            'a b',
            'A',
            'x'.repeat(200),
            '%2e%2e',
            'a%2F..%2Fb',
            '..%2F..%2Fpackage'
        ];
        for (const id of evil) {
            for (const [method, extra] of [
                ['GET', {}],
                ['PUT', { body: {}, headers: { 'if-match': '"x"' } }],
                ['DELETE', { headers: { 'if-match': '"x"' } }]
            ]) {
                const r = await api.handle(req(method, `/missions/${id}`, extra));
                expect([id, method, [400, 404].includes(r.status)]).toEqual([id, method, true]); // 404 = a slash made it another route
            }
            const created = await api.handle(req('POST', '/missions', { body: { id } }));
            expect([id, created.status]).toEqual([id, 400]);
        }
        // a slash makes it a different route entirely
        expect((await get('/missions/a/b')).status).toBe(404);
        expect((await get('/missions/../../package.json')).status).toBe(404);
        expect(await readdir(dir)).toEqual(expect.arrayContaining(['missions', 'npcs.json']));
        expect((await readdir(dir)).sort()).toEqual([
            'factions.json',
            'favors.json',
            'flags.json',
            'missions',
            'npcs.json',
            'world.json'
        ]);
    });
});

describe('studio api: reading', () => {
    it('returns the campaign with a SHA-1 ETag for every file and the validation world', async () => {
        const r = await get('/campaign');
        expect(Object.keys(r.body.missions).sort()).toEqual(['act1.hookline', 'act1.pinkslip', 'act1.skyrun']);
        expect(r.body.meta.spotIds).toContain('harbor-drop');
        expect(r.body.meta.etags.npcs).toMatch(/^"[0-9a-f]{40}"$/);
        expect(r.body.meta.etags.world).toMatch(/^"[0-9a-f]{40}"$/);
        expect(r.body.meta.etags.favors).toMatch(/^"[0-9a-f]{40}"$/);
        expect(Object.keys(r.body.world.patches)).toContain('hookline-scar');
        expect(Object.keys(r.body.favors.favors)).toContain('dentist-bridge');
        expect(r.body.meta.etags.missions['act1.pinkslip']).toMatch(/^"[0-9a-f]{40}"$/);
        const m = await get('/missions/act1.pinkslip');
        expect(m.headers.ETag).toBe(r.body.meta.etags.missions['act1.pinkslip']);
    });
});

describe('studio api: ETag / If-Match', () => {
    it('refuses a write without If-Match (428) and with a stale one (409, carrying the current ETag)', async () => {
        const { body, etag } = await mission();
        expect((await api.handle(req('PUT', '/missions/act1.pinkslip', { body }))).status).toBe(428);
        const stale = await api.handle(
            req('PUT', '/missions/act1.pinkslip', { body, headers: { 'if-match': '"deadbeef"' } })
        );
        expect(stale.status).toBe(409);
        expect(stale.body.etag).toBe(etag);
    });

    it('writes with the right ETag, returns the new one, and 409s a second writer holding the old one', async () => {
        const { body, etag } = await mission();
        const edited = clone(body);
        edited.steps.nodes.steal.objective = 'EDITED';
        const ok = await api.handle(
            req('PUT', '/missions/act1.pinkslip', { body: edited, headers: { 'if-match': etag } })
        );
        expect(ok.status).toBe(200);
        expect(ok.body.etag).not.toBe(etag);
        expect(JSON.parse(await read('missions/act1.pinkslip.json')).steps.nodes.steal.objective).toBe('EDITED');
        expect((await mission()).etag).toBe(ok.body.etag);
        const again = await api.handle(
            req('PUT', '/missions/act1.pinkslip', { body: edited, headers: { 'if-match': etag } })
        );
        expect(again.status).toBe(409);
    });

    it('detects a hand edit made in an editor after the Studio loaded the file', async () => {
        const { body, etag } = await mission();
        const path = file('missions/act1.pinkslip.json');
        await writeFile(path, (await read('missions/act1.pinkslip.json')).replace('PINK SLIP', 'PINK SLIP!'));
        const r = await api.handle(req('PUT', '/missions/act1.pinkslip', { body, headers: { 'if-match': etag } }));
        expect(r.status).toBe(409);
        expect(await read('missions/act1.pinkslip.json')).toContain('PINK SLIP!'); // the hand edit survived
    });

    it('guards the registries the same way', async () => {
        const r = await get('/flags');
        const body = clone(r.body);
        body.flags['faction.gulls'] = { type: 'number', default: 0, description: 'new' };
        expect((await api.handle(req('PUT', '/flags', { body }))).status).toBe(428);
        const ok = await api.handle(req('PUT', '/flags', { body, headers: { 'if-match': r.headers.ETag } }));
        expect(ok.status).toBe(200);
        expect(JSON.parse(await read('flags.json')).flags['faction.gulls']).toBeDefined();
        expect((await api.handle(req('PUT', '/flags', { body, headers: { 'if-match': r.headers.ETag } }))).status).toBe(
            409
        );
    });
});

describe('studio api: world.json and favors.json', () => {
    it('are registries: ETag-guarded, atomic, canonical, and a structural error is a 422', async () => {
        for (const [kind, edit] of [
            [
                'world',
                (b) =>
                    (b.boroughRules.rule = {
                        label: 'x',
                        borough: 'all',
                        when: { type: 'flag', key: 'faction.volta' },
                        payoutMul: 0.5
                    })
            ],
            [
                'favors',
                (b) =>
                    (b.favors.f = {
                        title: 't',
                        contactId: 'the-dentist',
                        description: 'd',
                        unlockWhen: { type: 'flag', key: 'faction.volta' },
                        cost: 10,
                        cooldownSec: 60,
                        action: { type: 'clear_apb' }
                    })
            ]
        ]) {
            const r = await get(`/${kind}`);
            const body = clone(r.body);
            edit(body);
            expect((await api.handle(req('PUT', `/${kind}`, { body }))).status).toBe(428);
            const ok = await api.handle(req('PUT', `/${kind}`, { body, headers: { 'if-match': r.headers.ETag } }));
            expect(ok.status).toBe(200);
            const text = await read(`${kind}.json`);
            expect(text).toBe(await formatJson(JSON.stringify(JSON.parse(text)), `${kind}.json`));
            expect(ok.body.etag).toBe(ok.headers.ETag);
        }
        const r = await get('/world');
        const bad = clone(r.body);
        bad.patches = [];
        const refused = await api.handle(req('PUT', '/world', { body: bad, headers: { 'if-match': r.headers.ETag } }));
        expect(refused.status).toBe(422);
        expect(Array.isArray(JSON.parse(await read('world.json')).patches)).toBe(false); // untouched on disk
        expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    });
});

describe('studio api: canonical output', () => {
    it('writes schema-ordered, Prettier-formatted JSON that is byte-stable', async () => {
        const { body, etag } = await mission();
        // shuffle the key order the way a UI round trip might
        const shuffled = {};
        for (const k of Object.keys(body).reverse()) shuffled[k] = body[k];
        shuffled.steps.nodes.steal = Object.fromEntries(Object.entries(shuffled.steps.nodes.steal).reverse());
        const r1 = await api.handle(
            req('PUT', '/missions/act1.pinkslip', { body: shuffled, headers: { 'if-match': etag } })
        );
        expect(r1.status).toBe(200);
        const text = await read('missions/act1.pinkslip.json');
        expect(Object.keys(JSON.parse(text)).slice(0, 4)).toEqual(['schemaVersion', 'id', 'title', 'act']);
        expect(Object.keys(JSON.parse(text).steps.nodes.steal)[0]).toBe('type');
        const expected = await formatJson(
            JSON.stringify(canonicalMission(shuffled)),
            file('missions/act1.pinkslip.json')
        );
        expect(text).toBe(expected);
        expect(text.endsWith('}\n')).toBe(true);
        // saving the same content again changes nothing on disk
        const r2 = await api.handle(
            req('PUT', '/missions/act1.pinkslip', { body: shuffled, headers: { 'if-match': r1.body.etag } })
        );
        expect(r2.body.etag).toBe(r1.body.etag);
        expect(await read('missions/act1.pinkslip.json')).toBe(text);
        // the shipped file is already canonical: round-tripping it is a no-op
        const fresh = await mission('act1.hookline');
        const before = await read('missions/act1.hookline.json');
        const r3 = await api.handle(
            req('PUT', '/missions/act1.hookline', { body: fresh.body, headers: { 'if-match': fresh.etag } })
        );
        expect(r3.status).toBe(200);
        expect(await read('missions/act1.hookline.json')).toBe(before);
    });

    it('leaves no temp files behind (writes are atomic renames)', async () => {
        const { body, etag } = await mission();
        await api.handle(req('PUT', '/missions/act1.pinkslip', { body, headers: { 'if-match': etag } }));
        expect((await readdir(file('missions'))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    });
});

describe('studio api: schema errors vs drafts', () => {
    it('rejects a structurally wrong file with 422 and leaves the disk untouched', async () => {
        const { body, etag } = await mission();
        const before = await read('missions/act1.pinkslip.json');
        const cases = [
            (m) => (m.steps.nodes.steal.type = 'teleport'), // unknown archetype
            (m) => (m.rewards.effects[0].type = 'give_cookie'), // unknown effect
            (m) => (m.unlockConditions = { type: 'sometimes' }), // unknown condition
            (m) => (m.act = 'one'), // wrong type
            (m) => (m.schemaVersion = 99),
            (m) => (m.id = 'act1.other') // file name != id
        ];
        for (const mutate of cases) {
            const bad = clone(body);
            mutate(bad);
            const r = await api.handle(
                req('PUT', '/missions/act1.pinkslip', { body: bad, headers: { 'if-match': etag } })
            );
            expect(r.status).toBe(422);
            expect(r.body.issues.length).toBeGreaterThan(0);
            expect(await read('missions/act1.pinkslip.json')).toBe(before);
        }
        const npcs = await get('/npcs');
        const badNpcs = clone(npcs.body);
        badNpcs.schemaVersion = 7;
        expect(
            (await api.handle(req('PUT', '/npcs', { body: badNpcs, headers: { 'if-match': npcs.headers.ETag } })))
                .status
        ).toBe(422);
    });

    it('accepts graph and reference drafts (saved, with the problems reported back)', async () => {
        const { STEP_ARCHETYPES } = await import('../src/sim/missions/schema.js');
        STEP_ARCHETYPES.escort.implemented = false; // every archetype is implemented now: stage one that is not
        const { body, etag } = await mission();
        const draft = clone(body);
        draft.steps.nodes.deliver.at.id = 'nowhere'; // unknown landmark
        draft.steps.nodes.orphan = { type: 'lose_wanted' }; // unreachable
        draft.rewards.effects[0].key = 'faction.typo'; // unknown flag
        draft.steps.nodes.steal.next = 'ghost'; // dangling edge
        draft.steps.nodes.deliver.type = 'escort'; // unimplemented, fine until it goes live
        delete draft.steps.nodes.deliver.at; // a required field still missing
        let r;
        try {
            r = await api.handle(req('PUT', '/missions/act1.pinkslip', { body: draft, headers: { 'if-match': etag } }));
        } finally {
            STEP_ARCHETYPES.escort.implemented = true;
        }
        expect(r.status).toBe(200);
        const codes = r.body.issues.map((i) => i.code);
        expect(codes).toEqual(
            expect.arrayContaining([
                'unknown-flag',
                'unreachable-step',
                'unknown-step',
                'missing-field',
                'unimplemented-step'
            ])
        );
        expect(JSON.parse(await read('missions/act1.pinkslip.json')).steps.nodes.orphan).toBeDefined();
    });

    it('does not let another file’s problems block a save', async () => {
        const flags = await get('/flags');
        const broken = clone(flags.body);
        delete broken.flags['faction.volta']; // pinkslip still sets it: a reference problem in *its* file
        const r = await api.handle(req('PUT', '/flags', { body: broken, headers: { 'if-match': flags.headers.ETag } }));
        expect(r.status).toBe(200);
        expect(r.body.issues).toEqual([]); // reported against the mission, not this file
    });
});

describe('studio api: create, delete, validate', () => {
    it('creates a valid draft, refuses a duplicate, deletes only with the right ETag', async () => {
        const c = await api.handle(req('POST', '/missions', { body: { id: 'act2.new_job', title: 'NEW JOB' } }));
        expect(c.status).toBe(200);
        const created = JSON.parse(await read('missions/act2.new_job.json'));
        expect([created.id, created.status, created.title]).toEqual(['act2.new_job', 'draft', 'NEW JOB']);
        expect(c.body.issues.filter((i) => i.severity === 'error')).toEqual([]);
        expect((await api.handle(req('POST', '/missions', { body: { id: 'act2.new_job' } }))).status).toBe(409);
        expect((await api.handle(req('DELETE', '/missions/act2.new_job'))).status).toBe(428);
        expect(
            (await api.handle(req('DELETE', '/missions/act2.new_job', { headers: { 'if-match': '"nope"' } }))).status
        ).toBe(409);
        const { etag } = await mission('act2.new_job');
        expect(
            (await api.handle(req('DELETE', '/missions/act2.new_job', { headers: { 'if-match': etag } }))).status
        ).toBe(200);
        expect((await get('/missions/act2.new_job')).status).toBe(404);
    });

    it('validates an unsaved draft campaign without writing anything', async () => {
        const all = (await get('/campaign')).body;
        const draft = { ...all };
        delete draft.meta;
        draft.missions['act1.pinkslip'].steps.nodes.deliver.at.id = 'nowhere';
        const before = await read('missions/act1.pinkslip.json');
        const r = await api.handle(req('POST', '/validate', { body: draft }));
        expect(r.status).toBe(200);
        expect(r.body.issues.map((i) => i.code)).toContain('unknown-landmark');
        expect(await read('missions/act1.pinkslip.json')).toBe(before);
        expect((await api.handle(req('POST', '/validate', { body: { nope: 1 } }))).status).toBe(400);
    });
});
