import { MAP_SIZE, PARKWAY_ROW, TILE, blockOrigin } from '../config.js';
// --- THE CROSSTOWN GREENWAY (block row 11) ---
// One whole block row across the map, now pure parkland: lawn on all three rows. It separates the two northern boroughs
// from the two southern ones, and only the four arterial columns below run straight across it (the perimeter avenues
// and the two district arterials). Every other N-S avenue is severed at the band and T's into the parallel surface
// avenues (y=46 / y=50), exactly as it did when the band carried the old expressway. The highway lives in the Beltway.
export const PARKWAY =
    PARKWAY_ROW < 0
        ? null
        : {
              row: PARKWAY_ROW,
              y0: blockOrigin(PARKWAY_ROW),
              y1: blockOrigin(PARKWAY_ROW) + 2,
              promenade: blockOrigin(PARKWAY_ROW),
              centre: blockOrigin(PARKWAY_ROW) + 1,
              park: blockOrigin(PARKWAY_ROW) + 2,
              // world rect, for foliage keep-out, lamps and the fold-out map label
              world: {
                  x0: 2 * TILE,
                  y0: blockOrigin(PARKWAY_ROW) * TILE,
                  x1: (MAP_SIZE - 2) * TILE,
                  y1: (blockOrigin(PARKWAY_ROW) + 3) * TILE
              }
          };

// N-S avenue columns that cross the greenway at grade
// (the perimeter avenues, the two district arterials, and the inner bay drive at x = 38 / 62 that frames the Beltway)
export const GREENWAY_CROSSINGS = [2, 22, 38, 62, 74, 94];

// --- BAY INLETS: the stepped coastline ---
// Water clipped out of whole bisected tiles. `roads: true` on an entry additionally floods the avenue tiles inside the
// rect, which is what melts the road strip between two adjacent water blocks and fuses them into one lake. That is only
// safe when the melted run is exactly one block face long (junction to junction): normaliseJunctions() then turns both
// ends into ordinary 3-arm T_ROAD_X and the traffic AI turns there with no new code. `keep` lists local islands
// (container pads) that stay land inside the water.
//
// Inlets that reach the promenade ring (tile 1) open into the sea; the rest read as enclosed canal basins.
// river.carveRiver() then walls every new water edge automatically (seawalls, ladders, breakable bollards), because it
// walks the finished water tiles rather than a hardcoded channel.
/** @typedef {{ id: string, x0: number, y0: number, x1: number, y1: number, roads?: boolean, keep?: number[][] }} WaterRect */
/** @type {WaterRect[]} */
export const INLETS = [
    // Downtown NW: a two-block canal basin, fused across the avenue row that used to split it in two.
    { id: 'downtown-basin', x0: 3, y0: 3, x1: 5, y1: 9, roads: true },
    // Parkside NE: the harbour cove. Three blocks wide with both interior avenues melted, so the three old puddles are
    // now one bay.
    { id: 'parkside-cove', x0: 83, y0: 3, x1: 93, y1: 5, roads: true },
    // Midtown SW: a drainage canal running south, fused across the avenue row that used to split it in two.
    { id: 'midtown-canal', x0: 3, y0: 55, x1: 5, y1: 61, roads: true },
    // Harbor SE: the harbour bay, 17 tiles wide by 18 deep, opened to the river through the mouth below. Every interior
    // avenue floods (x 58 / 62 / 66 / 70, y 74 / 78 / 82 / 86); the piers, quays and the Pier 4 container quay are
    // re-stamped as land afterwards (PIERS), so the bay reads as a real port instead of puddles.
    { id: 'harbor-bay', x0: 56, y0: 71, x1: 72, y1: 88, roads: true }
];

// --- RIVER SLIPS: water cut straight off the channel, through the riverfront avenue ---
// These deliberately cut a channel-bank avenue (x = 46 west, x = 50 east), so they declare it. Each cut spans a whole
// block face, which is what keeps both cut ends ordinary 3-arm junctions and the two banks whole.
// The central basin and the four coves step the banks out by 4+ tiles at non-bridge rows, so the river reads as a wide
// bend instead of a ruler-straight channel.
/** @type {(WaterRect & { cutArterials?: number[] })[]} */
export const RIVER_SLIPS = [
    // The central basin: the channel opens into a stepped bay where the four boroughs meet. The rects flood the bank
    // avenue (x=46 / x=50) and the surface avenues y=42 / 46 / 50 inside them; they overlay the retired crosstown band,
    // and the old bridge decks at rows 46 and 48 are gone, so nothing crosses the open water between y=36 and y=64.
    { id: 'central-bay-nw', x0: 43, y0: 39, x1: 46, y1: 42, roads: true, cutArterials: [46] },
    { id: 'central-bay-w', x0: 39, y0: 43, x1: 46, y1: 53, roads: true, cutArterials: [46] },
    { id: 'central-bay-e', x0: 50, y0: 39, x1: 53, y1: 53, roads: true, cutArterials: [50] },
    // River coves, alternating banks (west cove at 11-13, east cove at 27-29, then the two existing west coves)
    { id: 'west-cove-dt', x0: 43, y0: 11, x1: 46, y1: 13, roads: true, cutArterials: [46] },
    // The bay mouth: two rows (y 80-81) through the riverfront avenue x=50 and the quay column x=55, between NBPD Harbor
    // (y75-77) and NBFD Harbor (y87-89). The land strip at y=79 (x 51-53) is deliberate: it is the walk partner that keeps
    // the bank-avenue junctions (50,78) and (54,78) attached to the east bank. x=50 and x=54 must flood end to end
    // (junction to junction) or the avenue is left with a dead-end stub, hence the one-tile arms.
    { id: 'harbor-mouth', x0: 50, y0: 79, x1: 50, y1: 81, roads: true, cutArterials: [50] },
    { id: 'harbor-mouth-arm', x0: 51, y0: 80, x1: 55, y1: 81, roads: true },
    { id: 'harbor-mouth-stub', x0: 54, y0: 79, x1: 54, y1: 79, roads: true },
    { id: 'east-cove-pk', x0: 50, y0: 27, x1: 53, y1: 29, roads: true, cutArterials: [50] },
    { id: 'west-cove-n', x0: 43, y0: 71, x1: 46, y1: 73, roads: true, cutArterials: [46] },
    { id: 'west-cove-s', x0: 43, y0: 83, x1: 46, y1: 85, roads: true, cutArterials: [46] }
];

// --- SHORE BITES: the promenade ring stepped back so the coast is not a straight line ---
// The promenade (tile 1) is pavement, not an avenue, so a bite here can never strand a road tile; the perimeter
// avenues (x/y = 2 and 94) stay untouched, which is also what keeps the ring walkable. Each bite opens straight into
// the sea, so it reads as a rocky cove rather than an inland puddle.
/** @type {WaterRect[]} */
export const SHORE_BITES = [
    { id: 'shore-w-1', x0: 1, y0: 31, x1: 1, y1: 33, roads: true },
    { id: 'shore-w-2', x0: 1, y0: 61, x1: 1, y1: 63, roads: true },
    { id: 'shore-w-3', x0: 1, y0: 81, x1: 1, y1: 83, roads: true },
    { id: 'shore-n-1', x0: 39, y0: 1, x1: 45, y1: 1, roads: true }
];

// --- PARK PONDS / THE LAKE ---
// Water stamped AFTER the park (so the park cannot paint it over). The lake straddles the park's own cross avenue,
// which is what makes it read as one integrated multi-tile lake instead of two decorative puddles.
/** @type {WaterRect[]} */
export const PONDS = [{ id: 'park-lake', x0: 56, y0: 19, x1: 60, y1: 24 }];

// --- CENTRAL PARK: one continuous L, not a square with a road through it ---
// The band is the old 3x2 park; the limb is the pond block south of it. Merging them means melting the district row
// between (y = 22) and the avenue below the band (y = 26), so the park declares that one arterial cut. The result is an
// irregular L: 3 blocks wide for two rows, then 2 blocks wide for two more, with the lake across the seam.
export const CENTRAL_PARK = {
    band: { bx0: 13, by0: 3, bx1: 15, by1: 4 },
    limb: { bx0: 13, by0: 5, bx1: 14, by1: 6 },
    cutArterials: [22]
};

// --- HARBOUR PIERS & QUAYS ---
// Land re-stamped as open pavement after the bay floods. Quays are the two bay edges the flood left as road stubs
// (the x = 58 / 62 / 66 / 70 avenue ends on y = 89 and the y = 74 / 78 / 82 / 86 ends on x = 73); every pier is
// pavement attached to a quay, so corner-diagonal walk edges at the avenue junctions keep the whole port on the east
// bank walk graph. Pavement only: the Pier 4 hub stamps its container maze on `container-quay` (HUBS).
/** @typedef {{ id: string, x0: number, y0: number, x1: number, y1: number }} LandRect */
/** @type {LandRect[]} */
export const PIERS = [
    { id: 'south-quay', x0: 55, y0: 89, x1: 73, y1: 89 },
    { id: 'west-quay-n', x0: 55, y0: 71, x1: 55, y1: 79 }, // the bay's west shore, split by the harbour mouth
    { id: 'west-quay-s', x0: 55, y0: 82, x1: 55, y1: 88 },
    { id: 'east-quay', x0: 73, y0: 71, x1: 73, y1: 88 },
    { id: 'finger-pier', x0: 58, y0: 75, x1: 58, y1: 88 }, // long narrow finger pier
    { id: 'container-quay', x0: 62, y0: 79, x1: 67, y1: 88 }, // wide rectangular container quay
    { id: 'breakwater-arm', x0: 63, y0: 75, x1: 72, y1: 75 }, // L-shaped breakwater dock: the arm ...
    { id: 'breakwater-hook', x0: 63, y0: 72, x1: 63, y1: 74 }, // ... and its hook
    { id: 'fish-dock', x0: 70, y0: 83, x1: 72, y1: 88 }
];

// Every authored water rect, so one stamp and one guard can walk them all.
export const WATER_RECTS = [...INLETS, ...RIVER_SLIPS, ...SHORE_BITES];

// Is a tile inside any authored water rect (ignoring a rect's `keep` islands)?
export const inInlet = (tx, ty) => WATER_RECTS.some((r) => tx >= r.x0 && tx <= r.x1 && ty >= r.y0 && ty <= r.y1);

const blockInRect = (bx, by, r) => {
    const x0 = blockOrigin(bx);
    const y0 = blockOrigin(by);
    return x0 <= r.x1 && r.x0 <= x0 + 2 && y0 <= r.y1 && r.y0 <= y0 + 2;
};

// Does this block overlap authored water (so the random block template must not stamp it)?
export const inletCoversBlock = (bx, by) => WATER_RECTS.some((r) => blockInRect(bx, by, r));

// Does this block overlap the Central Park band or limb?
export const inCentralPark = (bx, by) => {
    for (const r of [CENTRAL_PARK.band, CENTRAL_PARK.limb])
        if (bx >= r.bx0 && bx <= r.bx1 && by >= r.by0 && by <= r.by1) return true;
    return false;
};

// Is this block inside the crosstown parkway band?
export const inParkwayBlock = (by) => PARKWAY_ROW >= 0 && by === PARKWAY_ROW;

// --- THE BELTWAY: a connected rectangular inner-loop highway ---
// A 7-tile-wide ring of block rows / columns 7, 8, 15, 16 (tiles 31..69, minus the open interior 38..62). It is built as
// seven nested rectangles, outermost first, so every tile's job comes from one number, its LAYER:
//   0 outer terrace (buildings facing the surface avenue)   4 inner track  (T_ROAD, two-way)
//   1 outer verge   (grass)                                 5 inner verge  (grass)
//   2 outer track   (T_ROAD, two-way)                       6 inner terrace
//   3 passing lane  (T_ALLEY + APRON.HWY_PASS: player-only, never a road cell, never walked)
// The tracks are never side by side (the pass lane separates them), so normaliseJunctions() cannot invent a fake
// four-way and the AI stays on its own tracks. Local streets never punch through: the strips swallow every cross
// avenue, and the only connections are the authored ramps (layers 0-1 / 5-6) and crossovers (layer 3 turned to road).
export const BELTWAY = { x0: 31, y0: 31, x1: 69, y1: 69, width: 7 };
const axisLayer = (v, lo, hi) => (v >= lo && v < lo + 7 ? v - lo : v <= hi && v > hi - 7 ? hi - v : Infinity);
/** @returns {number} 0..6, or -1 when the tile is not part of the ring band */
export function beltwayLayer(tx, ty) {
    if (tx < BELTWAY.x0 || tx > BELTWAY.x1 || ty < BELTWAY.y0 || ty > BELTWAY.y1) return -1;
    const l = Math.min(axisLayer(tx, BELTWAY.x0, BELTWAY.x1), axisLayer(ty, BELTWAY.y0, BELTWAY.y1));
    return l === Infinity ? -1 : l;
}
// The tile at (layer, position along the leg). `at` is the x of an N / S leg tile and the y of a W / E leg tile.
export const beltwayTile = (leg, layer, at) =>
    leg === 'W'
        ? [BELTWAY.x0 + layer, at]
        : leg === 'E'
          ? [BELTWAY.x1 - layer, at]
          : leg === 'N'
            ? [at, BELTWAY.y0 + layer]
            : [at, BELTWAY.y1 - layer];
// Ramp interchanges: an outer ramp (layers 0-1) up to the outer surface avenue, an inner ramp (layers 5-6) down to the
// inner bay drive, and a median refuge (layer 3) that is the pedestrian crossing and a player shortcut between them.
// The four bridge interchanges sit on the riverfront avenues x = 46 / 50.
export const BELTWAY_INTERCHANGES = [
    { id: 'nw-bridge', leg: 'N', at: 46 },
    { id: 'ne-bridge', leg: 'N', at: 50 },
    { id: 'sw-bridge', leg: 'S', at: 46 },
    { id: 'se-bridge', leg: 'S', at: 50 },
    { id: 'w-downtown', leg: 'W', at: 42 },
    { id: 'w-midtown', leg: 'W', at: 58 },
    { id: 'e-parkside', leg: 'E', at: 42 },
    { id: 'e-harbor', leg: 'E', at: 58 }
];
// Crossovers: a passing-lane tile turned into road, joining the outer and inner track (a 3-arm T on both)
export const BELTWAY_CROSSOVERS = [
    { leg: 'N', at: 42 },
    { leg: 'N', at: 54 },
    { leg: 'S', at: 42 },
    { leg: 'S', at: 54 },
    { leg: 'W', at: 46 },
    { leg: 'W', at: 54 },
    { leg: 'E', at: 46 },
    { leg: 'E', at: 54 }
];
// Blocks the ring owns, as "bx,by" keys: the random block loop skips them and every authored footprint stays out
export const BELTWAY_BLOCKS = new Set();
for (let a = 7; a <= 16; a++)
    for (const b of [7, 8, 15, 16]) {
        BELTWAY_BLOCKS.add(`${a},${b}`);
        BELTWAY_BLOCKS.add(`${b},${a}`);
    }
export const inBeltwayBlock = (bx, by) => BELTWAY_BLOCKS.has(`${bx},${by}`);

// --- RENDER-ONLY ANCHORS (pass 1 art: A6 water decor, D5 billboards) ---
// Data, not render code, so retiring or moving the geometry they hang off is a one-line edit here. Nothing in the sim
// reads these.
export const WATER_DECOR = {
    marina: 'parkside-cove', // INLETS id whose interior row holds moored hulls
    beaconSlips: ['harbor-mouth', 'west-cove-dt', 'east-cove-pk', 'west-cove-n', 'west-cove-s'] // RIVER_SLIPS ids marked by a red / green beacon pair
};
// Midtown roof billboard frames, by building tile row (the first block row south of the crosstown band)
export const BILLBOARDS = { rows: PARKWAY ? [PARKWAY.y1 + 2] : [] };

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
        blocks: [],
        // two 3x3 container masks (tile origins) on the harbour's container quay
        origins: [
            [63, 81],
            [63, 85]
        ]
    }
];

export const FLAVOR = [
    { id: 'l-orchidee', name: "L'ORCHIDEE", district: 0, block: [8, 2], neon: '#ffd400' },
    { id: 'reserve-annex', name: 'RESERVE ANNEX', district: 0, block: [1, 6], neon: '#22e5ff' },
    { id: 'rickys-chop', name: "RICKY'S CHOP & BODEGA", district: 1, block: [18, 2], neon: '#ff8a2a' },
    { id: 'drainage-ramp', name: 'DRAINAGE STUNT RAMP', district: 1, block: [19, 7], neon: '#f0c040' },
    { id: 'starlight-motel', name: 'STARLIGHT HOURLY MOTEL', district: 2, block: [3, 16], neon: '#ff2bd6' },
    { id: 'arcade-row', name: '24HR ARCADE ROW', district: 2, block: [9, 13], neon: '#22e5ff' },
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
// Perimeter, parkway/expressway, district arterials AND every channel deck row: a merge may never land on a bridge
// approach, because that row is the only way onto (or off) a crossing.
export const PRIMARY_Y = new Set([2, 22, 46, 48, 58, 70, 74, 78, 90, 94]);

// The interior avenue coordinates a footprint would swallow
export function superblockInteriorAxes(s) {
    const xs = [];
    const ys = [];
    for (let bx = s.bx0; bx < s.bx1; bx++) xs.push(blockOrigin(bx) + 3);
    for (let by = s.by0; by < s.by1; by++) ys.push(blockOrigin(by) + 3);
    return { xs, ys };
}

// Which primary arterials (x coords, then y coords) this footprint would swallow
export function crossedArterials(s) {
    const { xs, ys } = superblockInteriorAxes(s);
    return [...xs.filter((x) => PRIMARY_X.has(x)), ...ys.filter((y) => PRIMARY_Y.has(y))];
}

// A merge that would cut a primary arterial it has not declared (dev assert in city.js). `cutArterials` is the authored
// escape hatch: the park and the harbour slips are the only things allowed to interrupt an arterial, and each one lists
// exactly which coordinate it is allowed to take.
export function crossesPrimaryArterial(s) {
    const declared = s.cutArterials ?? [];
    return crossedArterials(s).some((v) => !declared.includes(v));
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
        bx0: 18,
        by0: 13,
        bx1: 19,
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
        bx0: 1,
        by0: 14,
        bx1: 2,
        by1: 15,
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
        id: 'reservoir-l',
        district: 1,
        kind: 'park',
        bx0: 16,
        by0: 0,
        bx1: 17,
        by1: 1,
        // an L of lawn walls with a reservoir court in the notch
        blocks: [
            [0, 0, 6, 6, 'g'],
            [0, 0, 6, 1, 'B'],
            [0, 0, 1, 6, 'B'],
            [4, 2, 6, 5, 'p']
        ]
    },
    {
        id: 'grand-terrace',
        district: 1,
        kind: 'office',
        bx0: 19,
        by0: 2,
        bx1: 20,
        by1: 3,
        // one slab across the interior avenue, plaza forecourt, alley behind
        blocks: [
            [0, 0, 6, 6, 'p'],
            [1, 0, 5, 4, 'B'],
            [0, 5, 6, 5, 'A']
        ],
        mass: { rect: [1, 0, 5, 3], h: 0.4, roof: '#9a8f86', wall: '#7d736b', dark: '#5f5751', sign: 'TERRACE' }
    },
    {
        id: 'belvedere-row',
        district: 1,
        kind: 'housing',
        bx0: 15,
        by0: 5,
        bx1: 17,
        by1: 5,
        // a 3x1 terrace with two drive-in bays off the south avenue
        blocks: [
            [0, 0, 10, 2, '.'],
            [0, 0, 10, 0, 'B'],
            [2, 2, 4, 2, 'Y'],
            [6, 2, 8, 2, 'Y']
        ]
    },
    {
        id: 'orchard-court',
        district: 1,
        kind: 'housing',
        bx0: 21,
        by0: 9,
        bx1: 22,
        by1: 10,
        // a U of rowhouse walls around an orchard court
        blocks: [
            [0, 0, 6, 6, 'g'],
            [0, 0, 6, 0, 'B'],
            [0, 0, 0, 6, 'B'],
            [6, 0, 6, 6, 'B'],
            [2, 2, 4, 5, '.']
        ]
    },
    {
        id: 'harborview-t',
        district: 1,
        kind: 'housing',
        bx0: 18,
        by0: 9,
        bx1: 20,
        by1: 9,
        // a T: one long frontage bar with a central wing reaching south
        blocks: [
            [0, 0, 10, 2, '.'],
            [1, 0, 9, 1, 'B'],
            [4, 1, 6, 2, 'B']
        ]
    },
    // ---- DOWNTOWN FINANCIAL: waterfront campuses, terraces, T and L shapes ------------------------------
    {
        id: 'north-quay',
        district: 0,
        kind: 'wharf',
        bx0: 9,
        by0: 0,
        bx1: 10,
        by1: 0,
        // two wharf sheds with a truck bay at the west mouth of the access lane; the promenade row stays open
        blocks: [
            [0, 0, 6, 2, '.'],
            [1, 1, 5, 1, 'B'],
            [1, 2, 5, 2, 'B'],
            [0, 2, 0, 2, 'Y']
        ],
        mass: { rect: [1, 1, 5, 1], h: 0.18, roof: '#8a6a46', wall: '#75583a', dark: '#57402a', sign: 'QUAY' }
    },
    {
        id: 'ledger-row',
        district: 0,
        kind: 'office',
        bx0: 3,
        by0: 2,
        bx1: 4,
        by1: 2,
        // a long terrace cut by a brick service alley, reception slab at the east end
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 6, 0, 'B'],
            [0, 1, 6, 1, 'A'],
            [2, 2, 4, 2, 'B']
        ]
    },
    {
        id: 'exchange-u',
        district: 0,
        kind: 'civic',
        bx0: 8,
        by0: 3,
        bx1: 10,
        by1: 4,
        // a U of exchange halls around a sunken plaza, open to the south
        blocks: [
            [0, 0, 10, 6, '.'],
            [0, 0, 10, 1, 'B'],
            [0, 1, 0, 5, 'B'],
            [10, 1, 10, 5, 'B'],
            [3, 3, 7, 5, 'p']
        ]
    },
    {
        id: 'union-terrace',
        district: 0,
        kind: 'office',
        bx0: 5,
        by0: 6,
        bx1: 7,
        by1: 6,
        // a 3x1 terrace: frontage row, plaza setback, rear service bar
        blocks: [
            [0, 0, 10, 2, '.'],
            [0, 0, 10, 0, 'B'],
            [0, 2, 10, 2, 'p'],
            [3, 1, 7, 1, 'B']
        ]
    },
    {
        id: 'archive-row',
        district: 0,
        kind: 'office',
        bx0: 5,
        by0: 10,
        bx1: 6,
        by1: 10,
        // a record hall with a courtyard drive and a low annex
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 6, 0, 'B'],
            [1, 1, 5, 1, 'A'],
            [2, 2, 4, 2, 'B']
        ]
    },
    {
        id: 'foundry-t',
        district: 0,
        kind: 'industrial',
        bx0: 0,
        by0: 9,
        bx1: 1,
        by1: 10,
        // T: a long furnace hall with a central stack wing reaching south
        blocks: [
            [0, 0, 6, 6, '.'],
            [0, 0, 6, 1, 'B'],
            [2, 1, 4, 6, 'B']
        ],
        mass: { rect: [0, 0, 6, 1], h: 0.2, roof: '#6d6357', wall: '#5a5148', dark: '#403a33', sign: 'FOUNDRY' }
    },
    {
        id: 'courts-l',
        district: 0,
        kind: 'office',
        bx0: 3,
        by0: 9,
        bx1: 4,
        by1: 10,
        // L of court halls over the north row and west column, plaza in the notch
        blocks: [
            [0, 0, 6, 6, 'p'],
            [0, 0, 6, 2, 'B'],
            [0, 0, 1, 6, 'B']
        ],
        mass: [
            { rect: [0, 0, 6, 1], h: 0.3, roof: '#8d9aa8', wall: '#76828f', dark: '#5b6673', sign: 'COURTS' },
            { rect: [0, 1, 1, 5], h: 0.22, roof: '#7d8b98', wall: '#67737f', dark: '#4e5964' }
        ]
    },
    // ---- RED LIGHT MIDTOWN: courtyards, T rows, notched blocks ------------------------------------------
    {
        id: 'dancehall-u',
        district: 2,
        kind: 'club',
        bx0: 3,
        by0: 14,
        bx1: 4,
        by1: 15,
        // a U of club walls open to the north, dance floor in the court
        blocks: [
            [0, 0, 6, 6, 'p'],
            [0, 2, 6, 2, 'B'],
            [0, 0, 0, 5, 'B'],
            [6, 0, 6, 5, 'B'],
            [2, 0, 4, 1, 'p']
        ]
    },
    {
        id: 'arcade-row-t',
        district: 2,
        kind: 'club',
        bx0: 2,
        by0: 13,
        bx1: 4,
        by1: 13,
        // T: an arcade frontage bar with a central machine-hall wing
        blocks: [
            [0, 0, 10, 2, '.'],
            [1, 0, 9, 1, 'B'],
            [4, 1, 6, 2, 'B']
        ]
    },
    {
        id: 'neon-court',
        district: 2,
        kind: 'strip',
        bx0: 8,
        by0: 18,
        bx1: 10,
        by1: 18,
        // two retail bars facing a lit court, alley between them
        blocks: [
            [0, 0, 10, 2, 'p'],
            [1, 0, 9, 0, 'B'],
            [1, 2, 9, 2, 'B'],
            [2, 1, 8, 1, 'A']
        ]
    },
    {
        id: 'pawn-l',
        district: 2,
        kind: 'strip',
        bx0: 0,
        by0: 20,
        bx1: 2,
        by1: 21,
        // an L of pawn shops over the north rows and east column, fenced backlot in the notch
        blocks: [
            [0, 0, 10, 6, '.'],
            [0, 0, 10, 2, 'B'],
            [9, 3, 10, 5, 'B'],
            [0, 6, 10, 6, 'A'],
            [6, 3, 6, 4, 'Y']
        ]
    },
    {
        id: 'backlot-l',
        district: 2,
        kind: 'strip',
        bx0: 7,
        by0: 20,
        bx1: 9,
        by1: 21,
        // L: a workshop column with a long backlot wall, loading court in the notch
        blocks: [
            [0, 0, 10, 6, '.'],
            [0, 0, 2, 6, 'B'],
            [3, 0, 10, 2, 'B'],
            [2, 3, 2, 4, 'Y']
        ]
    },
    {
        id: 'bingo-hall',
        district: 2,
        kind: 'strip',
        bx0: 3,
        by0: 20,
        bx1: 4,
        by1: 20,
        // one wide hall set back behind a parking apron
        blocks: [
            [0, 0, 6, 2, '.'],
            [1, 0, 5, 1, 'B'],
            [2, 2, 4, 2, 'Y']
        ]
    },

    // ---- HARBOR INDUSTRIAL: drydock U, container T, bonded L, tank farm --------------------------------
    {
        id: 'drydock-u',
        district: 3,
        kind: 'warehouse',
        bx0: 13,
        by0: 12,
        bx1: 14,
        by1: 12,
        // a U of sheds around an open drydock slip, open to the south avenue
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 6, 0, 'B'],
            [0, 1, 0, 2, 'B'],
            [6, 1, 6, 2, 'B'],
            [2, 1, 4, 2, 'Y']
        ]
    },
    {
        id: 'bonded-l',
        district: 3,
        kind: 'warehouse',
        bx0: 21,
        by0: 18,
        bx1: 22,
        by1: 18,
        // L of bonded stores: north frontage plus the west column, truck bay in the notch
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 6, 0, 'B'],
            [0, 1, 0, 2, 'B'],
            [2, 2, 5, 2, 'Y']
        ]
    },
    {
        id: 'crane-yard-t',
        district: 3,
        kind: 'warehouse',
        bx0: 18,
        by0: 20,
        bx1: 19,
        by1: 21,
        // T: a container bar along the north edge with a crane rail wing reaching south
        blocks: [
            [0, 0, 6, 6, '.'],
            [0, 0, 6, 1, 'C'],
            [2, 1, 4, 6, 'C'],
            [5, 3, 6, 4, 'Y']
        ]
    },
    {
        id: 'fishmarket-row',
        district: 3,
        kind: 'warehouse',
        bx0: 15,
        by0: 22,
        bx1: 17,
        by1: 22,
        // three market sheds with two loading aprons between them
        blocks: [
            [0, 0, 10, 2, '.'],
            [0, 0, 10, 0, 'B'],
            [3, 2, 7, 2, 'B'],
            [1, 2, 2, 2, 'Y']
        ]
    },
    {
        id: 'tanker-l',
        district: 3,
        kind: 'warehouse',
        bx0: 18,
        by0: 22,
        bx1: 19,
        by1: 22,
        // a tank farm: two container banks with a pump house between them
        blocks: [
            [0, 0, 6, 2, '.'],
            [0, 0, 2, 2, 'B'],
            [4, 0, 6, 2, 'C'],
            [3, 0, 3, 1, 'Y']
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
