import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';
import { validateCampaign } from '../src/sim/missions/validate.js';
import { buildCampaign } from '../src/sim/missions/load.js';
import factions from '../src/data/factions.json';
import npcs from '../src/data/npcs.json';
import realFlags from '../src/data/flags.json';
import { portraitKeys } from '../studio/server/node-deps.js';
import { FLAG_ADD, pier4Mission } from './fixtures/cutscene.js';

const FLAGS = { ...realFlags, flags: { ...realFlags.flags, ...FLAG_ADD.flags } };
// the real portrait art on disk, so the shipped NPCs (which all have a portrait key) validate
const WORLD = { spotIds: SPOT_IDS, portraitKeys: await portraitKeys(), handlerIds: [], mapSize: MAP_SIZE };
const raw = (patch) => ({ npcs, flags: FLAGS, factions, missions: { 'fx.pier4': pier4Mission(patch) } });
const issues = (patch, world = WORLD) => validateCampaign(raw(patch), world);
const codes = (patch, world) => issues(patch, world).map((i) => `${i.severity}:${i.code}`);

describe('cutscene validator', () => {
    it('the Pier 4 fixture validates clean', () => {
        expect(issues()).toEqual([]);
    });

    const bad = {
        'cutscene-duration': (s) => (s.durationSec = 200),
        'cutscene-bad-time': (s) => (s.beats[0].atSec = 99),
        'cutscene-camera-order': (s) => (s.camera[1].atSec = 12),
        'cutscene-unknown-beat': (s) => (s.beats[0].type = 'dance'),
        'cutscene-bad-ease': (s) => (s.camera[1].ease = 'wobble'),
        'unknown-handle': (s) => (s.camera[1].target = 'ghost'),
        'cutscene-handle-early': (s) => {
            s.beats.push({
                atSec: 9,
                type: 'effects',
                effects: [
                    {
                        type: 'spawn_entity',
                        handle: 'late',
                        entity: 'vehicle',
                        model: 'van',
                        at: { type: 'tile', tx: 60, ty: 60 }
                    }
                ]
            });
            s.beats.push({
                atSec: 8,
                type: 'drive',
                handle: 'late',
                path: [{ type: 'tile', tx: 61, ty: 60 }],
                speedPx: 100
            });
        },
        'cutscene-handle-kind': (s) => (s.beats[1].handle = 'gun1'),
        'cutscene-drive-overlap': (s) => s.beats.push({ ...s.beats[1] }),
        'cutscene-modifier': (s) => (s.timerSec = 30),
        'cutscene-scheduled-spawn': (s) =>
            s.beats.push({
                atSec: 1,
                type: 'effects',
                effects: [
                    {
                        type: 'spawn_entity',
                        handle: 'x',
                        entity: 'ped',
                        model: 'civilian',
                        at: { type: 'tile', tx: 60, ty: 60 },
                        atHour: 3
                    }
                ]
            }),
        'unknown-bridge': (s) => (s.handoff.effects[0].bridge = 'bridge:1x'),
        'unknown-flag': (s) => (s.beats[4].effects[0].key = 'nope')
    };
    for (const [code, patch] of Object.entries(bad))
        it(`reports ${code}`, () => expect(codes(patch)).toContain(`error:${code}`));

    const warns = {
        'cutscene-long': (s) => (s.durationSec = 40),
        'cutscene-no-camera': (s) => (s.camera = []),
        'cutscene-retry-effect': (s) =>
            s.beats.push({ atSec: 2, type: 'effects', effects: [{ type: 'set_wanted', stars: 1 }] }),
        'cutscene-handoff-stopped': (s) => (s.beats[6].then = 'stop'),
        'cutscene-retry-route': (s) =>
            (s.next = [{ to: 'escape', when: { type: 'mission_param', key: 'heat', min: 1 } }, { to: 'escape' }])
    };
    for (const [code, patch] of Object.entries(warns))
        it(`warns ${code}`, () => expect(codes(patch)).toContain(`warning:${code}`));

    it('warns about undrivable path tiles and a solid hand-off', () => {
        const world = { ...WORLD, tileAt: () => ({ solid: false, walkable: true, drivable: false }) };
        const c = codes(undefined, world);
        expect(c).toContain('warning:cutscene-path-undrivable');
        expect(c).toContain('warning:cutscene-handoff-solid');
    });

    it('a beat set_flag does not leave the flag orphaned and survives load defaults', () => {
        const c = buildCampaign(raw());
        const step = c.missions[0].steps.nodes.opener;
        expect(step.handoff.retry.tailSec).toBe(3);
        expect(step.beats.map((b) => b.atSec)).toEqual([...step.beats.map((b) => b.atSec)].sort((a, b) => a - b));
        expect(step.skippable).toBe(true);
    });
});

describe('storyline doc', () => {
    it('lists a cutscene in the summary and in its own table, and leaves the doc alone when there is none', async () => {
        const { renderStoryline } = await import('../scripts/lib/storyline.mjs');
        const withCut = renderStoryline(buildCampaign(raw()));
        expect(withCut).toContain('cutscene (14s) → go_to');
        expect(withCut).toContain('## Cutscenes');
        expect(withCut).toMatch(
            /seats player in `getaway` \(rolling\), lift_bridge, set_wanted \| retry tail 3s → escape/
        );
        const none = renderStoryline(buildCampaign({ ...raw(), missions: {} }));
        expect(none).not.toContain('## Cutscenes');
    });
});
