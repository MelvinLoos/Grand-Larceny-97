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

// Blocks a hub claims, as "bx,by" keys (the random block loop skips these)
export const hubBlockKeys = new Set(HUBS.flatMap((h) => h.blocks.map(([bx, by]) => `${bx},${by}`)));
