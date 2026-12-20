import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NODE_H, NODE_W } from '../studio/shared/layout.js';
import { createMcpServer } from '../studio/mcp/server.js';
import { FIXTURE_DIR } from './helpers/campaign-fixture.js';

// The MCP server runs against a throwaway copy of the frozen placeholder campaign (tests/fixtures/campaign), never src/data, driven through a real MCP client over
// an in-memory transport. One test spawns the actual stdio entry as a child process.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const sha1 = (t) => `"${createHash('sha1').update(t).digest('hex')}"`;
let dir;
let docs;
let client;

beforeEach(async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'gl97-mcp-'));
    dir = join(tmp, 'data');
    docs = join(tmp, 'storyline.md');
    await cp(FIXTURE_DIR, dir, { recursive: true, filter: (p) => !p.endsWith('storyline.md') });
    await cp(join(FIXTURE_DIR, 'storyline.md'), docs);
    const { server } = createMcpServer({ dataDir: dir, docsFile: docs });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    client = new Client({ name: 'test', version: '1' });
    await client.connect(ct);
});
afterEach(() => client.close());

const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { ...r.structuredContent, isError: !!r.isError, text: r.content[0].text };
};
const disk = (rel) => readFile(join(dir, rel), 'utf8');
const json = async (rel) => JSON.parse(await disk(rel));
const resource = async (uri) => JSON.parse((await client.readResource({ uri })).contents[0].text);
const codes = (list) => list.map((i) => i.code);

const NEW = () => ({
    schemaVersion: 1,
    id: 'act2.test_job',
    title: 'TEST JOB',
    act: 2,
    status: 'draft',
    giverId: 'mama-volta',
    unlockConditions: { type: 'all', of: [] },
    startTrigger: { type: 'payphone', at: { type: 'landmark', id: 'payphone:midtown' } },
    briefing: 'intro',
    retryIntro: null,
    rewards: { cash: 100, effects: [] },
    steps: {
        entry: 'a',
        nodes: {
            a: { type: 'go_to', objective: 'GO', at: { type: 'landmark', id: 'harbor-drop' }, next: 'b' },
            b: { type: 'go_to', objective: 'GO 2', at: { type: 'landmark', id: 'financial-plaza' }, next: 'c' },
            c: { type: 'go_to', objective: 'GO 3', at: { type: 'landmark', id: 'midtown-courtyard' }, next: null }
        }
    },
    dialogues: {
        intro: {
            mode: 'modal',
            entry: 'open',
            nodes: {
                open: {
                    speaker: 'mama-volta',
                    mood: 'smirk',
                    lines: ['HEY KID.'],
                    choices: [
                        { id: 'yes', label: 'YES', next: 'done' },
                        { id: 'no', label: 'NO', next: 'done' }
                    ]
                },
                done: { speaker: 'mama-volta', mood: 'neutral', lines: ['GOOD.'], completes: true }
            }
        }
    }
});
const positions = (m) => ({
    ENTRY: m.steps.ui,
    ...Object.fromEntries(Object.entries(m.steps.nodes).map(([id, s]) => [id, s.ui]))
});
const overlap = (ps) =>
    Object.values(ps).some((a, i) =>
        Object.values(ps).some((b, j) => i < j && Math.abs(a.x - b.x) < NODE_W && Math.abs(a.y - b.y) < NODE_H)
    );

describe('studio mcp: surface', () => {
    it('lists the tools, resources and prompts', async () => {
        expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(
            [
                'analyze_campaign_footprint',
                'auto_layout_graph',
                'get_campaign_overview',
                'get_mission',
                'patch_mission_graph',
                'query_city_map',
                'sync_storyline_doc',
                'upsert_faction',
                'simulate_world_state',
                'upsert_favor',
                'upsert_flag',
                'upsert_mission',
                'upsert_npc',
                'upsert_world_patch',
                'upsert_world_rule',
                'validate_campaign'
            ].sort()
        );
        expect((await client.listResources()).resources.map((r) => r.uri).sort()).toEqual(
            [
                'studio://campaign/roster',
                'studio://schema',
                'studio://world/consequences',
                'studio://world/spots'
            ].sort()
        );
        expect((await client.listPrompts()).prompts.map((p) => p.name).sort()).toEqual(
            ['audit_campaign', 'author_dialogue_scene', 'design_mission_consequences', 'pitch_new_mission'].sort()
        );
    });

    it('studio://schema states the limits and the units an agent gets wrong', async () => {
        const s = await resource('studio://schema');
        expect(s.limits.maxChoices).toBe(4);
        expect(s.units.radiusPx).toMatch(/PIXELS/);
        expect(s.units.radiusTiles).toMatch(/TILES/);
        expect(s.units.add_wanted).toMatch(/HEAT POINTS/);
        expect(Object.keys(s.stepArchetypes)).toEqual(expect.arrayContaining(['go_to', 'escort', 'follow_npc']));
        expect(Object.keys(s.effectTypes)).toContain('add_wanted');
        expect(s.saveRules.structuralCodes).toContain('unknown-step-type');
        expect(s.examples.dialogue.dialogue.nodes).toBeTruthy();
        expect(s.missionTemplate.status).toBe('draft');
    });

    it('studio://world/spots places every landmark on the 96x96 grid, in a borough', async () => {
        const { spots } = await resource('studio://world/spots');
        expect(spots.map((s) => s.id)).toContain('harbor-drop');
        for (const s of spots) {
            expect(s.tx).toBeGreaterThanOrEqual(0);
            expect(s.tx).toBeLessThan(96);
            expect(s.ty).toBeGreaterThanOrEqual(0);
            expect(s.ty).toBeLessThan(96);
            expect(['downtown', 'parkside', 'midtown', 'harbor']).toContain(s.borough);
        }
    });

    it('studio://campaign/roster lists NPCs with moods and portrait art, flags and factions', async () => {
        const r = await resource('studio://campaign/roster');
        const mama = r.npcs.find((n) => n.id === 'mama-volta');
        expect(mama.moods).toContain('smirk');
        expect(Array.isArray(mama.portraitMoodsOnDisk)).toBe(true);
        expect(r.flags['faction.volta']).toBeTruthy();
        expect(r.factions.dentist.name).toBe('THE DENTIST');
    });
});

describe('studio mcp: reading', () => {
    it('summarises the missions, the unlock DAG and the issue counts', async () => {
        const o = await call('get_campaign_overview');
        expect(o.missions.map((m) => m.id)).toEqual(['act1.hookline', 'act1.pinkslip', 'act1.skyrun']);
        expect(o.edges).toEqual(
            expect.arrayContaining([
                { from: 'act1.pinkslip', to: 'act1.hookline', kind: 'req' },
                { from: 'act1.pinkslip', to: 'act1.hookline', kind: 'chain' }
            ])
        );
        expect(o.totals).toMatchObject({ missions: 3, errors: 0 });
    });

    it('get_mission returns the file, the sha-1 etag of its bytes and scoped issues', async () => {
        const m = await call('get_mission', { id: 'act1.pinkslip' });
        expect(m.mission.id).toBe('act1.pinkslip');
        expect(m.etag).toBe(sha1(await disk('missions/act1.pinkslip.json')));
        expect(m.issues).toEqual({ errors: [], warnings: [] });
        expect((await call('get_mission', { id: 'act9.nope' })).error).toBe('not-found');
    });

    it('rejects an id that tries to leave the data directory', async () => {
        for (const id of ['../npcs', '..', 'a/b', 'A', '%2e%2e']) {
            const r = await client
                .callTool({ name: 'get_mission', arguments: { id } })
                .catch(() => ({ isError: true }));
            expect([id, !!r.isError]).toEqual([id, true]);
        }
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

describe('studio mcp: city intelligence', () => {
    it('describes a tile and a rect', async () => {
        const t = await call('query_city_map', { op: 'tile', tx: 48, ty: 48 });
        expect(t).toMatchObject({ terrain: 'water', walkable: false, drivable: false });
        const r = await call('query_city_map', { op: 'rect', x0: 40, y0: 40, x1: 55, y1: 49 });
        expect(r.rows).toHaveLength(10);
        expect(r.rows.every((row) => row.length === 16)).toBe(true);
        expect((await call('query_city_map', { op: 'rect', x0: 0, y0: 0, x1: 40, y1: 40 })).error).toBe(
            'rect-too-large'
        );
    });

    it('snaps a rough point onto a walkable tile, a drivable pad or a traffic lane', async () => {
        const land = await call('query_city_map', { op: 'snap', tx: 48, ty: 48, mode: 'walk' });
        expect(land.found).toBe(true);
        const info = await call('query_city_map', { op: 'tile', tx: land.tx, ty: land.ty });
        expect(info.walkable).toBe(true);
        expect(land.ref).toEqual({ type: 'tile', tx: land.tx, ty: land.ty });
        const drive = await call('query_city_map', { op: 'snap', tx: 48, ty: 48, mode: 'drive' });
        expect((await call('query_city_map', { op: 'tile', tx: drive.tx, ty: drive.ty })).drivable).toBe(true);
        const road = await call('query_city_map', { op: 'snap', tx: 48, ty: 48, mode: 'road' });
        expect(['road', 'intersection']).toContain(road.terrain);
        // a point already valid snaps to itself
        expect((await call('query_city_map', { op: 'snap', tx: land.tx, ty: land.ty, mode: 'walk' })).distance).toBe(0);
    });

    it('filters landmarks by borough and kind', async () => {
        const all = await call('query_city_map', { op: 'landmarks' });
        const phones = await call('query_city_map', { op: 'landmarks', kind: 'payphone' });
        expect(phones.count).toBeGreaterThan(0);
        expect(phones.count).toBeLessThan(all.count);
        const harbor = await call('query_city_map', { op: 'landmarks', borough: 'harbor' });
        expect(harbor.landmarks.every((s) => s.borough === 'harbor')).toBe(true);
    });

    it('reports borough density, unused landmarks and dead zones, and where an NPC stands at each hour', async () => {
        await call('upsert_npc', {
            id: 'night-owl',
            npc: {
                name: 'NIGHT OWL',
                role: 'LOOKOUT',
                color: '#ffffff',
                faction: 'volta',
                portrait: null,
                moods: ['neutral'],
                defaultLocation: { type: 'landmark', id: 'harbor-drop' },
                schedule: [
                    {
                        startHour: 22,
                        endHour: 4,
                        location: { type: 'landmark', id: 'financial-plaza' },
                        activity: 'WATCHING'
                    }
                ]
            }
        });
        const night = await call('analyze_campaign_footprint', { hour: 23 });
        const day = await call('analyze_campaign_footprint', { hour: 15 });
        expect(night.npcsAt['night-owl']).toMatchObject({ activity: 'WATCHING', borough: 'downtown' });
        expect(day.npcsAt['night-owl'].activity).toBeNull();
        expect(day.npcsAt['night-owl'].tx).not.toBe(night.npcsAt['night-owl'].tx);
        expect(Object.keys(night.byBorough)).toEqual(['downtown', 'parkside', 'midtown', 'harbor']);
        expect(night.unusedSpots.length).toBeGreaterThan(0);
        expect(night.deadZones.length).toBeGreaterThan(0);
        expect(night.spotUse['harbor-drop']).toBeGreaterThan(0);
    });
});

describe('studio mcp: authoring', () => {
    it('creates a mission with no positions: every node gets one, none overlap, issues come back inline', async () => {
        const r = await call('upsert_mission', { mission: NEW() });
        expect(r).toMatchObject({ ok: true, created: true });
        expect(r.issues.errors).toEqual([]);
        expect(r.positioned).toEqual(
            expect.arrayContaining(['ENTRY', 'a', 'b', 'c', 'dialogue:intro/open', 'dialogue:intro/done'])
        );
        const m = await json('missions/act2.test_job.json');
        const ps = positions(m);
        expect(Object.values(ps).every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))).toBe(true);
        expect(overlap(ps)).toBe(false);
        expect(new Set(Object.values(ps).map((p) => `${p.x},${p.y}`)).size).toBe(4);
        // the file is the canonical Prettier form, and the returned etag is its hash
        expect(r.etag).toBe(sha1(await disk('missions/act2.test_job.json')));
        expect((await disk('missions/act2.test_job.json')).endsWith('}\n')).toBe(true);
        expect(Object.keys(m).slice(0, 4)).toEqual(['schemaVersion', 'id', 'title', 'act']);
        expect(r.delta.newCount).toBeGreaterThanOrEqual(0);
    });

    it('layout:none leaves the nodes unpositioned', async () => {
        const r = await call('upsert_mission', { mission: NEW(), layout: 'none' });
        expect(r.positioned).toEqual([]);
        expect((await json('missions/act2.test_job.json')).steps.nodes.a.ui).toBeUndefined();
    });

    it('needs the etag to replace a mission, 409s a stale one, and rejects structural errors without writing', async () => {
        const { mission, etag } = await call('get_mission', { id: 'act1.pinkslip' });
        const noTag = await call('upsert_mission', { mission });
        expect(noTag).toMatchObject({ isError: true, error: 'etag-required', etag });
        const stale = await call('upsert_mission', { mission, etag: '"deadbeef"' });
        expect(stale).toMatchObject({ isError: true, error: 'conflict', etag });
        const before = await disk('missions/act1.pinkslip.json');
        const bad = structuredClone(mission);
        bad.steps.nodes.steal.type = 'teleport';
        const rejected = await call('upsert_mission', { mission: bad, etag });
        expect(rejected).toMatchObject({ isError: true, error: 'schema' });
        expect(codes(rejected.issues.errors)).toContain('unknown-step-type');
        expect(await disk('missions/act1.pinkslip.json')).toBe(before);
    });

    it('saves a draft with reference problems and reports them so the agent can fix them next turn', async () => {
        const m = NEW();
        m.steps.nodes.b.at.id = 'nowhere';
        m.steps.nodes.c.next = 'ghost';
        m.rewards.effects = [{ type: 'set_flag', key: 'faction.typo', value: 1 }];
        const r = await call('upsert_mission', { mission: m });
        expect(r.ok).toBe(true);
        expect(codes(r.issues.errors)).toEqual(
            expect.arrayContaining(['unknown-landmark', 'unknown-step', 'unknown-flag'])
        );
        expect(r.issues.errors.find((i) => i.code === 'unknown-landmark').path).toBe(
            '/missions/act2.test_job/steps/nodes/b/at/id'
        );
        expect(r.delta.newCount).toBeGreaterThan(0);
        const fixed = await call('patch_mission_graph', {
            missionId: 'act2.test_job',
            ops: [
                { op: 'upsert_step', id: 'b', step: { at: { type: 'landmark', id: 'financial-plaza' } }, merge: true },
                { op: 'upsert_step', id: 'c', step: { next: null }, merge: true },
                { op: 'set_fields', fields: { rewards: { cash: 100, effects: [] } } }
            ]
        });
        expect(fixed.issues.errors).toEqual([]);
        expect(fixed.delta.resolved).toBeGreaterThanOrEqual(3);
    });

    it('patches one step and one edge without touching positions that already exist', async () => {
        await call('upsert_mission', { mission: NEW() });
        const before = await json('missions/act2.test_job.json');
        const r = await call('patch_mission_graph', {
            missionId: 'act2.test_job',
            ops: [
                {
                    op: 'upsert_step',
                    id: 'd',
                    step: {
                        type: 'go_to',
                        objective: 'EXTRA',
                        at: { type: 'landmark', id: 'export-board' },
                        next: null
                    }
                },
                { op: 'connect', from: 'c', to: 'd' }
            ]
        });
        expect(r).toMatchObject({ ok: true, positioned: ['d'] });
        const after = await json('missions/act2.test_job.json');
        expect(after.steps.nodes.c.next).toBe('d');
        for (const id of ['a', 'b', 'c']) expect(after.steps.nodes[id].ui).toEqual(before.steps.nodes[id].ui);
        expect(after.steps.ui).toEqual(before.steps.ui);
        expect(overlap(positions(after))).toBe(false);
        expect(r.issues.errors).toEqual([]);
    });

    it('remove_step rewires the edges around it', async () => {
        await call('upsert_mission', { mission: NEW() });
        const r = await call('patch_mission_graph', {
            missionId: 'act2.test_job',
            ops: [{ op: 'remove_step', id: 'b' }]
        });
        expect(r.ok).toBe(true);
        const m = await json('missions/act2.test_job.json');
        expect(Object.keys(m.steps.nodes)).toEqual(['a', 'c']);
        expect(m.steps.nodes.a.next).toBeNull();
    });

    it('is all-or-nothing: a failing op names its index and writes nothing', async () => {
        await call('upsert_mission', { mission: NEW() });
        const before = await disk('missions/act2.test_job.json');
        const r = await call('patch_mission_graph', {
            missionId: 'act2.test_job',
            ops: [
                {
                    op: 'upsert_step',
                    id: 'zz',
                    step: { type: 'go_to', at: { type: 'landmark', id: 'harbor-drop' }, next: null }
                },
                { op: 'remove_step', id: 'does_not_exist' }
            ]
        });
        expect(r).toMatchObject({ isError: true, error: 'op-failed', index: 1, op: 'remove_step' });
        expect(await disk('missions/act2.test_job.json')).toBe(before);
    });

    it('builds and edits dialogue; a fifth choice is reported inline and nodes without ui are placed', async () => {
        await call('upsert_mission', { mission: NEW() });
        const choices = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id.toUpperCase(), next: 'done' }));
        const r = await call('patch_mission_graph', {
            missionId: 'act2.test_job',
            ops: [
                {
                    op: 'upsert_dialogue_node',
                    key: 'intro',
                    nodeId: 'open',
                    node: { speaker: 'mama-volta', mood: 'smirk', lines: ['PICK.'], choices }
                },
                {
                    op: 'upsert_dialogue_node',
                    key: 'intro',
                    nodeId: 'extra',
                    node: { speaker: 'mama-volta', mood: 'angry', lines: ['HEY.'], next: 'done' }
                }
            ]
        });
        expect(r.ok).toBe(true);
        expect(codes(r.issues.errors)).toContain('too-many-choices');
        expect(r.positioned).toContain('dialogue:intro/extra');
        expect((await json('missions/act2.test_job.json')).dialogues.intro.nodes.extra.ui).toBeTruthy();
    });

    it('pins the version: a patch with an old etag conflicts, and two racing patches cannot both win', async () => {
        const { etag } = await call('get_mission', { id: 'act1.pinkslip' });
        const set = (title) => ({ missionId: 'act1.pinkslip', etag, ops: [{ op: 'set_fields', fields: { title } }] });
        const [x, y] = await Promise.all([
            call('patch_mission_graph', set('ONE')),
            call('patch_mission_graph', set('TWO'))
        ]);
        expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
        expect([x, y].find((r) => !r.ok)).toMatchObject({ error: 'conflict' });
        expect((await call('patch_mission_graph', set('THREE'))).error).toBe('conflict');
    });

    it('deletes a mission only when it is the only op and the etag is right', async () => {
        await call('upsert_mission', { mission: NEW() });
        const { etag } = await call('get_mission', { id: 'act2.test_job' });
        expect(
            (await call('patch_mission_graph', { missionId: 'act2.test_job', ops: [{ op: 'delete_mission' }] })).error
        ).toBe('etag-required');
        expect(
            (
                await call('patch_mission_graph', {
                    missionId: 'act2.test_job',
                    etag: '"x"',
                    ops: [{ op: 'delete_mission' }]
                })
            ).error
        ).toBe('conflict');
        expect(
            await call('patch_mission_graph', { missionId: 'act2.test_job', etag, ops: [{ op: 'delete_mission' }] })
        ).toMatchObject({ ok: true, deleted: 'act2.test_job' });
        expect(await readdir(join(dir, 'missions'))).not.toContain('act2.test_job.json');
    });

    it('auto_layout_graph: missing keeps positions, all rewrites them, campaign writes mission.ui', async () => {
        await call('upsert_mission', { mission: NEW(), layout: 'none' });
        const placed = await call('auto_layout_graph', { target: 'steps', missionId: 'act2.test_job' });
        expect(placed.positioned.sort()).toEqual(['ENTRY', 'a', 'b', 'c']);
        const m = await json('missions/act2.test_job.json');
        m.steps.nodes.a.ui = { x: 900, y: 900 }; // hand-moved
        await writeFile(join(dir, 'missions', 'act2.test_job.json'), JSON.stringify(m));
        expect((await call('auto_layout_graph', { target: 'steps', missionId: 'act2.test_job' })).positioned).toEqual(
            []
        );
        expect((await json('missions/act2.test_job.json')).steps.nodes.a.ui).toEqual({ x: 900, y: 900 });
        expect(
            (await call('auto_layout_graph', { target: 'steps', missionId: 'act2.test_job', mode: 'all' })).positioned
        ).toHaveLength(4);
        expect((await json('missions/act2.test_job.json')).steps.nodes.a.ui).not.toEqual({ x: 900, y: 900 });
        const dlg = await call('auto_layout_graph', {
            target: 'dialogue',
            missionId: 'act2.test_job',
            dialogueKey: 'intro',
            mode: 'all'
        });
        expect(dlg.positioned.sort()).toEqual(['done', 'open']);
        const macro = await call('auto_layout_graph', { target: 'campaign' });
        expect(macro.placed).toBe(4);
        expect((await json('missions/act1.pinkslip.json')).ui).toEqual(
            expect.objectContaining({ x: expect.any(Number) })
        );
    });
});

describe('studio mcp: registries', () => {
    it('adds, merges and removes an NPC with an etag check', async () => {
        const npc = {
            name: 'TEST NPC',
            role: 'WITNESS',
            color: '#ffffff',
            faction: 'volta',
            portrait: null,
            moods: ['neutral'],
            defaultLocation: null,
            schedule: []
        };
        const added = await call('upsert_npc', { id: 'witness', npc });
        expect(added).toMatchObject({ ok: true, created: 'witness' });
        expect((await json('npcs.json')).npcs.witness.name).toBe('TEST NPC');
        expect((await call('upsert_npc', { id: 'witness', npc: { role: 'SNITCH' }, merge: true })).updated).toBe(
            'witness'
        );
        expect((await json('npcs.json')).npcs.witness).toMatchObject({ role: 'SNITCH', name: 'TEST NPC' });
        expect((await call('upsert_npc', { id: 'witness', npc, etag: '"old"' })).error).toBe('conflict');
        expect((await call('upsert_npc', { id: 'witness', remove: true })).removed).toBe('witness');
        expect((await json('npcs.json')).npcs.witness).toBeUndefined();
        expect((await call('upsert_npc', { id: 'witness', remove: true })).error).toBe('not-found');
    });

    it('a flag a mission needs resolves its error; removing one that is in use shows the breakage in the delta', async () => {
        const removed = await call('upsert_flag', { key: 'faction.volta', remove: true });
        expect(removed.ok).toBe(true);
        expect(removed.delta.newIssues.map((i) => i.code)).toContain('unknown-flag');
        const back = await call('upsert_flag', {
            key: 'faction.volta',
            flag: { type: 'number', default: 0, description: 'back' }
        });
        expect(back.delta.resolved).toBeGreaterThan(0);
        expect(back.delta.newCount).toBe(0);
    });

    it('registers a faction and refuses a structurally broken registry', async () => {
        expect((await call('upsert_faction', { id: 'gulls', faction: { name: 'GULLS', color: '#aabbcc' } })).ok).toBe(
            true
        );
        expect((await json('factions.json')).factions.gulls.name).toBe('GULLS');
        expect((await call('upsert_faction', { id: 'x' })).error).toBe('missing-argument');
    });
});

describe('studio mcp: validate and docs', () => {
    it('validates a draft without writing, and scopes and filters the issues', async () => {
        const { mission } = await call('get_mission', { id: 'act1.pinkslip' });
        const draft = structuredClone(mission);
        draft.steps.nodes.deliver.at.id = 'nowhere';
        const before = await disk('missions/act1.pinkslip.json');
        const r = await call('validate_campaign', { draft: { missions: { 'act1.pinkslip': draft } } });
        expect(r.draft).toBe(true);
        expect(codes(r.issues)).toContain('unknown-landmark');
        expect(r.totals.errors).toBeGreaterThan(0);
        expect(await disk('missions/act1.pinkslip.json')).toBe(before);
        expect((await call('validate_campaign', {})).totals.errors).toBe(0);
        expect(
            (
                await call('validate_campaign', {
                    draft: { missions: { 'act1.pinkslip': draft } },
                    missionId: 'act1.skyrun'
                })
            ).issues
        ).toEqual([]);
    });

    it('placement warnings from the real grid reach the agent', async () => {
        const m = NEW();
        m.steps.nodes.a.at = { type: 'tile', tx: 48, ty: 48 }; // the river
        const r = await call('upsert_mission', { mission: m });
        expect(r.issues.warnings.map((i) => i.code)).toContain('loc-solid');
    });

    it('sync_storyline_doc reports stale after an edit and ok after the sync', async () => {
        expect((await call('sync_storyline_doc', { check: true })).status).toBe('ok');
        await call('patch_mission_graph', {
            missionId: 'act1.pinkslip',
            ops: [{ op: 'set_fields', fields: { title: 'PINK SLIP II' } }]
        });
        expect((await call('sync_storyline_doc', { check: true })).status).toBe('stale');
        expect(await call('sync_storyline_doc')).toMatchObject({ ok: true, status: 'ok', written: true });
        expect(await readFile(docs, 'utf8')).toContain('PINK SLIP II');
        expect((await call('sync_storyline_doc', { check: true })).status).toBe('ok');
    });

    it('sync_storyline_doc refuses a campaign with validation errors', async () => {
        const m = NEW();
        m.steps.nodes.a.type = 'go_to';
        m.steps.nodes.a.next = 'ghost';
        await call('upsert_mission', { mission: m });
        expect((await call('sync_storyline_doc')).error).toBe('invalid-campaign');
    });
});

describe('studio mcp: prompts', () => {
    it('pitch_new_mission grounds the brainstorm in unused landmarks, contacts and flags', async () => {
        const p = await client.getPrompt({ name: 'pitch_new_mission', arguments: { borough: 'harbor' } });
        const t = p.messages[0].content.text;
        expect(t).toContain('Landmarks no mission uses');
        expect(t).toContain('mama-volta');
        expect(t).toContain('faction.volta');
    });

    it('author_dialogue_scene injects the speaker, the moods and the four-choice rule', async () => {
        const p = await client.getPrompt({
            name: 'author_dialogue_scene',
            arguments: { missionId: 'act1.pinkslip', speakerId: 'mama-volta' }
        });
        const t = p.messages[0].content.text;
        expect(t).toContain('at most 4 choices');
        expect(t).toContain('smirk');
        expect(t).toContain('MAMA VOLTA');
        await expect(
            client.getPrompt({
                name: 'author_dialogue_scene',
                arguments: { missionId: 'act1.pinkslip', speakerId: 'nobody' }
            })
        ).rejects.toThrow();
    });

    it('audit_campaign carries the unlock bottlenecks, borough balance and warnings by code', async () => {
        const t = (await client.getPrompt({ name: 'audit_campaign', arguments: {} })).messages[0].content.text;
        expect(t).toContain('Unlock bottlenecks');
        expect(t).toContain('Borough balance');
        expect(t).toContain('act1.pinkslip');
    });
});

describe('studio mcp: the stdio entry', () => {
    it('speaks clean JSON-RPC on stdout (nothing else may print there) against STUDIO_DATA_DIR', async () => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [join(ROOT, 'studio', 'mcp', 'index.mjs')],
            env: { ...process.env, STUDIO_DATA_DIR: dir, STUDIO_DOCS_FILE: docs },
            stderr: 'pipe'
        });
        const child = new Client({ name: 'stdio-test', version: '1' });
        await child.connect(transport);
        try {
            expect((await child.listTools()).tools.length).toBe(16);
            const r = await child.callTool({ name: 'get_campaign_overview', arguments: {} });
            expect(r.structuredContent.totals.missions).toBe(3);
            const w = await child.callTool({ name: 'upsert_mission', arguments: { mission: NEW() } });
            expect(w.structuredContent.created).toBe(true);
            expect(await readdir(join(dir, 'missions'))).toContain('act2.test_job.json'); // wrote to the temp dir, not the fixture
        } finally {
            await child.close();
        }
    }, 60_000);
});

describe('studio mcp: world consequences', () => {
    const FLAG = { type: 'flag', key: 'faction.volta' };
    const ALLEY = { x0: 3, y0: 20, x1: 5, y1: 20 };

    it('studio://schema describes the consequence files and studio://world/consequences lists every target', async () => {
        const s = await resource('studio://schema');
        expect(s.effectTypes.add_apb.fields.model.kind).toBe('vehicle');
        expect(s.consequences.vehicleModels).toContain('hellcrab');
        expect(s.consequences.patchRules.join(' ')).toMatch(/rubble_alley/);
        const c = await resource('studio://world/consequences');
        const ids = c.services.map((x) => x.id);
        expect(ids).toEqual(
            expect.arrayContaining(['safehouse:sh-harbor', 'bay:spray-parkside', 'bay:bomb-harbor', 'shop:gun-w'])
        );
        expect(c.bridges.map((b) => b.id)).toEqual(['bridge:22', 'bridge:70']);
        expect(c.compounds.map((x) => x.id)).toContain('precinct-east');
        expect(c.world.patches['hookline-scar']).toBeDefined();
    });

    it('query_city_map: check_patch_rect, and the new landmark kinds', async () => {
        const ok = await call('query_city_map', { op: 'check_patch_rect', ...ALLEY, mode: 'rubble_alley' });
        expect(ok).toMatchObject({ ok: true, legal: true, connects: { axis: 'x' } });
        expect(ok.ascii).toBe('BBB');
        const bad = await call('query_city_map', {
            op: 'check_patch_rect',
            x0: 2,
            y0: 19,
            x1: 2,
            y1: 21,
            mode: 'crater'
        });
        expect(bad.legal).toBe(false);
        expect(bad.illegal[0].reason).toMatch(/road/);
        expect(bad.ascii).toBe('X\nX\nX');
        const svc = await call('query_city_map', { op: 'landmarks', kind: 'service' });
        expect(svc.landmarks.map((l) => l.id)).toContain('shop:gun-e');
        expect((await call('query_city_map', { op: 'landmarks', kind: 'bridge' })).count).toBe(2);
    });

    it('simulate_world_state: nothing in a new game, the scar, the trap and the relocated NPC after the flags', async () => {
        const start = await call('simulate_world_state', {});
        expect(start).toMatchObject({ ok: true, patches: [], checkpoints: [], services: [] });
        expect(start.favors.unlocked).toEqual([]);
        const after = await call('simulate_world_state', {
            flags: { 'faction.volta': 1, 'faction.dentist': 1 },
            completedMissions: ['act1.hookline'],
            hour: 14
        });
        expect(after.patches.map((p) => p.id)).toEqual(['hookline-scar']);
        expect(after.checkpoints).toEqual(['harbor-bridge-70-east']);
        expect(after.services.find((s) => s.id === 'bay:spray-parkside').modes).toEqual(['trap']);
        expect(after.gates[0]).toMatchObject({ id: 'precinct-east-yard', state: 'hostile' });
        expect(after.favors.unlocked).toEqual(['volta-clean-car']);
        expect(after.favors.revoked).toEqual(['dentist-bridge']);
        const dentist = after.npcs.find((n) => n.id === 'the-dentist');
        expect(dentist).toMatchObject({ branch: 'conditional', landmark: 'safehouse:sh-harbor' });
        expect(start.npcs.find((n) => n.id === 'the-dentist').branch).toBe('default');
    });

    it('upsert_world_patch writes through the guards: etag, issues, delta, live-sync file', async () => {
        const patch = { label: 'p', when: FLAG, rect: ALLEY, mode: 'rubble_alley' };
        const made = await call('upsert_world_patch', { id: 'p1', patch });
        expect(made).toMatchObject({ ok: true, created: 'p1' });
        expect(made.issues.errors).toEqual([]);
        expect((await json('world.json')).patches.p1.mode).toBe('rubble_alley');
        const stale = await call('upsert_world_patch', { id: 'p1', patch, etag: '"old"' });
        expect(stale.error).toBe('conflict');
        // an illegal rect is saved as a draft and reported, with the reason
        const road = await call('upsert_world_patch', {
            id: 'p2',
            patch: { ...patch, rect: { x0: 2, y0: 19, x1: 2, y1: 21 }, mode: 'crater' }
        });
        expect(road.ok).toBe(true);
        expect(codes(road.issues.errors)).toContain('patch-illegal-tile');
        expect(codes(road.delta.newIssues)).toContain('patch-illegal-tile');
        expect((await call('upsert_world_patch', { id: 'p2', remove: true })).removed).toBe('p2');
    });

    it('upsert_world_rule and upsert_favor, and a structural mistake is refused', async () => {
        const rule = await call('upsert_world_rule', {
            collection: 'serviceRules',
            id: 'extort',
            rule: { label: 'x', when: FLAG, target: { kind: 'spray', borough: 'midtown' }, mode: 'extort', priceMul: 2 }
        });
        expect(rule).toMatchObject({ ok: true, created: 'extort' });
        const bad = await call('upsert_world_rule', {
            collection: 'serviceRules',
            id: 'bad',
            rule: { label: 'x', when: FLAG, target: { id: 'bay:nowhere' }, mode: 'trap' }
        });
        expect(codes(bad.issues.errors)).toContain('unknown-service');
        const fav = await call('upsert_favor', {
            id: 'f1',
            favor: {
                title: 'T',
                contactId: 'the-dentist',
                description: 'd',
                unlockWhen: FLAG,
                cost: 10,
                cooldownSec: 60,
                action: { type: 'clear_apb' }
            }
        });
        expect(fav).toMatchObject({ ok: true, created: 'f1' });
        const refused = await call('upsert_world_patch', {
            id: 'p3',
            patch: { label: 'p', when: { type: 'sunny' }, rect: ALLEY, mode: 'crater' }
        });
        expect(refused.error).toBe('schema');
        expect((await json('world.json')).patches.p3).toBeUndefined();
    });

    it('upsert_npc accepts a schedule branch with a `when`', async () => {
        const npc = (await json('npcs.json')).npcs['cousin-ricky'];
        const next = {
            ...npc,
            schedule: [
                { startHour: 0, endHour: 0, location: { type: 'landmark', id: 'safehouse:sh-harbor' }, when: FLAG }
            ]
        };
        const r = await call('upsert_npc', { id: 'cousin-ricky', npc: next });
        expect(r.ok).toBe(true);
        expect(codes(r.issues.errors)).not.toContain('schedule-overlap');
        expect((await json('npcs.json')).npcs['cousin-ricky'].schedule[0].when).toEqual(FLAG);
    });

    it('get_mission and get_campaign_overview carry the consequence lineage', async () => {
        const m = await call('get_mission', { id: 'act1.pinkslip' });
        const rules = m.consequences.activates.map((a) => `${a.collection}/${a.id}`);
        expect(rules).toEqual(expect.arrayContaining(['checkpoints/harbor-bridge-70-east', 'favors/volta-clean-car']));
        expect(m.consequences.revokes.map((a) => a.id)).toContain('dentist-bridge');
        const ov = await call('get_campaign_overview');
        expect(ov.missions.find((x) => x.id === 'act1.pinkslip').consequenceCount).toBeGreaterThan(2);
        expect(ov.orphanRules).toEqual([]);
        await call('upsert_world_rule', {
            collection: 'checkpoints',
            id: 'dead',
            rule: {
                label: 'd',
                when: { type: 'flag', key: 'faction.volta' },
                at: { tx: 10, ty: 22 },
                scan: ['wanted'],
                heat: 1
            }
        });
        await call('upsert_flag', { key: 'never.set', flag: { type: 'number', default: 0, description: 'x' } });
        await call('upsert_world_rule', {
            collection: 'checkpoints',
            id: 'dead',
            merge: true,
            rule: { when: { type: 'flag', key: 'never.set' } }
        });
        expect((await call('get_campaign_overview')).orphanRules).toEqual(['checkpoints/dead']);
    });

    it('the design_mission_consequences prompt hands over real ids and legality rules', async () => {
        const p = await client.getPrompt({
            name: 'design_mission_consequences',
            arguments: { missionId: 'act1.hookline' }
        });
        const text = p.messages[0].content.text;
        expect(text).toMatch(/bay:spray-parkside/);
        expect(text).toMatch(/check_patch_rect/);
        expect(text).toMatch(/hookline-scar/);
        const audit = await client.getPrompt({ name: 'audit_campaign', arguments: {} });
        expect(audit.messages[0].content.text).toMatch(/consequence coverage/);
    });
});

describe('studio mcp: cutscene steps', () => {
    const CUT = () => {
        const m = NEW();
        m.id = 'act2.cut';
        m.steps.nodes.a = {
            type: 'cutscene',
            objective: 'OPENER',
            durationSec: 10,
            spawn: {
                car: { entity: 'vehicle', model: 'blitz', at: { type: 'tile', tx: 28, ty: 30 }, angle: 0 },
                goon: { entity: 'ped', model: 'gangster', at: { type: 'tile', tx: 30, ty: 30 } }
            },
            camera: [
                { atSec: 0, target: { type: 'tile', tx: 28, ty: 30 }, zoom: 0.8 },
                { atSec: 6, target: 'car', zoom: 1 },
                { atSec: 9, target: 'player', zoom: 'auto' }
            ],
            beats: [
                {
                    atSec: 4,
                    type: 'drive',
                    handle: 'car',
                    path: [
                        { type: 'tile', tx: 34, ty: 30 },
                        { type: 'tile', tx: 40, ty: 30 }
                    ],
                    speedPx: 300,
                    then: 'cruise'
                },
                { atSec: 5, type: 'effects', effects: [{ type: 'set_flag', key: 'faction.volta', value: 1 }] },
                { atSec: 5.5, type: 'seat_player', handle: 'car' }
            ],
            handoff: { player: 'car', effects: [{ type: 'set_wanted', stars: 1 }], retry: { tailSec: 2 } },
            next: 'b'
        };
        return m;
    };

    it('studio://schema describes the cutscene: beats, easings, hand-off rules and a worked example', async () => {
        const s = await resource('studio://schema');
        expect(Object.keys(s.stepArchetypes)).toContain('cutscene');
        expect(Object.keys(s.cutscene.beats)).toEqual(
            expect.arrayContaining([
                'caption',
                'drive',
                'walk',
                'seat_player',
                'gunfire',
                'explode',
                'despawn',
                'effects'
            ])
        );
        expect(s.cutscene.easings).toEqual(['linear', 'in', 'out', 'inOut']);
        expect(s.cutscene.handoffRules.join(' ')).toMatch(/EVERY exit path/);
        expect(s.cutscene.example.handoff.effects[0].type).toBe('lift_bridge');
        expect(Object.keys(s.effectTypes)).toContain('lift_bridge');
        expect(s.cutscene.forbiddenOnStep).toContain('timerSec');
    });

    it('upsert_mission accepts a cutscene and a beat set_flag shows up in the consequence lineage', async () => {
        const r = await call('upsert_mission', { mission: CUT() });
        expect(r.ok).toBe(true);
        expect(codes(r.issues.errors)).toEqual([]);
        const m = await call('get_mission', { id: 'act2.cut' });
        const rules = m.consequences.activates.map((a) => `${a.collection}/${a.id}`);
        expect(rules).toContain('checkpoints/harbor-bridge-70-east'); // set by a beat effect, found all the same
        expect((await json('missions/act2.cut.json')).steps.nodes.a.beats).toHaveLength(3);
    });

    it('patch_mission_graph upsert_step replaces a cutscene, and bad ones come back with cutscene-* issues (saved as a draft)', async () => {
        await call('upsert_mission', { mission: CUT() });
        const bad = CUT().steps.nodes.a;
        bad.beats[0].atSec = 99;
        bad.timerSec = 5;
        const r = await call('patch_mission_graph', {
            missionId: 'act2.cut',
            ops: [{ op: 'upsert_step', id: 'a', step: bad }]
        });
        expect(r.ok).toBe(true);
        expect(codes(r.issues.errors)).toEqual(expect.arrayContaining(['cutscene-bad-time', 'cutscene-modifier']));
        expect((await json('missions/act2.cut.json')).steps.nodes.a.timerSec).toBe(5);
    });

    it("analyze_campaign_footprint counts a cutscene's camera points and every waypoint of its paths", async () => {
        const before = await call('analyze_campaign_footprint', {});
        await call('upsert_mission', { mission: CUT() });
        const after = await call('analyze_campaign_footprint', {});
        const sum = (f, k) => Object.values(f.byBorough).reduce((n, b) => n + b[k], 0);
        expect(sum(after, 'cameraPoints') - sum(before, 'cameraPoints')).toBe(2); // the tile target and the car's spawn
        expect(sum(after, 'pathPoints') - sum(before, 'pathPoints')).toBe(3); // spawn + 2 waypoints
        expect(sum(after, 'spawns') - sum(before, 'spawns')).toBe(2);
    });
});
