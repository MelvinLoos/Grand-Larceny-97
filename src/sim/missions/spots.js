import { TILE } from '../../config.js';
import { LANDMARKS } from '../../city.js';
import { SAFEHOUSES, SAFEHOUSE_DEFS } from '../../safehouses.js';
import { L1_Z, L2_Z, garageById } from '../../world/garages.js';
import { payphones } from '../../state.js';

// --- SEMANTIC SPOTS ---
// Mission data never stores raw pixel coordinates: it names a spot, and this table resolves the name against the world
// the city builder produced. That keeps `src/city.js` (and therefore tests/__snapshots__/world.test.js.snap) untouched:
// no new landmark has to be invented for a mission. Resolution happens at call time, after buildCity().
const Z_BY_LEVEL = [0, L1_Z, L2_Z];

const phoneSpot = (needle) => {
    const ph = payphones.find((p) => (p.label || '').toUpperCase().includes(needle));
    return ph ? { x: ph.x, y: ph.y, level: 0, z: 0 } : null;
};

const safehouseSpot = (id) => {
    const house = SAFEHOUSES.find((h) => h.id === id);
    if (house) {
        const r = house.rect;
        // The door faces +y (house.face === 1): a contact stands just outside the front wall, where the player can
        // reach them on foot without walking through the shell.
        return { x: (r.x0 + r.x1) / 2, y: r.y1 + 26, level: 0, z: 0 };
    }
    // Before buildCity() the runtime table is empty: fall back to the declared tile so tests and the graph checker can
    // still validate the spot.
    const def = SAFEHOUSE_DEFS.find((d) => d.id === id);
    if (!def) return null;
    const [tx, ty] = def.tiles[0];
    return { x: (tx + 0.5) * TILE, y: (ty + 1) * TILE + 26, level: 0, z: 0 };
};

const garageSpot = (id, level) => {
    const g = garageById(id);
    if (!g) return null;
    const node = g.nav.find((n) => n.level === level) ?? g.nav[0];
    return { x: node.x, y: node.y, level: node.level, z: Z_BY_LEVEL[node.level] ?? 0 };
};

const plain = (p) => (p ? { x: p.x, y: p.y, level: p.level ?? 0, z: p.z ?? 0 } : null);

// A district Action Hub (world/plan.js) by id: the point a mission marker or a briefing walks you to.
const hubSpot = (id) => {
    const hub = LANDMARKS.hubs.find((h) => h.id === id);
    return hub ? { x: hub.x, y: hub.y, level: 0, z: 0 } : null;
};

// A named flavour landmark by id (a re-signed building on an ordinary block).
const flavorSpot = (id) => {
    const spot = LANDMARKS.flavor.find((f) => f.id === id);
    return spot ? { x: spot.x, y: spot.y, level: 0, z: 0 } : null;
};

// Every spot a mission may name. `scripts/missions-graph.mjs` asserts the data only uses ids from this table;
// `tests/storyline.test.js` asserts each one resolves after buildCity().
export const SPOTS = {
    'payphone:central-park-north': () => phoneSpot('CENTRAL PARK NORTH'),
    'payphone:parkside-west': () => phoneSpot('PARKSIDE WEST'),
    'payphone:financial-plaza': () => phoneSpot('FINANCIAL PLAZA'),
    'payphone:harbor-yard': () => phoneSpot('HARBOR YARD'),
    'payphone:midtown': () => phoneSpot('MIDTOWN PAYPHONE'),
    // one ringing phone per Action Hub: the district contacts each hold court at their own hub
    'payphone:vanguard': () => phoneSpot('VANGUARD PLAZA'),
    'payphone:overlook': () => phoneSpot('OVERLOOK COURTS'),
    'payphone:velvet': () => phoneSpot('VELVET LOUNGE'),
    'payphone:pier4': () => phoneSpot('PIER 4 PHONE'),
    // district Action Hubs (world/plan.js -> LANDMARKS.hubs)
    'hub:vanguard-plaza': () => hubSpot('vanguard-plaza'),
    'hub:overlook-courts': () => hubSpot('overlook-courts'),
    'hub:velvet-lounge': () => hubSpot('velvet-lounge'),
    'hub:pier-4': () => hubSpot('pier-4'),
    // named flavour landmarks (LANDMARKS.flavor)
    'flavor:l-orchidee': () => flavorSpot('l-orchidee'),
    'flavor:reserve-annex': () => flavorSpot('reserve-annex'),
    'flavor:rickys-chop': () => flavorSpot('rickys-chop'),
    'flavor:drainage-ramp': () => flavorSpot('drainage-ramp'),
    'flavor:starlight-motel': () => flavorSpot('starlight-motel'),
    'flavor:arcade-row': () => flavorSpot('arcade-row'),
    'flavor:union-hall': () => flavorSpot('union-hall'),
    'flavor:scrap-yard': () => flavorSpot('scrap-yard'),
    'midtown-courtyard': () => plain(LANDMARKS.missions.hotCar),
    'harbor-drop': () => plain(LANDMARKS.missions.drop),
    'financial-plaza': () => plain(LANDMARKS.missions.boss),
    'harbor-van-lane': () => plain(LANDMARKS.missions.vanSpawn),
    'export-board': () => plain(LANDMARKS.exportBoard),
    'safehouse:sh-harbor': () => safehouseSpot('sh-harbor'),
    'safehouse:sh-midtown': () => safehouseSpot('sh-midtown'),
    'safehouse:sh-parkside': () => safehouseSpot('sh-parkside'),
    'safehouse:sh-downtown': () => safehouseSpot('sh-downtown'),
    'garage:financial:1': () => garageSpot('financial', 1),
    'garage:financial:2': () => garageSpot('financial', 2),
    'garage:harbor:1': () => garageSpot('harbor', 1)
};

export const SPOT_IDS = Object.keys(SPOTS);

// Payphone label -> spot id. The city builder names every booth; a mission trigger refers to the name, so the
// world snapshot (which hashes payphones) never changes.
const PHONE_LABELS = [
    ['CENTRAL PARK NORTH', 'payphone:central-park-north'],
    ['PARKSIDE WEST', 'payphone:parkside-west'],
    ['FINANCIAL PLAZA', 'payphone:financial-plaza'],
    ['HARBOR YARD', 'payphone:harbor-yard'],
    ['MIDTOWN', 'payphone:midtown'],
    ['VANGUARD PLAZA', 'payphone:vanguard'],
    ['OVERLOOK COURTS', 'payphone:overlook'],
    ['VELVET LOUNGE', 'payphone:velvet'],
    ['PIER 4', 'payphone:pier4']
];

export function payphoneSpotId(ph) {
    const label = (ph?.label || '').toUpperCase();
    const hit = PHONE_LABELS.find(([name]) => label.includes(name));
    return hit ? hit[1] : null;
}

/** Resolve a spot id to `{ x, y, level, z }`, or null when the name is unknown / the world is not built yet. */
export function resolveSpot(id) {
    return Object.prototype.hasOwnProperty.call(SPOTS, id) ? SPOTS[id]() : null;
}

/** Human label used by the "map tip" dialogue effect and the pager. */
export function spotLabel(id) {
    return id
        .replace(/^(payphone|safehouse|garage):/, '')
        .replace(/[:-]/g, ' ')
        .toUpperCase();
}

/**
 * Resolve a LocationRef (src/data schema) to `{ x, y, level, z }` in world pixels, or null when it cannot be placed:
 * an unknown landmark, a world that is not built yet, or an `npc` ref for an unknown NPC.
 *   npc -> wherever the NPC's schedule puts them at the current hour (src/sim/npcs.js)
 *   landmark -> resolveSpot(id)   tile -> centre of the tile   rect -> centre of the rect (tile units, inclusive)
 */
// `npc` refs resolve through the schedule. src/sim/npcs.js registers the lookup when the runtime loads; keeping it out of this
// module's imports lets plain Node (scripts/missions-graph.mjs) load the spot table without the JSON campaign.
/** @type {{ at: ((npcId: string) => any) | null }} */
export const npcHook = { at: null };

export function resolveLocation(ref, depth = 0) {
    if (!ref) return null;
    switch (ref.type) {
        case 'landmark':
            return resolveSpot(ref.id);
        case 'tile':
            return { x: (ref.tx + 0.5) * TILE, y: (ref.ty + 0.5) * TILE, level: 0, z: 0 };
        case 'rect':
            return { x: ((ref.x0 + ref.x1 + 1) / 2) * TILE, y: ((ref.y0 + ref.y1 + 1) / 2) * TILE, level: 0, z: 0 };
        case 'npc':
            // the NPC's schedule at the current hour; a schedule that points at another npc ref is not followed more than twice
            return depth < 2 && npcHook.at ? resolveLocation(npcHook.at(ref.id), depth + 1) : null;
        default:
            return null;
    }
}
