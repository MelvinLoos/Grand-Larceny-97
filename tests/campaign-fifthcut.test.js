import { describe, expect, it } from 'vitest';
import { TILE } from '../src/config.js';
import { evaluateWorld } from '../src/sim/consequences/evaluate.js';
import { inTimeWindow } from '../src/sim/missions/conditions.js';
import { validateCampaign } from '../src/sim/missions/validate.js';
import { createNodeDeps } from '../studio/server/node-deps.js';
import { readFileSync, readdirSync } from 'node:fs';
import { boot } from './harness.js';

// "The Fifth Cut" as shipped in src/data: the real campaign's own invariants. The engine tests run on the frozen
// placeholder campaign (tests/fixtures/campaign); nothing here names a placeholder id.

const DATA = new URL('../src/data/', import.meta.url);
const read = (rel) => JSON.parse(readFileSync(new URL(rel, DATA), 'utf8'));
const raw = () => ({
    npcs: read('npcs.json'),
    flags: read('flags.json'),
    factions: read('factions.json'),
    world: read('world.json'),
    favors: read('favors.json'),
    missions: Object.fromEntries(
        readdirSync(new URL('missions/', DATA))
            .filter((f) => f.endsWith('.json'))
            .map((f) => [f.slice(0, -5), read(`missions/${f}`)])
    )
});
const CAST = ['bishop', 'gavin', 'kowalski', 'sal', 'mama_velvet', 'candy', 'sterling', 'nick'];
const ACT1 = [
    'act1.fifth-cut',
    'act1.morning-after',
    'act1.crane-log',
    'act1.club-tape',
    'act1.transfer-slip',
    'act1.fall-guy'
];
const DT = 1 / 60;
const secs = (s) => Math.round(s / DT);

describe('the shipped campaign', () => {
    it('validates with zero errors and zero warnings against the real city', async () => {
        const world = await createNodeDeps().getWorld();
        const issues = validateCampaign(raw(), world);
        expect(issues.map((i) => `${i.severity}:${i.code}@${i.path}`)).toEqual([]);
    });

    it('speaks only through the eight portrait characters (plus the radio)', () => {
        const { npcs } = read('npcs.json');
        expect(Object.keys(npcs).sort()).toEqual([...CAST, 'dispatcher'].sort());
        for (const id of CAST) expect(npcs[id].portrait).toBe(id);
        expect(new Set(Object.values(read('factions.json').factions).map((f) => f.name)).size).toBe(4);
        const used = new Set();
        for (const m of Object.values(raw().missions)) {
            used.add(m.giverId);
            for (const d of Object.values(m.dialogues ?? {}))
                for (const n of Object.values(d.nodes)) used.add(n.speaker);
        }
        for (const id of used) expect(Object.keys(npcs)).toContain(id);
    });

    it('lists only the moods the portrait art has on disk', () => {
        const dir = new URL('../src/assets/sprites/portraits/', import.meta.url);
        const onDisk = {};
        for (const f of readdirSync(dir)) {
            const m = /^(.+)__([a-z]+)\.png$/.exec(f);
            if (m) (onDisk[m[1]] ??= []).push(m[2]);
        }
        for (const [id, n] of Object.entries(read('npcs.json').npcs)) {
            if (!n.portrait) continue;
            expect(onDisk[n.portrait], id).toBeDefined();
            for (const mood of n.moods) expect(onDisk[n.portrait], `${id} ${mood}`).toContain(mood);
        }
    });

    it('is exactly the six Act 1 missions, all live, with the fall-guy bottleneck needing the other five', () => {
        const { missions } = raw();
        expect(Object.keys(missions).sort()).toEqual([...ACT1].sort());
        for (const m of Object.values(missions)) {
            expect(m.act).toBe(1);
            expect(m.status).toBe('live');
        }
        const need = JSON.stringify(missions['act1.fall-guy'].unlockConditions);
        for (const id of ACT1.filter((x) => x !== 'act1.fall-guy')) expect(need).toContain(id);
    });
});

describe('npc schedules', () => {
    it('stand on walkable tiles, and every NPC a mission points at has a schedule', async () => {
        const sim = await boot(1997, { populate: false });
        const spots = await import('../src/sim/missions/spots.js');
        const { tileInfo } = await import('../studio/server/city.js');
        const npcs = raw().npcs.npcs;
        const scheduled = (id) => npcs[id]?.schedule?.length > 0;
        for (const [id, n] of Object.entries(npcs)) {
            for (const s of n.schedule) {
                const p = spots.resolveLocation(s.location);
                expect(p, `${id} ${JSON.stringify(s.location)}`).not.toBeNull();
                const t = tileInfo(Math.floor(p.x / TILE), Math.floor(p.y / TILE));
                expect(t.walkable, `${id} ${JSON.stringify(s.location)}`).toBe(true);
            }
        }
        for (const m of Object.values(raw().missions)) {
            if (m.startTrigger.type === 'npc') expect(scheduled(m.startTrigger.npcId), m.id).toBe(true);
            for (const st of Object.values(m.steps.nodes)) if (st.npcId) expect(scheduled(st.npcId), m.id).toBe(true);
        }
        void sim;
    });

    it('keep every NPC at least 14 tiles from the player spawn between 16:00 and 06:00 (golden + park soak safety)', async () => {
        const sim = await boot(1997, { populate: false });
        const spots = await import('../src/sim/missions/spots.js');
        const sp = sim.city.LANDMARKS.playerSpawn;
        const night = Array.from({ length: 28 }, (_, i) => (16 + i * 0.5) % 24); // 16:00 .. 05:30
        for (const [id, n] of Object.entries(raw().npcs.npcs)) {
            for (const s of n.schedule) {
                if (!night.some((h) => inTimeWindow(h, s.startHour, s.endHour))) continue;
                const p = spots.resolveLocation(s.location);
                expect(Math.hypot(p.x - sp.x, p.y - sp.y) / TILE, `${id} ${JSON.stringify(s)}`).toBeGreaterThanOrEqual(
                    14
                );
            }
            const d = spots.resolveLocation(n.defaultLocation);
            if (d) expect(Math.hypot(d.x - sp.x, d.y - sp.y) / TILE, `${id} default`).toBeGreaterThanOrEqual(9);
        }
    });
});

describe('world rules', () => {
    it('are all inert in a new game', async () => {
        await boot(1997, { populate: false });
        const { defs } = await import('../src/sim/consequences/data.js');
        const { SERVICE_CATALOGUE } = await import('../src/sim/consequences/world.js').catch(() => ({}));
        const e = evaluateWorld(
            defs,
            { flags: {}, done: () => false, rep: {}, cash: 0, hour: 12 },
            SERVICE_CATALOGUE ?? []
        );
        expect(e.patches).toEqual([]);
        expect(e.checkpoints).toEqual([]);
        expect(e.favors.unlocked).toEqual([]);
        expect(Object.values(e.gates).every((g) => !g.open && !g.hostile)).toBe(true);
    });

    it('every rule, patch, checkpoint and favor is reachable by Act 1 flags and missions', () => {
        const { world, favors, flags, missions } = raw();
        const setBy = new Set();
        const scan = (e) => {
            if (Array.isArray(e)) e.forEach(scan);
            else if (e && typeof e === 'object') {
                if (e.type === 'set_flag') setBy.add(e.key);
                Object.values(e).forEach(scan);
            }
        };
        scan(missions);
        const keysIn = (c, out = new Set()) => {
            if (!c || typeof c !== 'object') return out;
            if (c.type === 'flag') out.add(c.key);
            for (const v of Object.values(c)) keysIn(v, out);
            return out;
        };
        for (const [kind, table] of Object.entries({ ...world, favors: favors.favors })) {
            if (!table || typeof table !== 'object' || typeof table.schemaVersion === 'number') continue;
            for (const [id, rule] of Object.entries(table)) {
                for (const k of keysIn({ ...rule })) {
                    expect(Object.keys(flags.flags), `${kind}.${id} reads ${k}`).toContain(k);
                    expect([...setBy], `${kind}.${id} reads ${k}`).toContain(k);
                }
            }
        }
        // no loose.* flag is inert: a rule reads it
        for (const k of Object.keys(flags.flags).filter((f) => f.startsWith('loose.')))
            expect(JSON.stringify(world), k).toContain(k);
    });
});

describe('act1 availability', () => {
    it('opens only the fifth cut in a new game, then the day jobs at noon', async () => {
        const sim = await boot(1997, { populate: false });
        const registry = await import('../src/sim/missions/registry.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        worldClock.override = 12;
        sim.state.story.completed.length = 0;
        sim.state.story.rev++;
        expect(registry.availableMissions().map((m) => m.id)).toEqual(['act1.fifth-cut']);
        sim.state.story.completed.push('act1.fifth-cut');
        sim.state.story.rev++;
        expect(
            registry
                .availableMissions()
                .map((m) => m.id)
                .sort()
        ).toEqual(['act1.crane-log', 'act1.morning-after']);
        worldClock.override = 22; // the night jobs
        expect(registry.availableMissions().map((m) => m.id)).toEqual(['act1.club-tape']);
    });
});

// A scripted, deterministic run of the opening mission: no human input, only teleports to each step's mark.
async function toScrub() {
    const sim = await boot(1997, { populate: false });
    const missions = await import('../src/sim/missions/index.js');
    const spots = await import('../src/sim/missions/spots.js');
    const cw = await import('../src/sim/consequences/world.js');
    const { player, mission, story } = sim.state;
    const place = (car, ref) => {
        const p = spots.resolveLocation(ref);
        for (const o of [car, player]) {
            o.x = p.x;
            o.y = p.y;
        }
        if (car) car.vx = car.vy = 0;
    };
    expect(missions.startMission('act1.fifth-cut')).toBe(true);
    missions.dialogueClose();
    sim.tick(1);
    expect(mission.step).toBe('coupe');
    const coupe = mission.entities.coupe;
    player.inCar = coupe;
    place(coupe, { type: 'tile', tx: 70, ty: 18 });
    sim.tick(2);
    expect(mission.step).toBe('staging');
    place(coupe, { type: 'landmark', id: 'hub:pier-4' });
    sim.tick(2);
    expect(mission.step).toBe('ambush');
    sim.tick(secs(17) + 10);
    expect(mission.step).toBe('escape');
    const getaway = mission.entities.getaway;
    expect(player.inCar).toBe(getaway);
    expect(player.wanted).toBe(2);
    expect(cw.activeApb('blitz')).toBe(true);
    place(getaway, { type: 'tile', tx: 44, ty: 70 });
    sim.tick(2);
    expect(mission.step).toBe('lose_heat');
    player.wanted = 0;
    sim.tick(2);
    expect(mission.step).toBe('scrub');
    return { sim, mission, story, getaway, cw, player };
}

describe('act1.fifth-cut, scripted', () => {
    it('plays the cold open into the rolling getaway, and torching the coupe finishes it clean', async () => {
        const { sim, mission, story, getaway } = await toScrub();
        const clock = await import('../src/sim/worldclock.js');
        const now = clock.worldClock.absHours();
        getaway.hp = 0;
        sim.tick(2);
        expect(mission.active).toBe(false);
        expect(story.completed).toContain('act1.fifth-cut');
        const hours = Math.max(...story.apbs.filter((a) => a.model === 'blitz').map((a) => a.until)) - now;
        expect(hours).toBeLessThanOrEqual(6.1); // only the hand-off's 6 h APB: the dirty path would stretch it to 24 h
        expect(hours).toBeGreaterThan(5);
    });

    it('skipping the cleanup sends the mission down onFail: it still completes, with a 24 h APB on the coupe', async () => {
        const { sim, mission, story } = await toScrub();
        const clock = await import('../src/sim/worldclock.js');
        const now = clock.worldClock.absHours();
        sim.tick(secs(75));
        expect(mission.active).toBe(false);
        expect(story.completed).toContain('act1.fifth-cut');
        const hours = Math.max(...story.apbs.filter((a) => a.model === 'blitz').map((a) => a.until)) - now;
        expect(hours).toBeGreaterThan(20);
    });
});

// act1.fall-guy: the verdict dialogue, the on-camera scar swap and the favors each branch revokes
describe('act1.fall-guy, scripted', () => {
    const BRANCHES = [
        {
            pick: 0,
            fall: 1,
            scar: 'scar.union_annex_bombed',
            patch: 'scar-union-annex',
            betrayed: 'betrayed.harbor',
            revoked: ['kowalski-bridge', 'sal-clean-car']
        },
        {
            pick: 1,
            fall: 2,
            scar: 'scar.parkside_ramraid',
            patch: 'scar-parkside-ramraid',
            betrayed: 'betrayed.parkside',
            revoked: ['bishop-clean-car']
        },
        {
            pick: 2,
            fall: 3,
            scar: 'scar.downtown_cut',
            patch: 'scar-downtown-cut',
            betrayed: null,
            revoked: ['nick-dispatch']
        }
    ];
    for (const b of BRANCHES) {
        it(`choice ${b.fall}: the ${b.scar} patch swaps in during the reveal, not when the verdict is spoken`, async () => {
            const sim = await boot(1997, { populate: false });
            const missions = await import('../src/sim/missions/index.js');
            const cw = await import('../src/sim/consequences/world.js');
            const story = await import('../src/sim/missions/story.js');
            const { mission } = sim.state;
            // everything fall-guy needs, at the hour it opens
            for (const id of ACT1.slice(0, 5)) sim.state.story.completed.push(id);
            sim.state.story.flags['act1.nick_owes'] = 1; // so nick-dispatch is unlocked and fall_guy = 3 can revoke it
            story.bumpRev();
            const spots = await import('../src/sim/missions/spots.js');
            const booth = spots.resolveLocation({ type: 'landmark', id: 'payphone:harbor-yard' });
            sim.state.player.x = booth.x; // the job starts at this payphone
            sim.state.player.y = booth.y;
            expect(missions.startMission('act1.fall-guy')).toBe(true);
            missions.dialogueClose();
            sim.tick(secs(11));
            expect(mission.step).toBe('verdict');
            expect(missions.dlg.active).toBe(true);
            missions.dialogueChoose(b.pick);
            expect(sim.state.story.flags['act1.fall_guy']).toBe(b.fall);
            expect(sim.state.story.flags[b.scar]).toBeUndefined(); // not yet: the camera has not seen it
            cw.updateWorldRules();
            expect(cw.currentWorld().patches.map((p) => p.id)).not.toContain(b.patch);
            missions.dialogueAdvance();
            sim.tick(secs(2));
            expect(mission.step).toMatch(/^reveal_/);
            sim.tick(secs(3)); // the reveal's effects beat at ~2.4 s
            expect(sim.state.story.flags[b.scar]).toBe(1);
            cw.updateWorldRules();
            expect(cw.currentWorld().patches.map((p) => p.id)).toContain(b.patch);
            if (b.betrayed) expect(sim.state.story.flags[b.betrayed]).toBe(1);
            const favors = cw.currentWorld().favors;
            for (const id of b.revoked) {
                if (id === 'nick-dispatch' || b.betrayed) expect(favors.revoked, id).toContain(id);
            }
            sim.tick(secs(8)); // the reveal ends and the yard fight begins
            expect(mission.step).toBe('hit');
        });
    }

    it('completing it raises the cold war checkpoints and the markups', async () => {
        const sim = await boot(1997, { populate: false });
        const cw = await import('../src/sim/consequences/world.js');
        const story = await import('../src/sim/missions/story.js');
        const dlg = await import('../src/sim/missions/dialogue.js');
        cw.updateWorldRules();
        expect(cw.currentWorld().checkpoints).toEqual([]);
        dlg.applyEffects(read('missions/act1.fall-guy.json').rewards.effects);
        story.bumpRev();
        cw.updateWorldRules();
        expect(cw.currentWorld().checkpoints.sort()).toEqual(['cw-bridge22-east', 'cw-bridge70-west']);
        void sim;
    });
});

// Regression: the staging mark once sat on hub:pier-4, whose south side is a container building, so a car driving in from the
// causeway jammed 1.6 tiles short and the mission never advanced.
describe('act1.fifth-cut staging', () => {
    it('is reachable by driving up the Pier 4 quay, and starts the ambush', async () => {
        const sim = await boot(1997);
        const missions = await import('../src/sim/missions/index.js');
        const spots = await import('../src/sim/missions/spots.js');
        const { player, mission } = sim.state;
        missions.startMission('act1.fifth-cut');
        missions.dialogueClose();
        sim.tick(2);
        const coupe = mission.entities.coupe;
        player.inCar = coupe;
        sim.tick(2);
        const from = spots.resolveLocation({ type: 'tile', tx: 64, ty: 89 });
        coupe.x = player.x = from.x;
        coupe.y = player.y = from.y;
        coupe.angle = -Math.PI / 2; // north up the quay
        // Regression: a delivery's marker used to ride along with the car being driven instead of staying on the destination
        sim.tick(2);
        const pier = spots.resolveLocation({ type: 'landmark', id: 'hub:pier-4' });
        expect([mission.targetX, mission.targetY]).toEqual([pier.x, pier.y]);
        for (let i = 0; i < 900 && mission.step === 'staging'; i++) {
            sim.state.keys.KeyW = true;
            sim.tick(1);
        }
        sim.state.keys.KeyW = false;
        expect(mission.step).toBe('ambush');
    });
});
