import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../src/config.js';
import { SPOT_IDS } from '../src/sim/missions/spots.js';
import { validateCampaign } from '../src/sim/missions/validate.js';
import factions from '../src/data/factions.json';
import flags from '../src/data/flags.json';
import npcs from '../src/data/npcs.json';
import { tileAt, tileInfo } from '../studio/server/city.js';

const missionFiles = import.meta.glob('../src/data/missions/*.json', { eager: true, import: 'default' });
const real = () =>
    structuredClone({
        npcs,
        flags,
        factions,
        missions: Object.fromEntries(Object.values(missionFiles).map((m) => [m.id, m]))
    });
const world = (extra = {}) => ({
    spotIds: SPOT_IDS,
    portraitKeys: {},
    handlerIds: [],
    mapSize: MAP_SIZE,
    tileAt,
    ...extra
});
const PLACEMENT = ['loc-solid', 'spawn-undrivable', 'spawn-unwalkable'];
const placement = (raw, w = world()) => validateCampaign(raw, w).filter((i) => PLACEMENT.includes(i.code));

function find(pred) {
    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE; tx++) if (pred(tileInfo(tx, ty))) return { type: 'tile', tx, ty };
    throw new Error('no such tile');
}

// a copy of pinkslip whose `steal` step spawns one vehicle and one ped, at the given places
function withSpawns(vehicleAt, pedAt) {
    const raw = real();
    const s = raw.missions['act1.pinkslip'].steps.nodes.steal;
    s.spawn = {
        car: { entity: 'vehicle', model: 'sedan', at: vehicleAt },
        guy: { entity: 'ped', model: 'civilian', at: pedAt }
    };
    return raw;
}

describe('placement warnings (tileAt)', () => {
    it('the shipped campaign has none', () => {
        expect(placement(real())).toEqual([]);
        expect(validateCampaign(real(), world()).filter((i) => i.severity === 'error')).toEqual([]);
    });

    it('separates drivable from road: alleys, bays and grass take a parked car, water and buildings do not', () => {
        const alley = find((t) => t.terrain === 'alley');
        const bay = find((t) => t.terrain === 'bay');
        expect(tileInfo(alley.tx, alley.ty)).toMatchObject({ drivable: true, road: false, walkable: true });
        expect(tileInfo(bay.tx, bay.ty)).toMatchObject({ drivable: true, road: false });
        expect(tileInfo(find((t) => t.terrain === 'road').tx, find((t) => t.terrain === 'road').ty).road).toBe(true);
        expect(placement(withSpawns(alley, alley))).toEqual([]);
        expect(placement(withSpawns(bay, bay))).toEqual([]);
        const water = find((t) => t.terrain === 'water');
        const building = find((t) => t.terrain === 'building');
        const got = placement(withSpawns(water, building)).map((i) => [i.code, i.path.split('/').slice(-2).join('/')]);
        expect(got).toEqual([
            ['loc-solid', 'car/at'],
            ['loc-solid', 'guy/at']
        ]);
    });

    it('flags a vehicle where the player cannot drive and a pickup / phone where nobody can walk', () => {
        const raw = withSpawns({ type: 'tile', tx: 5, ty: 5 }, { type: 'tile', tx: 6, ty: 6 });
        const nothing = (tx, ty) => ({ solid: false, walkable: false, drivable: false, road: false, tx, ty });
        const got = placement(raw, world({ tileAt: nothing })).map((i) => i.code);
        expect(got).toEqual(expect.arrayContaining(['spawn-undrivable', 'spawn-unwalkable']));
        raw.missions['act1.pinkslip'].steps.nodes.steal.type = 'pickup_item';
        raw.missions['act1.pinkslip'].steps.nodes.steal.at = { type: 'tile', tx: 7, ty: 7 };
        const at = placement(raw, world({ tileAt: nothing })).filter((i) => i.path.endsWith('/steal/at'));
        expect(at.map((i) => i.code)).toEqual(['spawn-unwalkable']);
    });

    it('never produces an error, and is silent when the world has no tileAt', () => {
        const water = find((t) => t.terrain === 'water');
        const raw = withSpawns(water, water);
        expect(placement(raw).every((i) => i.severity === 'warning')).toBe(true);
        expect(placement(raw, world({ tileAt: undefined }))).toEqual([]);
    });
});
