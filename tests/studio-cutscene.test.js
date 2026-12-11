import { describe, expect, it } from 'vitest';
import { TILE } from '../src/config.js';
import { compileCutscene, poseOf } from '../src/sim/missions/cutscene-math.js';
import { STEP_KEYS } from '../studio/server/store.js';
import { spawnHandles } from '../studio/shared/ops.js';
import { previewAt } from '../studio/shared/cutscene-preview.js';
import { cutsceneHandleAt, missionFootprint } from '../studio/shared/world-refs.js';
import { pier4Mission } from './fixtures/cutscene.js';

const mission = () => pier4Mission();
const toPx = (ref) => (ref?.type === 'tile' ? { x: (ref.tx + 0.5) * TILE, y: (ref.ty + 0.5) * TILE } : null);

describe('Studio cutscene support', () => {
    it('canonical step key order knows every cutscene field', () => {
        for (const k of ['durationSec', 'skippable', 'suppress', 'camera', 'beats', 'handoff'])
            expect(STEP_KEYS).toContain(k);
    });

    it('spawnHandles finds handles in effects too (onStart, beats), not only in spawn maps', () => {
        const m = mission();
        m.steps.nodes.opener.beats.push({
            atSec: 9,
            type: 'effects',
            effects: [
                {
                    type: 'spawn_entity',
                    handle: 'backup',
                    entity: 'vehicle',
                    model: 'van',
                    at: { type: 'tile', tx: 1, ty: 1 }
                }
            ]
        });
        m.steps.nodes.escape.onStart = [
            {
                type: 'spawn_entity',
                handle: 'chaser',
                entity: 'vehicle',
                model: 'van',
                at: { type: 'tile', tx: 2, ty: 2 }
            }
        ];
        expect(spawnHandles(m).sort()).toEqual(['backup', 'chaser', 'getaway', 'gun1', 'van1', 'van2']);
    });

    it('missionFootprint tags kinds, plots camera targets and chains each actor path from its spawn', () => {
        const m = mission();
        const fp = missionFootprint(m);
        const kinds = (k) => fp.filter((p) => p.kind === k);
        expect(kinds('camera').map((p) => p.label)).toEqual([
            'opener: cam@0s',
            'opener: cam@3.5s', // van1 -> its spawn tile
            'opener: cam@8s' // getaway -> its spawn tile (the "player" keyframe has no static place)
        ]);
        const paths = kinds('path');
        expect(paths.map((p) => p.label)).toEqual(['opener/van1 drive', 'opener/getaway drive']);
        const drive = paths[1];
        expect(drive.refs[0]).toEqual(m.steps.nodes.opener.spawn.getaway.at); // starts at the spawn...
        expect(drive.refs.slice(1)).toEqual(m.steps.nodes.opener.beats[6].path); // ...then the waypoints, in order
        expect(drive.ref).toBe(drive.refs[0]); // older consumers still see a single ref
        expect(kinds('spawn').length).toBe(4);
        expect(kinds('trigger')).toHaveLength(1);
    });

    it('a second drive of the same handle starts where the first ended', () => {
        const m = mission();
        const op = m.steps.nodes.opener;
        op.beats.push({
            atSec: 12,
            type: 'drive',
            handle: 'van1',
            path: [{ type: 'tile', tx: 99, ty: 5 }],
            speedPx: 100
        });
        const van = missionFootprint(m).filter((p) => p.kind === 'path' && p.label.includes('van1'));
        expect(van[1].refs[0]).toEqual(op.beats[1].path[0]);
    });

    it('the scrub preview is the game maths: actors and camera at t equal poseOf / cameraAt', () => {
        const step = mission().steps.nodes.opener;
        const c = compileCutscene(step);
        const at = cutsceneHandleAt(step);
        const start = { x: toPx(at.getaway).x, y: toPx(at.getaway).y, angle: 0 };
        const { actors, cam } = previewAt(step, 10, toPx);
        const a = actors.find((x) => x.handle === 'getaway');
        const want = poseOf(c, 'getaway', 10, start, toPx);
        expect(a.x).toBeCloseTo(want.x, 6);
        expect(a.y).toBeCloseTo(want.y, 6);
        expect(a.railed).toBe(true);
        expect(cam.zoom).toBeCloseTo(1.05, 1); // tracking the getaway at 8s (+ easing toward the player's auto zoom)
        const early = previewAt(step, 0, toPx);
        expect(early.actors.find((x) => x.handle === 'getaway').railed).toBe(false);
    });
});
