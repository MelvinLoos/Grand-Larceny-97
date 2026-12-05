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
