// Shared fixture for the cutscene tests: the Pier 4 cold open from the Phase 7 plan, as a one-mission campaign.
const tile = (tx, ty) => ({ type: 'tile', tx, ty });

export const FLAG_ADD = {
    schemaVersion: 1,
    flags: { 'act1.pier4_burned': { type: 'number', default: 0, description: 'The Pier 4 vans burned' } }
};

/** `t` maps the authored tile to the one used: tests pass a mapper that lays the scene along an open run of ground. */
export const pier4Step = (t = tile) => ({
    type: 'cutscene',
    objective: 'PIER 4 — 02:10',
    durationSec: 14,
    spawn: {
        getaway: { entity: 'vehicle', model: 'blitz', at: t(61, 74), angle: 0 },
        van1: { entity: 'vehicle', model: 'hellcrab', at: t(55, 70), angle: 1.57 },
        van2: { entity: 'vehicle', model: 'hellcrab', at: t(57, 70), angle: 1.57 },
        gun1: { entity: 'ped', model: 'gangster', at: t(56, 72), aiMode: 'hostile' }
    },
    suppress: { trafficRadiusPx: 900 },
    camera: [
        { atSec: 0, target: { type: 'landmark', id: 'hub:pier-4' }, zoom: 0.7 },
        { atSec: 3.5, target: 'van1', zoom: 0.95, ease: 'inOut' },
        { atSec: 8, target: 'getaway', zoom: 1.05, ease: 'inOut' },
        { atSec: 12.5, target: 'player', zoom: 'auto', ease: 'out' }
    ],
    beats: [
        { atSec: 0.4, type: 'caption', speaker: 'cousin-ricky', mood: 'panicked', text: 'GO, GO!', durationSec: 3 },
        { atSec: 1.0, type: 'drive', handle: 'van1', path: [t(55, 73)], speedPx: 240, then: 'stop' },
        { atSec: 3.0, type: 'gunfire', from: 'gun1', at: 'getaway', durationSec: 2.5 },
        { atSec: 5.5, type: 'explode', at: 'van2', radiusPx: 120, wreck: true },
        { atSec: 5.6, type: 'effects', effects: [{ type: 'set_flag', key: 'act1.pier4_burned', value: 1 }] },
        { atSec: 7.0, type: 'seat_player', handle: 'getaway' },
        {
            atSec: 7.2,
            type: 'drive',
            handle: 'getaway',
            path: [t(64, 74), t(68, 72), t(70, 66)],
            speedPx: 420,
            fromSpeedPx: 0,
            accelSec: 2.5,
            then: 'cruise'
        },
        { atSec: 10.5, type: 'caption', speaker: 'cousin-ricky', mood: 'angry', text: 'FLOOR IT!' }
    ],
    handoff: {
        player: 'getaway',
        rolling: true,
        effects: [
            { type: 'lift_bridge', bridge: 'bridge:70', holdSec: 20 },
            { type: 'set_wanted', stars: 2 }
        ],
        retry: { tailSec: 3 }
    },
    next: 'escape'
});

/** One mission file: opener (cutscene) -> escape (go_to, 25 s). `patch(step)` may edit the cutscene before it is returned. */
export function pier4Mission(patch, t = tile, mutate) {
    const opener = pier4Step(t);
    patch?.(opener);
    const file = {
        schemaVersion: 1,
        id: 'fx.pier4',
        title: 'PIER 4',
        status: 'live',
        giverId: 'cousin-ricky',
        unlockConditions: { type: 'all', of: [] },
        startTrigger: { type: 'npc', npcId: 'cousin-ricky', at: { type: 'landmark', id: 'hub:pier-4' } },
        rewards: { cash: 100 },
        steps: {
            entry: 'opener',
            nodes: {
                opener,
                escape: {
                    type: 'go_to',
                    objective: 'GET ACROSS THE BRIDGE',
                    at: t(70, 66),
                    radiusPx: 140,
                    timerSec: 25,
                    next: null
                }
            }
        }
    };
    mutate?.(file);
    return file;
}
