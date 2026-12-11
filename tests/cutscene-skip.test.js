import { describe, expect, it } from 'vitest';
import { begin, openPier4 } from './helpers/cutscene-world.js';
import { snapshot } from './harness.js';

const r = (v) => Math.round(v * 1000) / 1000;

// A stable picture of everything a cutscene can touch.
function picture(w) {
    const { player, mission, story, camera } = w;
    const ent = (e) =>
        e ? [r(e.x), r(e.y), r(e.angle ?? 0), r(e.hp), r(e.vx ?? 0), r(e.vy ?? 0), !!e.rail, !!e.ghost] : null;
    return {
        sim: snapshot(w.sim),
        totals: w.sim.events.totals(), // counted at emit, so a dropped sound still counts
        step: mission.step,
        flags: { ...story.flags },
        rev: story.rev,
        entities: Object.fromEntries(Object.entries(mission.entities).map(([k, e]) => [k, ent(e)])),
        player: [
            r(player.x),
            r(player.y),
            r(player.angle),
            r(player.hp),
            r(player.wanted),
            player.inCar?.missionTag ?? null
        ],
        ride: ent(player.inCar),
        bridges: w.barge.BRIDGES.map((b) => [b.row, b.phase, r(b.timer), r(b.lift01), r(b.holdUntil)]),
        camera: [r(camera.x), r(camera.y), r(camera.zoom)],
        cutscene: {
            active: w.cutscene.active,
            lock: w.cutscene.lock,
            cam: w.cutscene.cam,
            ghosts: w.cutscene.ghosts.length
        },
        tod: r(w.simClock.now)
    };
}

async function world(opts) {
    const w = await openPier4(undefined, opts);
    w.update = (await import('../src/update.js')).update;
    w.skipMod = await import('../src/cutscene-skip.js');
    w.simClock = (await import('../src/sim/clock.js')).simClock;
    begin(w);
    return w;
}

const TOTAL_AFTER = 120;

describe('cutscene skip', () => {
    it('is a fast-forward: skipped at any moment, the world matches watching it to the end (and 2 s beyond)', async () => {
        // reference: watch it all, one plain tick at a time
        const ref = await world();
        let end = 0;
        while (ref.mission.step !== 'escape') {
            ref.sim.tick(1);
            end++;
            if (end > 3000) throw new Error('scene never ended');
        }
        ref.sim.tick(TOTAL_AFTER);
        const want = picture(ref);
        expect(end).toBeGreaterThan(14 * 60 - 2);

        for (const k of [0, 1, 137, 600, end - 1]) {
            const w = await world();
            w.sim.tick(k);
            if (k > 0) expect(w.cutscene.active).toBe(true); // (a scene starts on its first tick)
            const delivered = [];
            let ticks = 0;
            const done = w.skipMod.fastForward({
                tick: (dt) => (ticks++, w.update(dt)),
                drain: w.sim.events.drain,
                deliver: (name) => delivered.push(name),
                budgetMs: 1e9
            });
            expect(done).toBe(true);
            expect(k + ticks, `skip at tick ${k}`).toBe(end);
            w.sim.tick(TOTAL_AFTER);
            expect(picture(w), `skip at tick ${k}`).toEqual(want);
            // only presentation of unseen ticks was dropped: no blast / gunfire / caption sound reached the shell...
            expect(delivered).not.toContain('explosion');
            expect(delivered).not.toContain('shoot');
            expect(delivered).not.toContain('caption');
            // ...but the hand-off tick is shown: the bascule's warning bell still rings
            expect(delivered).toContain('bridgeBell');
        }
    });

    it('skips a retry tail the same way', async () => {
        const run = async (skip) => {
            const w = await world();
            w.sim.tick(14 * 60 + 2);
            w.missions.failMission('TEST');
            w.player.inCar = null;
            w.missions.retryMission();
            w.missions.dialogueClose();
            w.sim.tick(1);
            expect(w.cutscene.active).toBe(true);
            if (skip)
                w.skipMod.fastForward({
                    tick: (dt) => w.update(dt),
                    drain: w.sim.events.drain,
                    deliver: () => {},
                    budgetMs: 1e9
                });
            else while (w.mission.step === 'opener') w.sim.tick(1);
            w.sim.tick(60);
            return picture(w);
        };
        expect(await run(true)).toEqual(await run(false));
    });

    it('needs two presses: the first arms, the second skips; nothing happens outside a scene', async () => {
        const w = await world();
        const { cutsceneKey, skip } = w.skipMod;
        expect(cutsceneKey(0)).toBe('ignored'); // no scene running yet
        w.sim.tick(1);
        expect(cutsceneKey(1000)).toBe('armed');
        expect(cutsceneKey(1500)).toBe('skip');
        expect(skip.requested).toBe(true);
        expect(cutsceneKey(1600)).toBe('ignored'); // already requested
    });

    it('an un-skippable scene ignores the keys', async () => {
        const w = await openPier4((s) => (s.skippable = false));
        w.skipMod = await import('../src/cutscene-skip.js');
        begin(w);
        w.sim.tick(5);
        expect(w.skipMod.cutsceneKey(0)).toBe('ignored');
    });
});
