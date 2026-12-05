import { MAP_SIZE, PARKWAY_ROW, TILE, blockOrigin } from '../config.js';
// --- THE CROSSTOWN PARKWAY (block row 11) ---
// One whole block row across the map: a mown park strip on the north row, the expressway on the middle row, park and
// service aprons on the south row. Because blocks never contain an avenue tile, the avenues crossing the band stay road
// and the expressway therefore runs unbroken from the west coast to the east, over the channel on a bascule bridge.
// The band is what separates the two northern boroughs from the two southern ones.
export const PARKWAY =
    PARKWAY_ROW < 0
        ? null
        : {
              row: PARKWAY_ROW,
              y0: blockOrigin(PARKWAY_ROW),
              y1: blockOrigin(PARKWAY_ROW) + 2,
              promenade: blockOrigin(PARKWAY_ROW),
              expressway: blockOrigin(PARKWAY_ROW) + 1,
              park: blockOrigin(PARKWAY_ROW) + 2,
              // world rect, for foliage keep-out, lamps and the fold-out map label
              world: {
                  x0: 2 * TILE,
                  y0: blockOrigin(PARKWAY_ROW) * TILE,
                  x1: (MAP_SIZE - 2) * TILE,
                  y1: (blockOrigin(PARKWAY_ROW) + 3) * TILE
              }
          };

// --- BAY INLETS: the stepped coastline ---
// Water clipped out of whole bisected tiles. A block never contains an avenue tile, so an inlet that spans blocks can
// never sever a road: the avenues crossing it stay asphalt and read as causeways with water on both sides, which is
// exactly the GTA-1 waterfront we want. Inlets that reach the promenade ring (tile 1) open into the sea; the rest read
// as enclosed canal basins. river.carveRiver() then walls every new water edge automatically (seawalls, ladders,
// breakable bollards), because it walks the finished water tiles rather than a hardcoded channel.
export const INLETS = [
    // Downtown NW: a canal basin bitten out of the north-west corner block.
    { id: 'downtown-basin', x0: 3, y0: 3, x1: 5, y1: 5 },
    // Parkside NE: a harbour cove along the north coast, three blocks wide (one block tall, so the avenues crossing it
    // stay causeways and every junction on them keeps its diagonal crossing partners).
    { id: 'parkside-cove', x0: 83, y0: 3, x1: 93, y1: 5 },
    // Midtown SW: a drainage canal running south between two avenues.
    { id: 'midtown-canal', x0: 3, y0: 55, x1: 5, y1: 61 },
    // Harbor SE: the Pier 4 basin — two blocks wide by one tall, south of the container yard.
    { id: 'harbor-basin', x0: 55, y0: 67, x1: 61, y1: 69 },
    // Harbor SE: the basin's inner arm, one block wide, reaching on south beside the docks.
    { id: 'harbor-arm', x0: 59, y0: 71, x1: 61, y1: 73 }
];

// Is a tile inside any inlet?
export const inInlet = (tx, ty) => INLETS.some((r) => tx >= r.x0 && tx <= r.x1 && ty >= r.y0 && ty <= r.y1);

// Does this block overlap an inlet (so the random block template must not stamp it)?
export function inletCoversBlock(bx, by) {
    const x0 = blockOrigin(bx);
    const y0 = blockOrigin(by);
    return INLETS.some((r) => x0 <= r.x1 && r.x0 <= x0 + 2 && y0 <= r.y1 && r.y0 <= y0 + 2);
}

// Is this block inside the crosstown parkway band?
export const inParkwayBlock = (by) => PARKWAY_ROW >= 0 && by === PARKWAY_ROW;

// --- DISTRICT HUBS & FLAVOUR LANDMARKS ---
// One Action Hub per borough plus a handful of named flavour spots. Hubs are hand-authored block patterns (the same
// tile/template/prop primitives the random blocks use); flavour landmarks are ordinary blocks whose most prominent
// building is re-labelled with a sign, so they cost no geometry at all. Everything here is data: city.js stamps it and
// LANDMARKS exposes it, which is what lets the campaign target a district by name.
export const HUBS = [
    {
        id: 'vanguard-plaza',
        name: 'VANGUARD TOWER PLAZA',
        district: 0,
        kind: 'tower',
        phone: 'VANGUARD PLAZA PHONE',
        blocks: [
            [6, 1],
            [7, 1]
        ]
    },
    {
        id: 'overlook-courts',
        name: 'THE OVERLOOK COURTS',
        district: 1,
        kind: 'courts',
        phone: 'OVERLOOK COURTS PHONE',
        blocks: [
            [16, 3],
            [17, 3],
            [16, 4],
            [17, 4]
        ]
    },
    {
        id: 'velvet-lounge',
        name: 'THE VELVET LOUNGE',
        district: 2,
        kind: 'lounge',
        phone: 'VELVET LOUNGE PHONE',
        blocks: [[5, 14]]
    },
    {
        id: 'pier-4',
        name: 'PIER 4 CONTAINER MAZE',
        district: 3,
        kind: 'pier',
        phone: 'PIER 4 PHONE',
        blocks: [
            [15, 16],
            [15, 17]
        ]
    }
];

export const FLAVOR = [
    { id: 'l-orchidee', name: "L'ORCHIDEE", district: 0, block: [8, 2], neon: '#ffd400' },
    { id: 'reserve-annex', name: 'RESERVE ANNEX', district: 0, block: [1, 6], neon: '#22e5ff' },
    { id: 'rickys-chop', name: "RICKY'S CHOP & BODEGA", district: 1, block: [18, 2], neon: '#ff8a2a' },
    { id: 'drainage-ramp', name: 'DRAINAGE STUNT RAMP', district: 1, block: [19, 7], neon: '#f0c040' },
    { id: 'starlight-motel', name: 'STARLIGHT HOURLY MOTEL', district: 2, block: [3, 16], neon: '#ff2bd6' },
    { id: 'arcade-row', name: '24HR ARCADE ROW', district: 2, block: [8, 13], neon: '#22e5ff' },
    { id: 'union-hall', name: 'LOCAL 404 UNION HALL', district: 3, block: [17, 13], neon: '#ffb02e' },
    { id: 'scrap-yard', name: 'KOWALSKI SCRAP & CRUSHER', district: 3, block: [19, 18], neon: '#ff6a1f' }
];

// --- SUPERBLOCKS: DATA-DRIVEN MULTI-BLOCK FOOTPRINTS ---
// A superblock owns every block in [bx0..bx1] x [by0..by1] AND the interior avenue tiles between them, so a 2x1 merge is
// 7x3 tiles and a 2x2 merge is 7x7. It is stamped from an explicit local rect list (0-based from the footprint origin,
// inclusive, with an optional flush side) plus an optional single `mass` building.
//
// Two properties keep this engine-safe:
//   * every avenue tile a merge swallows sits between junctions at both ends, so the two ends become ordinary 3-arm
//     T_ROAD_X junctions - normaliseJunctions() types them and ai.js turns at them with no new code;
//   * a merge may never span a PRIMARY arterial, so the crosstown parkway, the expressway, the channel banks and the
//     district arterials keep running straight through.
export const PRIMARY_X = new Set([2, 46, 50, 94, 22, 74]); // perimeter, channel banks, district arterials
export const PRIMARY_Y = new Set([2, 48, 94, 22, 74]); // perimeter, parkway/expressway, district arterials

// The interior avenue coordinates a footprint would swallow
export function superblockInteriorAxes(s) {
    const xs = [];
    const ys = [];
    for (let bx = s.bx0; bx < s.bx1; bx++) xs.push(blockOrigin(bx) + 3);
    for (let by = s.by0; by < s.by1; by++) ys.push(blockOrigin(by) + 3);
    return { xs, ys };
}

// A merge that would cut a primary arterial (dev assert in city.js)
export function crossesPrimaryArterial(s) {
    const { xs, ys } = superblockInteriorAxes(s);
    return xs.some((x) => PRIMARY_X.has(x)) || ys.some((y) => PRIMARY_Y.has(y));
}

/**
 * @typedef {{ lx0: number, ly0: number, lx1: number, ly1: number, ch: string, side?: number }} SuperRect
 * @typedef {{
 *   rect: [number, number, number, number], h?: number, roof?: string, wall?: string, dark?: string,
 *   sign?: string, emblem?: string, roofDetail?: string, neon?: string
 * }} SuperMass
 * @typedef {{
 *   id: string, district: number, kind?: string,
 *   bx0: number, by0: number, bx1: number, by1: number,
 *   blocks: SuperRect[], mass?: SuperMass | SuperMass[]
 * }} Superblock
 */
/** @type {Superblock[]} */
export const SUPERBLOCKS = [
    // ---- DOWNTOWN FINANCIAL: big rectangular campuses, plaza forecourts --------------------------------
    {
        id: 'civic-campus',
        district: 0,
        kind: 'civic',
        bx0: 0,
        by0: 7,
        bx1: 2,
        by1: 8,
        // a full plaza plate, one civic slab across both interior avenues, a service court in the south-east
        blocks: [
            [0, 0, 10, 6, 'p'],
            [8, 2, 10, 4, 'Y']
        ],
        mass: { rect: [1, 1, 6, 5], h: 0.5, roof: '#8d9aa8', wall: '#76828f', dark: '#5b6673', sign: 'CIVIC' }
    },
    {
        id: 'bank-hq',
        district: 0,
        kind: 'office',
        bx0: 5,
        by0: 7,
        bx1: 6,
        by1: 8,
        // tower on the north half, service alley behind it, yard + armoured bay at the south
        blocks: [
            [0, 0, 6, 6, 'p'],
            [0, 4, 6, 4, 'A'],
            [0, 5, 6, 6, '.'],
            [3, 5, 3, 6, 'Y']
        ],
        mass: { rect: [0, 0, 6, 3], h: 0.46, roof: '#6f7b8a', wall: '#5c6774', dark: '#464f5a', sign: 'RESERVE HQ' }
    },
    {
        id: 'tower-block',
        district: 0,
        kind: 'office',
        bx0: 6,
        by0: 5,
        bx1: 7,
        by1: 5,
        // one tower across the interior avenue, open forecourt along the south
        blocks: [
            [0, 0, 6, 1, 'p'],
            [0, 2, 6, 2, '.']
        ],
        mass: { rect: [1, 0, 5, 1], h: 0.58, roof: '#7d8d9c', wall: '#66737f', dark: '#4e5964', sign: 'VANGUARD ANNEX' }
    },

    // ---- HARBOR INDUSTRIAL: gated compounds, container grids, long sheds -------------------------------
    {
        id: 'pier-shed',
        district: 3,
        kind: 'warehouse',
        bx0: 15,
        by0: 13,
        bx1: 16,
        by1: 13,
        // a long shed swallowing the interior avenue, truck bay on the apron
        blocks: [
            [0, 0, 6, 2, '.'],
            [2, 2, 2, 2, 'Y']
        ],
        mass: { rect: [0, 0, 6, 1], h: 0.16, roof: '#8a4a2c', wall: '#7b4a34', dark: '#5e3626', sign: 'PIER 4 SHED' }
    },
    {
        id: 'depot',
        district: 3,
        kind: 'warehouse',
        bx0: 18,
        by0: 15,
        bx1: 19,
        by1: 16,
        // four container stacks around an open cross-shaped drive, loading bay at the crossing
        blocks: [
            [0, 0, 6, 6, '.'],
            [0, 0, 2, 2, 'C'],
            [4, 0, 6, 2, 'C'],
            [0, 4, 2, 6, 'C'],
            [4, 4, 6, 6, 'C'],
            [3, 3, 3, 3, 'Y']
        ]
    },
    {
        id: 'container-row',
        district: 3,
        kind: 'warehouse',
        bx0: 20,
        by0: 19,
        bx1: 21,
        by1: 19,
        // two long container rows with an access lane between them; the rows stop one tile short of the block corners
        // so the lane opens diagonally onto the avenue junctions instead of sealing a walk island
        blocks: [
            [0, 0, 6, 2, '.'],
            [1, 0, 5, 0, 'C'],
            [1, 2, 5, 2, 'C'],
            [0, 1, 0, 1, 'Y'] // truck bay off the avenue at the west mouth of the lane
        ]
    },

    // ---- RED LIGHT MIDTOWN: L/U entertainment blocks, cut-through alleys -------------------------------
    {
        id: 'club-l',
        district: 2,
        kind: 'club',
        bx0: 8,
        by0: 15,
        bx1: 9,
        by1: 16,
        // an L of club mass over the top row and the left column, plaza + service alley in the notch
        blocks: [
            [0, 0, 6, 6, 'p'],
            [3, 4, 6, 4, 'A']
        ],
        mass: [
            { rect: [0, 0, 6, 2], h: 0.28, roof: '#6b3a52', wall: '#4f3a5e', dark: '#33243c', sign: 'CLUB' },
            { rect: [0, 0, 2, 6], h: 0.24, roof: '#7a4545', wall: '#5e3535', dark: '#3f2424', sign: 'CLUB' }
        ]
    },
    {
        id: 'motel-court',
        district: 2,
        kind: 'motel',
        bx0: 1,
        by0: 17,
        bx1: 2,
        by1: 17,
        // rooms along the north wall and both ends, parking court in the middle (a classic motor court)
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 6, 0, 'B'],
            [0, 1, 0, 2, 'B'],
            [6, 1, 6, 2, 'B'],
            [1, 1, 5, 2, 'Y']
        ]
    },
    {
        id: 'strip-plaza',
        district: 2,
        kind: 'strip',
        bx0: 5,
        by0: 19,
        bx1: 6,
        by1: 19,
        // an L of retail with a plaza apron in front
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 6, 0, 'B'],
            [0, 1, 6, 1, 'p'],
            [2, 2, 4, 2, 'B']
        ]
    },

    // ---- PARKSIDE: green shapes rather than one square park -------------------------------------------
    {
        id: 'park-south',
        district: 1,
        kind: 'park',
        bx0: 13,
        by0: 6,
        bx1: 14,
        by1: 6,
        // a mown lawn with a pond and a stepped path along the south edge
        blocks: [
            [0, 0, 6, 2, 'g'],
            [1, 1, 5, 1, '~'],
            [0, 2, 6, 2, '.']
        ]
    }
];

// Blocks a superblock claims, as "bx,by" keys (the random block loop skips these)
export const superBlockKeys = new Set(
    SUPERBLOCKS.flatMap((s) => {
        const keys = [];
        for (let bx = s.bx0; bx <= s.bx1; bx++) for (let by = s.by0; by <= s.by1; by++) keys.push(`${bx},${by}`);
        return keys;
    })
);

// Is this block inside a superblock footprint?
export const inSuperblock = (bx, by) => superBlockKeys.has(`${bx},${by}`);

// Blocks a hub claims, as "bx,by" keys (the random block loop skips these)
export const hubBlockKeys = new Set(HUBS.flatMap((h) => h.blocks.map(([bx, by]) => `${bx},${by}`)));
