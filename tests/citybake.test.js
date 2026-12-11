import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// A recording 2D context: every paint call is hashed, so the bake is checked without a real canvas.
function recorder() {
    const h = createHash('sha1');
    let calls = 0;
    const log = (name, args) => {
        calls++;
        h.update(`${name}(${args.join(',')})`);
    };
    const g = new Proxy(
        {},
        {
            get:
                (_, k) =>
                (...a) =>
                    log(String(k), a),
            set: (_, k, v) => {
                h.update(`${String(k)}=${v}`);
                return true;
            }
        }
    );
    return { canvas: { width: 0, height: 0, getContext: () => g }, digest: () => `${calls}:${h.copy().digest('hex')}` };
}

describe('citybake (shared by the radar, the fold-out map and the Mission Studio)', () => {
    it('paints the same city to the same calls on every run', async () => {
        await boot(1997, { populate: false });
        const { bakeCityCanvas, PX } = await import('../src/citybake.js');
        const { MAP_SIZE } = await import('../src/config.js');
        const a = recorder();
        const b = recorder();
        bakeCityCanvas(a.canvas);
        bakeCityCanvas(b.canvas);
        expect(a.canvas.width).toBe(MAP_SIZE * PX);
        expect(a.canvas.height).toBe(MAP_SIZE * PX);
        expect(a.digest()).toBe(b.digest());
        expect(Number(a.digest().split(':')[0])).toBeGreaterThan(MAP_SIZE * MAP_SIZE);
    });
});

describe('studio map helpers', () => {
    it('passesHour judges only time_window leaves, wrapping midnight', async () => {
        const { passesHour } = await import('../studio/src/world.js');
        const night = { type: 'time_window', startHour: 22, endHour: 4 };
        expect(passesHour(night, 23)).toBe(true);
        expect(passesHour(night, 2)).toBe(true);
        expect(passesHour(night, 12)).toBe(false);
        expect(passesHour({ type: 'all', of: [night, { type: 'flag', key: 'x' }] }, 12)).toBe(false);
        expect(passesHour({ type: 'all', of: [{ type: 'flag', key: 'x' }] }, 12)).toBe(true);
        expect(passesHour({ type: 'not', cond: night }, 12)).toBe(true);
        expect(passesHour(null, 5)).toBe(true);
    });

    it('npcRefAt follows the schedule, else the default location', async () => {
        const { npcRefAt } = await import('../studio/src/world.js');
        const home = { type: 'landmark', id: 'home' };
        const work = { type: 'landmark', id: 'work' };
        const npc = {
            defaultLocation: home,
            schedule: [{ startHour: 9, endHour: 21, location: work, activity: 'work' }]
        };
        expect(npcRefAt(npc, 10)).toEqual({ ref: work, activity: 'work', branch: 'scheduled' });
        expect(npcRefAt(npc, 22)).toMatchObject({ ref: home, branch: 'default' });
        // a story branch needs a context in which its condition holds
        const away = { type: 'landmark', id: 'away' };
        const story = {
            defaultLocation: home,
            schedule: [{ startHour: 0, endHour: 0, location: away, when: { type: 'flag', key: 'burned' } }]
        };
        expect(npcRefAt(story, 10).ref).toBe(home);
        expect(npcRefAt(story, 10, { flags: {} }).ref).toBe(home);
        expect(npcRefAt(story, 10, { flags: { burned: 1 } })).toMatchObject({ ref: away, branch: 'conditional' });
    });

    it('missionFootprint lists every location a mission uses', async () => {
        const { missionFootprint } = await import('../studio/src/world.js');
        const at = { type: 'tile', tx: 1, ty: 2 };
        const fp = missionFootprint({
            id: 'm',
            startTrigger: { at },
            steps: { nodes: { a: { at, radiusPx: 95, spawn: { car: { at } }, onStart: [{ type: 'map_tip', at }] } } }
        });
        expect(fp).toHaveLength(4);
        expect(fp.find((p) => p.label === 'a').radiusPx).toBe(95);
    });
});
