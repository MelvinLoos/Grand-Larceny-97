import { describe, expect, it } from 'vitest';
import { begin, openPier4 } from './helpers/cutscene-world.js';

const DT = 1 / 60;
const secs = (s) => Math.round(s / DT);
const bridge70 = (w) => w.barge.BRIDGES.find((b) => b.row === 70);

/** Plays the opener to its hand-off, then fails the escape step after `after` seconds. */
async function failedEscape(patch, opts, after = 1) {
    const w = await openPier4(patch, opts);
    begin(w);
    w.sim.tick(secs(14) + 2);
    expect(w.mission.step).toBe('escape');
    w.sim.tick(secs(after));
    w.missions.failMission('TEST');
    return w;
}
const retry = (w) => {
    expect(w.missions.retryMission()).toBe(true);
    w.missions.dialogueClose();
};

describe('retry after a cutscene', () => {
    it('stores the failed step and path, as for any step', async () => {
        const w = await failedEscape();
        expect(w.story.retry).toEqual({ id: 'fx.pier4', step: 'escape', path: ['opener', 'escape'] });
        expect(w.cutscene.active).toBe(false);
    });

    it('re-enters the scene at durationSec - tailSec with the getaway car already rolling and the player in it', async () => {
        const w = await failedEscape();
        w.player.inCar = null; // wasted: back on foot somewhere else
        w.player.x += 700;
        retry(w);
        w.sim.tick(1);
        expect(w.mission.step).toBe('opener');
        expect(w.cutscene.t).toBeCloseTo(11 + DT, 6);
        expect(w.cutscene).toMatchObject({ active: true, lock: true });
        const getaways = w.cars.filter((c) => c.missionTag === 'getaway');
        expect(getaways).toHaveLength(1);
        expect(w.player.inCar).toBe(getaways[0]);
        expect(getaways[0].rail).toBe(true);
        expect(Math.hypot(getaways[0].vx, getaways[0].vy)).toBeGreaterThan(300);
        // the captions that already played are not replayed, and the letterbox is back
        expect(w.sim.log.filter((n) => n === 'caption').length).toBe(2);
    });

    it('never leaves a stale copy of the getaway car when the player failed while still driving it', async () => {
        const w = await failedEscape();
        const stale = w.player.inCar;
        expect(stale?.missionTag).toBe('getaway');
        retry(w);
        w.sim.tick(1);
        expect(w.cars).not.toContain(stale);
        expect(w.cars.filter((c) => c.missionTag === 'getaway')).toHaveLength(1);
        expect(w.player.inCar).toBe(w.cars.find((c) => c.missionTag === 'getaway'));
    });

    it('does not re-fire one-shot beats: no second blast, the flag stays set', async () => {
        const w = await failedEscape();
        const booms = w.sim.events.totals().explosion;
        retry(w);
        w.sim.tick(secs(4));
        expect(w.sim.events.totals().explosion).toBe(booms);
        expect(w.story.flags['act1.pier4_burned']).toBe(1);
    });

    it('puts a mission-raised bridge back on fail, then gives the retry a fresh warning cycle', async () => {
        const w = await failedEscape(undefined, undefined, 12); // the span is up (OPEN) when the job fails
        expect(w.barge.bridgeHeld(70)).toBe(false);
        expect(bridge70(w).phase).toBe(w.barge.BRIDGE_PHASE.CLOSED);
        retry(w);
        w.sim.tick(secs(3) + 3); // the tail runs out and hands off
        expect(w.mission.step).toBe('escape');
        expect(bridge70(w).phase).toBe(w.barge.BRIDGE_PHASE.WARNING);
        expect(w.barge.bridgeHeld(70)).toBe(true);
    });

    it('tailSec 0 snaps: end state rebuilt, player seated at rest, hand-off effects re-run, straight into step 2', async () => {
        const w = await failedEscape((s) => (s.handoff.retry = { tailSec: 0 }), undefined, 12);
        w.player.inCar = null;
        retry(w);
        w.sim.tick(1);
        expect(w.mission.step).toBe('escape');
        expect(w.cutscene.active).toBe(false);
        const car = w.mission.entities.getaway;
        expect(w.player.inCar).toBe(car);
        expect(Math.hypot(car.vx, car.vy)).toBe(0);
        expect(w.mission.entities.van2.hp).toBe(0); // the wreck is rebuilt
        expect(bridge70(w).phase).toBe(w.barge.BRIDGE_PHASE.WARNING);
    });

    it('rebuilds the end state of a cutscene further back in the path (no seat, no hand-off effects)', async () => {
        const mutate = (f) => {
            f.steps.nodes.opener.next = 'mid';
            f.steps.nodes.mid = {
                type: 'go_to',
                objective: 'REGROUP',
                at: f.steps.nodes.opener.spawn.van1.at,
                radiusPx: 100,
                next: 'escape'
            };
        };
        const w = await openPier4(undefined, { mutate });
        begin(w);
        w.sim.tick(secs(14) + 2);
        expect(w.mission.step).toBe('mid');
        const at = w.mission.stageDef.at;
        w.player.inCar = null;
        w.player.x = (at.tx + 0.5) * 144;
        w.player.y = (at.ty + 0.5) * 144;
        w.sim.tick(2);
        expect(w.mission.step).toBe('escape');
        w.missions.failMission('TEST');
        w.player.inCar = null;
        const before = w.sim.events.totals().explosion;
        retry(w);
        w.sim.tick(1);
        expect(w.mission.step).toBe('escape');
        expect(w.mission.entities.van2.hp).toBe(0);
        expect(w.mission.entities.getaway.hp).toBeGreaterThan(0);
        expect(w.player.inCar).toBeNull();
        expect(w.cutscene.active).toBe(false);
        expect(w.sim.events.totals().explosion).toBe(before);
        expect(bridge70(w).phase).toBe(w.barge.BRIDGE_PHASE.CLOSED); // effects of an earlier scene are not re-run
    });

    it('a retry rebuilds the entities a cutscene onStart spawns (not only its spawn map)', async () => {
        const extra = (s) => {
            const at = s.spawn.gun1.at;
            s.onStart = [{ type: 'spawn_entity', handle: 'lookout', entity: 'ped', model: 'civilian', at }];
        };
        for (const tailSec of [3, 0]) {
            const w = await failedEscape((s) => {
                extra(s);
                s.handoff.retry = { tailSec };
            });
            expect(w.mission.entities.lookout).toBeUndefined(); // cleared by the failure
            w.player.inCar = null;
            retry(w);
            w.sim.tick(1);
            expect(w.mission.entities.lookout?.hp).toBeGreaterThan(0);
            expect(w.peds.filter((p) => p.missionHandle === 'lookout')).toHaveLength(1);
        }
    });
});
