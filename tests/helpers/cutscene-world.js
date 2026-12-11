// Boots a headless world with the Pier 4 fixture mission registered (mirrors p4() in missions-primitives.test.js).
import { buildCampaign } from '../../src/sim/missions/load.js';
import factions from '../../src/data/factions.json';
import flags from '../../src/data/flags.json';
import npcs from '../../src/data/npcs.json';
import { MAP_SIZE, TILE } from '../../src/config.js';
import { boot } from '../harness.js';
import { FLAG_ADD, pier4Mission } from '../fixtures/cutscene.js';

// First open east-west run of ground (every 40 px clear for `len` px), so nothing in the scene is boxed in or drowned.
function openRun(city, len) {
    for (let ty = 8; ty < MAP_SIZE - 8; ty++)
        for (let tx = 8; tx < MAP_SIZE - 20 - Math.ceil(len / TILE); tx++) {
            let ok = true;
            for (let k = 0; k <= len && ok; k += 40) ok = !city.isSolidAt(tx * TILE + k, (ty + 0.5) * TILE, 16);
            if (ok) return { tx, ty };
        }
    throw new Error('no open run');
}

export async function openPier4(patch, { seed = 1997, mutate } = {}) {
    const sim = await boot(seed, { populate: false });
    const run = openRun(sim.city, 17 * TILE);
    // the authored scene spans x 55..70: lay it flat along the run
    const flat = (tx) => ({ type: 'tile', tx: run.tx + (tx - 55), ty: run.ty });
    const registry = await import('../../src/sim/missions/registry.js');
    const missions = await import('../../src/sim/missions/index.js');
    const cs = await import('../../src/sim/missions/cutscene.js');
    const math = await import('../../src/sim/missions/cutscene-math.js');
    const spots = await import('../../src/sim/missions/spots.js');
    const barge = await import('../../src/sim/barge.js');
    const dialogue = await import('../../src/sim/missions/dialogue.js');
    const combat = await import('../../src/combat.js');
    const file = pier4Mission(patch, flat, mutate);
    const campaign = buildCampaign({
        npcs,
        flags: { ...flags, flags: { ...flags.flags, ...FLAG_ADD.flags } },
        factions,
        missions: { [file.id]: file }
    });
    for (const m of campaign.missions) {
        registry.MISSIONS.push(m);
        registry.MISSION_BY_ID.set(m.id, m);
    }
    const step = campaign.missions[0].steps.nodes.opener;
    return { run, sim, registry, missions, cs, math, spots, barge, dialogue, combat, step, ...sim.state };
}

/** Starts the fixture mission with the briefing (none) out of the way. */
export function begin(w, id = 'fx.pier4') {
    w.player.x = (w.run.tx + 6) * TILE;
    w.player.y = (w.run.ty + 0.5) * TILE + 60;
    if (!w.missions.startMission(id)) throw new Error('mission did not start');
    w.missions.dialogueClose();
}
