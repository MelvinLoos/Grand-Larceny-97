import { describe, expect, it } from 'vitest';
import { TILE } from '../src/config.js';
import {
    EASE,
    cameraAt,
    compileCutscene,
    ease,
    makePolyline,
    makeRail,
    polylineAt,
    poseOf,
    railPose
} from '../src/sim/missions/cutscene-math.js';
import { pier4Step } from './fixtures/cutscene.js';

const near = (a, b, d = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(d);
const tilePx = (ref) => (ref.type === 'tile' ? { x: (ref.tx + 0.5) * TILE, y: (ref.ty + 0.5) * TILE } : null);

describe('easings', () => {
    it('hit 0 and 1 and never run backwards', () => {
        for (const [name, f] of Object.entries(EASE)) {
            near(f(0), 0);
            near(f(1), 1);
            let prev = -1;
            for (let i = 0; i <= 100; i++) {
                const v = f(i / 100);
                expect(v, name).toBeGreaterThanOrEqual(prev);
                prev = v;
            }
        }
        expect(ease('nonsense', 0.5)).toBe(0.5);
        expect(ease('linear', 5)).toBe(1); // clamped
    });
});

describe('polyline', () => {
    const pl = makePolyline([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 }
    ]);
    it('measures arc length and interpolates across corners', () => {
        expect(pl.len).toBe(200);
        expect(polylineAt(pl, 50)).toEqual({ x: 50, y: 0 });
        expect(polylineAt(pl, 150)).toEqual({ x: 100, y: 50 });
    });
    it('extends straight along the last segment past the end, clamps before the start', () => {
        expect(polylineAt(pl, 250)).toEqual({ x: 100, y: 150 });
        expect(polylineAt(pl, -5)).toEqual({ x: 0, y: 0 });
    });
});

describe('rails', () => {
    const pts = [
        { x: 0, y: 0 },
        { x: 1000, y: 0 }
    ];
    it('ramps v0 -> v1 over accelSec with continuous position and speed', () => {
        const r = makeRail(pts, { v0: 0, v1: 400, accel: 2, then: 'cruise' });
        near(railPose(r, 0).speed, 0);
        near(railPose(r, 1).speed, 200);
        near(railPose(r, 2).speed, 400);
        near(railPose(r, 2).x, 400); // 0.5 * 400 * 2
        let prev = -1;
        for (let i = 0; i <= 600; i++) {
            const p = railPose(r, i / 100);
            expect(p.x).toBeGreaterThanOrEqual(prev);
            prev = p.x;
        }
        near(railPose(r, 3).x, 800);
    });
    it('cruise keeps rolling straight on past the last point at full speed', () => {
        const r = makeRail(pts, { v0: 0, v1: 400, accel: 1, then: 'cruise' });
        const p = railPose(r, 10);
        expect(p.x).toBeGreaterThan(1000);
        near(p.speed, 400);
        near(p.vx, 400);
        near(p.vy, 0);
        near(p.angle, 0);
    });
    it('stop brakes to rest exactly on the last point', () => {
        const r = makeRail(pts, { v0: 0, v1: 400, accel: 1, then: 'stop' });
        const end = railPose(r, r.total + 1);
        near(end.x, 1000, 1e-6);
        near(end.speed, 0);
        // speed decreases monotonically through the braking window
        let prev = Infinity;
        for (let t = r.tUp + r.tCruise; t <= r.total; t += 0.05) {
            const sp = railPose(r, t).speed;
            expect(sp).toBeLessThanOrEqual(prev + 1e-9);
            prev = sp;
        }
    });
    it('hold stops abruptly (walkers) and a walker starts at full speed', () => {
        const r = makeRail(pts, { v0: 58, v1: 58, accel: 0, then: 'hold' });
        near(railPose(r, 0).speed, 58);
        near(railPose(r, 1).x, 58);
        expect(railPose(r, 1000).speed).toBe(0);
        near(railPose(r, 1000).x, 1000);
    });
    it('heading follows the path and turns through a corner', () => {
        const r = makeRail(
            [
                { x: 0, y: 0 },
                { x: 200, y: 0 },
                { x: 200, y: 200 }
            ],
            { v1: 100, accel: 0, then: 'cruise' }
        );
        near(railPose(r, 0).angle, 0);
        near(railPose(r, 3.5).angle, Math.PI / 2);
        const mid = railPose(r, 1.9).angle; // just before the corner the look-ahead already bends
        expect(mid).toBeGreaterThan(0);
        expect(mid).toBeLessThan(Math.PI / 2);
    });
});

describe('compileCutscene + poseOf', () => {
    const c = compileCutscene({ ...pier4Step(), beats: [...pier4Step().beats].reverse() });
    it('sorts beats by time and groups rails by handle', () => {
        const ts = c.beats.map((b) => b.atSec);
        expect(ts).toEqual([...ts].sort((a, b) => a - b));
        expect(c.railBeats.getaway).toHaveLength(1);
        expect(c.railBeats.van1).toHaveLength(1);
    });
    const start = { x: (61 + 0.5) * TILE, y: (74 + 0.5) * TILE, angle: 0 };
    it('holds the spawn pose before the first rail, then moves', () => {
        expect(poseOf(c, 'getaway', 5, start, tilePx)).toMatchObject({ x: start.x, y: start.y, railed: false });
        const late = poseOf(c, 'getaway', 12, start, tilePx);
        expect(late.railed).toBe(true);
        expect(late.speed).toBeGreaterThan(0);
    });
    it('is a pure function of t (same answer however it is reached)', () => {
        const a = poseOf(c, 'getaway', 11.37, start, tilePx);
        for (let t = 0; t < 11; t += 0.5) poseOf(c, 'getaway', t, start, tilePx);
        expect(poseOf(c, 'getaway', 11.37, start, tilePx)).toEqual(a);
    });
    it('a later rail starts from where the earlier one stood at that moment', () => {
        const step = {
            durationSec: 20,
            beats: [
                {
                    atSec: 0,
                    type: 'drive',
                    handle: 'v',
                    path: [{ type: 'tile', tx: 10, ty: 0 }],
                    speedPx: 100,
                    fromSpeedPx: 100,
                    accelSec: 0,
                    then: 'cruise'
                },
                {
                    atSec: 5,
                    type: 'drive',
                    handle: 'v',
                    path: [{ type: 'tile', tx: 10, ty: 20 }],
                    speedPx: 100,
                    fromSpeedPx: 100,
                    accelSec: 0,
                    then: 'cruise'
                }
            ]
        };
        const cc = compileCutscene(step);
        const s0 = { x: 0, y: 0 };
        const at5 = poseOf(cc, 'v', 5, s0, tilePx);
        near(Math.hypot(at5.x, at5.y), 500, 1e-6); // 5 s at 100 px/s along the first leg
        const at6 = poseOf(cc, 'v', 6, s0, tilePx);
        near(Math.hypot(at6.x - at5.x, at6.y - at5.y), 100, 1e-6); // the second rail carries on from there
    });
});

describe('cameraAt', () => {
    const where = { A: { x: 0, y: 0 }, B: { x: 1000, y: 400 }, player: { x: 50, y: 50 } };
    const resolve = (a) => where[a] ?? null;
    const keys = [
        { atSec: 1, target: 'A', zoom: 1 },
        { atSec: 3, target: 'B', zoom: 4, ease: 'linear' },
        { atSec: 5, target: 'player', zoom: 'auto', ease: 'linear' }
    ];
    it('holds before the first and after the last keyframe', () => {
        expect(cameraAt(keys, 0, resolve, { auto: 2 })).toEqual({ x: 0, y: 0, zoom: 1 });
        expect(cameraAt(keys, 9, resolve, { auto: 2 })).toEqual({ x: 50, y: 50, zoom: 2 });
        expect(cameraAt([], 1, resolve)).toBeNull();
    });
    it('interpolates position linearly and zoom in log space', () => {
        const mid = cameraAt(keys, 2, resolve);
        near(mid.x, 500);
        near(mid.y, 200);
        near(mid.zoom, 2); // geometric midpoint of 1 and 4
    });
    it('tracks a moving anchor: the same time gives a different camera as the target moves', () => {
        const a = cameraAt(keys, 2, resolve);
        where.B = { x: 2000, y: 400 };
        const b = cameraAt(keys, 2, resolve);
        expect(b.x).toBeGreaterThan(a.x);
        where.B = { x: 1000, y: 400 };
    });
    it('"auto" zoom follows the live value; an omitted zoom inherits', () => {
        expect(cameraAt(keys, 5, resolve, { auto: 1.3 }).zoom).toBeCloseTo(1.3);
        const inh = cameraAt(
            [
                { atSec: 0, target: 'A', zoom: 0.5 },
                { atSec: 2, target: 'B' }
            ],
            2,
            resolve
        );
        expect(inh.zoom).toBeCloseTo(0.5);
    });
    it('cut holds the previous shot, then jumps', () => {
        const cut = [
            { atSec: 0, target: 'A', zoom: 1 },
            { atSec: 4, target: 'B', zoom: 2, cut: true }
        ];
        expect(cameraAt(cut, 3.99, resolve)).toEqual({ x: 0, y: 0, zoom: 1 });
        expect(cameraAt(cut, 4, resolve)).toEqual({ x: 1000, y: 400, zoom: 2 });
    });
    it('falls back when a target cannot be resolved', () => {
        const c = cameraAt([{ atSec: 0, target: 'ghost' }], 0, resolve, { fallback: { x: 7, y: 8 } });
        expect(c).toMatchObject({ x: 7, y: 8 });
    });
});
