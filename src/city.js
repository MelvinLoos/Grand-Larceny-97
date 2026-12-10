import {
    BLOCKS,
    CHANNEL_X0,
    CHANNEL_X1,
    MAP_SIZE,
    PHONE_RING_PERIOD,
    TILE,
    TILE_PROPS,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_ROAD_H,
    T_ROAD_V,
    T_ROAD_X,
    T_WATER,
    WIDX,
    WORLD_SIZE,
    blockOrigin,
    isSidewalkTile,
    isSolidTile
} from './config.js';
import { resetPatches } from './sim/consequences/patches.js';
import { D_MIDTOWN, DISTRICTS, buildingMeta, containerMeta, districtAtTile, pickWeighted } from './districts.js';
import { carveRiver, lowBarrierAt, sealBarriers, surfaceAt } from './river.js';
import { bargeContainerSolid, bridgeTileCost } from './sim/barge.js';
import { bays, bldgMeta, camera, cars, mapGrid, payphones, player, view } from './state.js';
import { MinHeap, policeFlowDist } from './world/flow.js';
import { resetLamps } from './world/lamps.js';
import { BF, buildings } from './world/buildings.js';
import { AK, addAnchor, anchors, resetAnchors } from './world/anchors.js';
import { addBarrier, barrierTable, linkBarriers } from './world/barriers.js';
import { STEP_UP, deckZAt, hasDecks } from './world/levels.js';
import { stampGarages } from './world/garages.js';
import {
    APRON,
    CURB,
    apron,
    apronSide,
    buildingId,
    curb,
    curbSide,
    highway,
    resetGrid,
    setMeta
} from './world/grid.js';
import {
    DIR_VECS,
    LANE_OFFSET,
    getLaneCoord,
    isRoadCell,
    isRoadTileType,
    junctionKey,
    speedMulAt
} from './world/lanes.js';
import {
    BANK_DEF,
    INTERIORS,
    LANDMARK_INTERIORS,
    MALL_DEF,
    inInteriorRectAt,
    inShopRectAt,
    interiorBlocksCircle,
    interiorWallAt,
    landmarkAt,
    mallBlocksCircle,
    mallCarRuleBox,
    resetInteriorsData,
    shopCenter,
    stampInteriors,
    stampLandmarkInteriors
} from './interiors.js';
import { stampSafehouses } from './safehouses.js';
import { BARRIER_MAX } from './world/barriers.js';
import { buildRoadGraph, buildWalkGraph, walkEdges, walkNodeAt, walkNodes } from './world/roadgraph.js';
import { buildSignals } from './world/signals.js';
import {
    BELTWAY,
    BELTWAY_BLOCKS,
    BELTWAY_CROSSOVERS,
    BELTWAY_INTERCHANGES,
    CENTRAL_PARK,
    FLAVOR,
    HUBS,
    GREENWAY_CROSSINGS,
    PARKWAY,
    PIERS,
    PONDS,
    SUPERBLOCKS,
    WATER_RECTS,
    crossesPrimaryArterial,
    beltwayLayer,
    beltwayTile,
    crossedArterials,
    hubBlockKeys,
    inBeltwayBlock,
    inCentralPark,
    inSuperblock,
    inletCoversBlock,
    inParkwayBlock
} from './world/plan.js';
import { simRand } from './sim/rng.js';

// --- CITY GENERATION ---
// 60x60 tiles. Avenues every 4 tiles (x or y % 4 === 2) incl. a full perimeter loop (2 and 58),
// so every road tile has at least two road neighbours: zero dead-end stubs for the traffic AI.
// Blocks are 3x3 tiles at 3 + 4n. Three superblocks swallow their interior avenues (T-junctions).
// BLOCKS is derived from MAP_SIZE in config.js (14 at 60 tiles, 23 at 96).
const SIDEWALK = 32; // building setback from an avenue (+10px curb painted on the road tile): fits player (r11) and peds (r8)
const SIDEWALK_WIDE = 48; // wider promenade faces

// 3x3 block templates. B building  . pavement  A alley/courtyard apron  Y drive-in bay  (rotated cw k*90deg)
const TEMPLATES = {
    standard: ['.B.', 'BBB', '.B.'],
    towers: ['BB.', 'BBB', '.BB'],
    L: ['BBB', 'BAA', 'BAA'],
    U: ['BBB', 'BAB', 'BAB'], // open to the south at rot 0
    split: ['BBB', 'AAA', 'BBB'], // brick back-alley cutting through two buildings
    whRow: ['BBB', '...', 'BBB'],
    whSingle: ['BBB', '...', '...'],
    plaza: ['...', '...', '...'],
    bayAlley: ['BBB', 'BYB', 'AAA'], // bay recessed into the north building, alley links both avenues
    bayStub: ['BBB', 'BYB', 'BAB'] // 1-tile driveway from the south avenue straight into the bay
};

// Superblocks (block coords, inclusive) and fixed landmark blocks
const PARK = CENTRAL_PARK.band; // 3x2 Central Park band, Parkside (the limb below is stamped with it)
const PLAZA = { bx0: 2, by0: 3, bx1: 3, by1: 3 }; // 2x1 Financial Plaza, Downtown
const YARD = { bx0: 13, by0: 14, bx1: 14, by1: 14 }; // 2x1 container yard, Harbor
const FIXED = {
    '12,1': { tpl: 'bayStub', rot: 0, bay: 'spray' }, // Parkside Spray-B-Gone
    '7,17': { tpl: 'bayAlley', rot: 0, bay: 'spray' }, // Midtown alley Spray-B-Gone
    '20,15': { tpl: 'bayAlley', rot: 0, bay: 'bomb' }, // Harbor warehouse alley bomb shop
    '1,19': { tpl: 'U', rot: 0, turf: '#7c2d92' }, // Midtown gang courtyards (purple)
    '5,12': { tpl: 'U', rot: 2, turf: '#be123c' } // (crimson)
};

// Container yard (7x3 tiles): C container  B export shed  Y export bay  T battle tank  . concrete
const YARD_MASK = ['CCBBBCC', 'C.BYBTC', 'C.....C'];

// --- HOSPITALS & POLICE PRECINCTS (PR 13a) ---
// One hospital and one precinct on each river bank. Each compound takes a three-tile L of an otherwise empty
// (all-pavement) 3x3 block - a tall 1x2 slab down the west column plus a low 1x1 wing at its north-east corner - so
// the block's remaining six tiles become the ER / motor-pool apron and the two masses read as a stepped silhouette
// instead of one flat 2x2 cube. The blocks below are plain 'plaza' blocks in the seeded city: no bay, park loop,
// payphone or pickup is near them, and none of them is block 6 (the river swallows that one whole). Deterministic:
// no RNG draws, no template stamping.
const COMPOUND_TILES = 2;
// The blocks below are plain 'plaza' blocks in the seeded city, and none of their building tiles (nor the ring
// around them) is ever sampled by the ambient pedestrian spawner: spawnRandomPed() rejects candidates through
// isSidewalkAt/isSolidAt, so a building sprawling over a sampled tile would re-roll every later pedestrian and shift
// the golden run. Keep this property when moving a compound (tests/respawn.test.js pins it via the golden snapshot).
export const COMPOUNDS = [
    { id: 'hospital-west', kind: 'hospital', name: 'CITY GENERAL', bx: 0, by: 2 },
    { id: 'precinct-west', kind: 'precinct', name: 'NBPD MIDTOWN PRECINCT', bx: 2, by: 12 },
    { id: 'hospital-east', kind: 'hospital', name: 'NEON BAY GENERAL - PARKSIDE', bx: 12, by: 2 },
    { id: 'precinct-east', kind: 'precinct', name: 'NBPD HARBOR PRECINCT', bx: 12, by: 18 },
    // Firehouses (PR 17): one on each bank, on plain plaza blocks the seeded pedestrian spawner never samples (so the
    // golden RNG stream is untouched; verified by tests/firehouse.test.js). CENTRAL sits central-west; HARBOR sits on
    // the dockyard block beside NBPD Harbor, > 4,600 px from Central Park so it never wakes during the golden run.
    { id: 'firehouse-west', kind: 'firehouse', name: 'NBFD CENTRAL', bx: 5, by: 5 },
    { id: 'firehouse-east', kind: 'firehouse', name: 'NBFD HARBOR', bx: 12, by: 21 }
];
const COMPOUND_BLOCKS = new Set(COMPOUNDS.map((c) => `${c.bx},${c.by}`));
// US CROSS HOSPITAL: a 0.42 clinical tower on the west, a 0.16 ER intake wing with a warm red canopy band, and the L
// of apron that wraps the wing becomes the ambulance forecourt.
// NBPD PRECINCT: a 0.34 brutalist command block (helipad, comm mast) stepping down to a 0.18 barred booking/garage
// wing, and the block's south-east quadrant becomes a fenced impound & motor pool yard.
const COMPOUND_LOOKS = {
    hospital: {
        groundCurb: CURB.ER,
        main: {
            h: 0.42,
            roof: '#eef2f5',
            wall: '#c6d2da',
            dark: '#a7b6c0',
            win: '#cfe6f5',
            winAlpha: 0.55,
            emblem: 'cross',
            roofDetail: 'penthouse',
            roofBand: CURB.NONE
        },
        wing: {
            h: 0.16,
            roof: '#f1e7e3',
            wall: '#cbbbb4',
            dark: '#ab9a93',
            win: '#d7ecf7',
            winAlpha: 0.5,
            emblem: null,
            roofDetail: 'erVents',
            canopy: '#d23a2a',
            roofBand: CURB.NONE
        }
    },
    precinct: {
        groundCurb: CURB.POOL,
        main: {
            h: 0.34,
            roof: '#31465f',
            wall: '#28394d',
            dark: '#1e2c3c',
            win: '#cfe6f5',
            winAlpha: 0.4,
            emblem: 'helipad',
            roofDetail: 'mast',
            roofBand: CURB.NONE
        },
        wing: {
            h: 0.18,
            roof: '#3a5069',
            wall: '#2e4358',
            dark: '#22334a',
            win: '#cfe6f5',
            winAlpha: 0.45,
            emblem: null,
            roofDetail: 'skylights',
            roofBand: CURB.POOL
        }
    },
    // NBFD FIREHOUSE: a wide, low brick-red apparatus hall (rollup bay header) paired with a tall, narrow hose-drying
    // drill tower (bell/siren hut). The inverse silhouette of the hospital (tall slab + low nub) and a warm masonry
    // palette foreign to both, so it never reads as a recoloured hospital cube.
    firehouse: {
        groundCurb: CURB.FIRE,
        main: {
            h: 0.48,
            roof: '#7c241d',
            wall: '#6a1f19',
            dark: '#4f1713',
            win: '#f7d9a0',
            winAlpha: 0.22,
            emblem: null,
            roofDetail: 'bell',
            roofBand: CURB.NONE
        },
        wing: {
            h: 0.24,
            roof: '#9e2f26',
            wall: '#8a2a22',
            dark: '#6b201a',
            win: '#f3d9c8',
            winAlpha: 0.28,
            emblem: 'firehouse',
            roofDetail: null,
            bayDoors: true,
            roofBand: CURB.FIRE
        }
    }
};
const FENCE_TOP = 24; // chain-link stands taller than a car
const GATE_TOP = 14; // a gate arm is car height: airborne cars clear it, like the drawbridge sawhorses
const FENCE_I = 16; // fence line == asphalt edge: 16 px of pavement ring stays outside it
const FENCE_W = 6; // fence thickness
const WICKET_W = 30; // pedestrian gate width (the walker radius is 11 -> 22 px wide, so it fits with margin)
// Impact/heal behaviour of a smashed gate lives in world/barriers.js (linkBarriers + barrierDirty)

// Exported world anchors: everything that used to be a hardcoded coordinate
export const LANDMARKS = {
    playerSpawn: { x: 0, y: 0 },
    parkRect: { x0: 0, y0: 0, x1: 0, y1: 0 }, // park band tile bounds, inclusive
    parkLimb: { x0: 0, y0: 0, x1: 0, y1: 0 }, // the southern park lobe (the merged pond block)
    parkwayRect: { x0: 0, y0: 0, x1: 0, y1: 0 }, // Crosstown Greenway band (tile bounds), all zeros without a band
    beltwayRect: { x0: 0, y0: 0, x1: 0, y1: 0 }, // the Beltway ring, outer edge of the outer terrace (tile bounds)
    plazaRect: { x0: 0, y0: 0, x1: 0, y1: 0 },
    yardRect: { x0: 0, y0: 0, x1: 0, y1: 0 },
    parkCenter: { x: 0, y: 0 },
    parkLoop: [],
    parkedCars: [],
    tank: { x: 0, y: 0, angle: 0 },
    pickups: [],
    // PR 21: keep-out anchors for the three free street caches that became hidden stashes. Foliage reads these instead of
    // the (now different) pickup list, so the seeded city's tree layout — and every seeded run — stays identical.
    foliageClear: [],
    gangTurfs: [],
    missions: {
        hotCar: { x: 0, y: 0 },
        boss: { x: 0, y: 0 },
        vanSpawn: { x: 0, y: 0 },
        drop: { x: 0, y: 0 }
    },
    exportBoard: { x: 0, y: 0 },
    keepClear: [],
    // Compounds (hospitals / precincts / firehouses) resolved against the finished map: { id, name, kind, tx, ty,
    // rect, wings, lot, open, x, y, respawn, parking, mouth, emblem, curb, row }. `lotCars` are the ambulances,
    // cruisers and fire engines spawned at their aprons (spawned last). `compoundLots` are the hospital/precinct 3x3
    // block rects and `firehouseLots` the firehouse ones, both kept clear of foliage.
    hospitals: [],
    precincts: [],
    firehouses: [],
    hubs: [], // district Action Hubs: { id, name, district, kind, tx, ty, rect, x, y }
    flavor: [], // named flavour landmarks: { id, name, district, tx, ty, x, y }
    shops: [],
    malls: [],
    banks: [],
    lotCars: [],
    compoundLots: [],
    firehouseLots: [],
    // PR 22: open-air surface lots (rect, stalls, booth, lights, cars) and the parked cars seeded into them. Purely
    // pavement + APRON ground art: no tile type changes, so walkGraph / roadGraph / pedestrian spawns keep their shape.
    parkingLots: [],
    parkingCars: []
};

function rngFor(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function rotateTemplate(rows, k) {
    let g = rows.map((r) => r.split(''));
    for (let i = 0; i < ((k % 4) + 4) % 4; i++) {
        g = g[0].map((_, c) => g.map((row) => row[c]).reverse());
    }
    return g.map((r) => r.join(''));
}

const setTile = (x, y, t, meta = null) => {
    mapGrid[y][x] = t;
    setMeta(x, y, meta);
};

function stampChar(x, y, ch, rand) {
    if (ch === 'B') setTile(x, y, T_BLDG, buildingMeta(x, y, rand));
    else if (ch === 'C') setTile(x, y, T_BLDG, containerMeta(x, y));
    else if (ch === 'A') setTile(x, y, T_ALLEY);
    else if (ch === 'Y') setTile(x, y, T_BAY);
    else if (ch === 'g') setTile(x, y, T_GRASS);
    else if (ch === '~') setTile(x, y, T_WATER, null);
    else if (ch === 'p')
        setTile(x, y, T_PAVEMENT, null); // plaza paint is added by the caller (apron table)
    else if (ch === 'K')
        return; // keep whatever the base grid / previous pass put here
    else setTile(x, y, T_PAVEMENT);
}

function findBayEntrance(tx, ty) {
    for (let d = 0; d < 4; d++) {
        const nx = tx + DIR_VECS[d].dx;
        const ny = ty + DIR_VECS[d].dy;
        if (mapGrid[ny][nx] === T_ALLEY || mapGrid[ny][nx] === T_PAVEMENT) return d;
    }
    return 1;
}

// Tile -> bay lookup; a shut shutter makes the bay tile solid for cars, peds, bullets and line of sight
export const bayByTile = new Map();
export function isBayShut(tx, ty) {
    const b = bayByTile.get(ty * MAP_SIZE + tx);
    return !!b && b.shutter < 0.55;
}

function neighbourMeta(tx, ty) {
    for (const dv of DIR_VECS) {
        const m = bldgMeta[ty + dv.dy][tx + dv.dx];
        if (m && m.kind === 'building') return m;
    }
    return buildingMeta(tx, ty, () => 0.5);
}

function registerBay(type, tx, ty) {
    const dir = findBayEntrance(tx, ty);
    const v = DIR_VECS[dir];
    const bay = {
        type,
        tx,
        ty,
        dir,
        x: (tx + 0.5) * TILE,
        y: (ty + 0.5) * TILE,
        ex: (tx + 0.5 + v.dx) * TILE, // apron tile centre in front of the shutter
        ey: (ty + 0.5 + v.dy) * TILE,
        shutter: 0, // 1 = fully open, 0 = shut
        roofAlpha: 1,
        state: 'idle', // idle | reject | service | rollout
        timer: 0,
        cooldown: 0,
        meta: { ...neighbourMeta(tx, ty), style: -1, neon: null }
    };
    bays.push(bay);
    bayByTile.set(ty * MAP_SIZE + tx, bay);
}

// Nearest plain pavement tile to (tx, ty) that no landmark has claimed
function pavementNear(tx, ty, taken) {
    for (let r = 0; r < 12; r++) {
        for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
                const x = tx + dx;
                const y = ty + dy;
                if (x < 2 || y < 2 || x >= MAP_SIZE - 2 || y >= MAP_SIZE - 2) continue;
                if (mapGrid[y][x] !== T_PAVEMENT || taken.has(y * MAP_SIZE + x)) continue;
                taken.add(y * MAP_SIZE + x);
                return { tx: x, ty: y };
            }
        }
    }
    return { tx, ty };
}

// Paints the ER / motor-pool kerb on the edge of an apron tile that faces the compound building.
function paintCurb(def, tx, ty, side) {
    curb[ty * MAP_SIZE + tx] = COMPOUND_LOOKS[def.kind].groundCurb;
    curbSide[ty * MAP_SIZE + tx] = side;
}

// The two architectural masses of a compound. Hospitals/precincts use a tall 1x2 slab down the west column plus a low
// 1x1 wing at the north-east corner; firehouses invert that into a wide low 2x1 apparatus hall on the north row plus a
// tall 1x1 drill tower tucked under its west end. Both are plain tile-aligned rectangles, so each wing gets its own
// render plate (`rect`) and its own scene dedupe origin - every visible tile still resolves to its wing and is drawn
// exactly once per frame.
function compoundWings(def) {
    const x0 = blockOrigin(def.bx);
    const y0 = blockOrigin(def.by);
    const X0 = x0 * TILE;
    const Y0 = y0 * TILE;
    const look = COMPOUND_LOOKS[def.kind];
    if (def.kind === 'firehouse')
        return [
            {
                key: 'tower',
                tx: x0,
                ty: y0 + 1,
                tw: 1,
                th: 1,
                rect: { x0: X0, y0: Y0 + TILE, x1: X0 + TILE, y1: Y0 + 2 * TILE },
                look: look.main
            },
            {
                key: 'hall',
                tx: x0,
                ty: y0,
                tw: 2,
                th: 1,
                rect: { x0: X0, y0: Y0, x1: X0 + 2 * TILE, y1: Y0 + TILE },
                look: look.wing
            }
        ];
    return [
        {
            key: 'main',
            tx: x0,
            ty: y0,
            tw: 1,
            th: 2,
            rect: { x0: X0, y0: Y0, x1: X0 + TILE, y1: Y0 + 2 * TILE },
            look: look.main
        },
        {
            key: 'wing',
            tx: x0 + 1,
            ty: y0,
            tw: 1,
            th: 1,
            rect: { x0: X0 + TILE, y0: Y0, x1: X0 + 2 * TILE, y1: Y0 + TILE },
            look: look.wing
        }
    ];
}

// One shared meta object per wing (the registry facade hands the same object to every tile of that wing). `rect` is
// the render-only plate; there is deliberately no `fp`: a compound is solid to its tile edges, exactly like an
// interior building tile, so isWallPoint stops peds/cars at the wall and the walk graph never grows a node here.
function wingMeta(def, wing) {
    const look = wing.look;
    return {
        kind: def.kind, // 'hospital' | 'precinct' | 'firehouse' -> BK.HOSPITAL | BK.PRECINCT | BK.FIREHOUSE
        h: look.h,
        roof: look.roof,
        wall: look.wall,
        dark: look.dark,
        win: look.win,
        winAlpha: look.winAlpha,
        neon: null,
        style: -1,
        emblem: look.emblem ?? null,
        roofDetail: look.roofDetail ?? null,
        canopy: look.canopy ?? null,
        bayDoors: look.bayDoors ?? false,
        curb: look.roofBand ?? CURB.NONE,
        flags:
            def.kind === 'hospital' ? BF.RESPAWN_WASTED : def.kind === 'precinct' ? BF.RESPAWN_BUSTED | BF.IMPOUND : 0,
        compound: { tx: wing.tx, ty: wing.ty },
        rect: wing.rect
    };
}

// Lot paint per compound, as [tx, ty, APRON kind, flush drive-out side]. Internal edges between tiles of the same
// group are drawn seamlessly by render.js, so a 2x2 yard reads as one asphalt pad - never a concrete cross.
function compoundLot(def) {
    const x0 = blockOrigin(def.bx);
    const y0 = blockOrigin(def.by);
    if (def.kind === 'hospital')
        return [
            [x0 + 2, y0, APRON.ER_BAY, 0], // ambulance box, open to the east avenue
            [x0 + 2, y0 + 1, APRON.PLAZA, 3], // clean plaza at the RESPAWN entrance
            [x0 + 1, y0 + 1, APRON.ER_LANE, 3], // red cross drop-off lane (T_BAY floor, no garage tiles)
            [x0, y0 + 2, APRON.ER_DRIVE, 1], // drive-through to the south avenue
            [x0 + 1, y0 + 2, APRON.ER_DRIVE, 1],
            [x0 + 2, y0 + 2, APRON.ER_DRIVE, 1]
        ];
    if (def.kind === 'firehouse')
        return [
            [x0 + 1, y0 + 2, APRON.FIRE_BAY, 1], // firetruck stall, open to the south avenue
            [x0 + 2, y0, APRON.FIRE_APRON, 0], // forecourt in front of the engine hall
            [x0 + 2, y0 + 1, APRON.FIRE_APRON, 0],
            [x0 + 1, y0 + 1, APRON.FIRE_APRON, 0], // pre-stall forecourt, sealed by the hall/tower wings
            [x0 + 2, y0 + 2, APRON.FIRE_APRON, 1],
            [x0, y0 + 2, APRON.FIRE_APRON, 1]
        ];
    return [
        [x0 + 1, y0 + 1, APRON.IMPOUND_BAY, 1], // police cruiser stall
        [x0 + 2, y0 + 1, APRON.IMPOUND_SLOT, 1], // impound stall
        [x0 + 1, y0 + 2, APRON.IMPOUND_LANE, 1], // yard lane + stencil, gate mouth
        [x0 + 2, y0 + 2, APRON.IMPOUND_LANE, 1],
        [x0 + 2, y0, APRON.PLAZA, 3] // RESPAWN doorstep, outside the fence
    ];
}

// Stamps the four compounds into the empty blocks reserved above, and remembers their wings / lot / registry row.
function stampCompounds() {
    for (const def of COMPOUNDS) {
        const x0 = blockOrigin(def.bx);
        const y0 = blockOrigin(def.by);
        def.tx = x0;
        def.ty = y0;
        def.wings = compoundWings(def);
        for (const w of def.wings) {
            w.meta = wingMeta(def, w);
            for (let j = 0; j < w.th; j++) for (let i = 0; i < w.tw; i++) setTile(w.tx + i, w.ty + j, T_BLDG, w.meta);
        }
        def.meta = def.wings[0].meta; // the signature mass (tower / command block / drill tower)
        // The first wing's origin tile's registry row owns the compound's anchors (identical to the block origin for
        // hospitals/precincts; for a firehouse the tall drill tower sits one tile south of the block origin).
        def.row = buildingId[def.wings[0].ty * MAP_SIZE + def.wings[0].tx];
        def.rect = { x0, y0, x1: x0 + COMPOUND_TILES - 1, y1: y0 + COMPOUND_TILES - 1 };
        // The tile the L leaves out is a T_BAY floor: not a sidewalk and not a walk node, so no ambient pedestrian
        // spawns or paths into it, while the player can still drive over it.
        setTile(x0 + 1, y0 + 1, T_BAY);
        // The precinct's whole impound yard is locked behind the fence: T_BAY keeps pedestrians out of it for free
        // (isSidewalkAt / walkable both reject it) without touching the walk graph's shape anywhere else.
        if (def.kind === 'precinct') {
            for (let j = y0 + 1; j <= y0 + 2; j++)
                for (let i = x0 + 1; i <= x0 + 2; i++) if (i !== x0 + 1 || j !== y0 + 1) setTile(i, j, T_BAY);
        }
        def.lot = compoundLot(def);
        for (const [tx, ty, kind, side] of def.lot) {
            apron[ty * MAP_SIZE + tx] = kind;
            apronSide[ty * MAP_SIZE + tx] = side;
        }
        // The six open tiles of the block (east column, middle column, south row)
        def.apron = [
            { tx: x0 + 2, ty: y0 },
            { tx: x0 + 2, ty: y0 + 1 },
            { tx: x0 + 1, ty: y0 + 1 },
            { tx: x0 + 2, ty: y0 + 2 },
            { tx: x0, ty: y0 + 2 },
            { tx: x0 + 1, ty: y0 + 2 }
        ];
        for (const a of def.apron) {
            if (a.tx === x0 + 2)
                paintCurb(def, a.tx, a.ty, 2); // 2 = W edge faces the compound
            else if (a.ty === y0 + 2) paintCurb(def, a.tx, a.ty, 3); // 3 = N edge
        }
        const lotRect = { x0, y0, x1: x0 + 2, y1: y0 + 2 }; // whole block: no trees on the lot
        (def.kind === 'firehouse' ? LANDMARKS.firehouseLots : LANDMARKS.compoundLots).push(lotRect);
    }
}

// Physically fences the precinct impound yards and separates the hospital RESPAWN plaza from the ambulance lane.
// Every segment lies inside exactly one tile (a barrier is only visible to barriersAt in the tile it is filed under),
// the three non-mouth sides are fenced (the other two are the compound's own walls), and the drive-out mouth is a
// two-tile breakable gate whose halves are linked so they always smash and heal as one.
function stampCompoundBarriers() {
    for (const def of COMPOUNDS) {
        const x0 = blockOrigin(def.bx);
        const y0 = blockOrigin(def.by);
        const X0 = x0 * TILE;
        const Y0 = y0 * TILE;
        if (def.kind === 'hospital') {
            // three breakable bollards between the RESPAWN plaza and the ambulance drive-in lane
            const by = Y0 + TILE + 10;
            for (const dx of [24, 72, 120]) {
                const bx = X0 + 2 * TILE + dx;
                addBarrier(x0 + 2, y0 + 1, bx, by, bx + 12, by + 12, 'bollard', GATE_TOP, { breakable: true });
            }
            continue;
        }
        // A firehouse forecourt is open to the street: no fences, no gate arms to smash on rollout or return.
        if (def.kind === 'firehouse') continue;
        const yardX = X0 + TILE; // west edge of the yard (tile x0+1)
        const yardY = Y0 + TILE; // north edge (tile y0+1)
        const yardX1 = X0 + 3 * TILE; // block east edge
        const yardY1 = Y0 + 3 * TILE; // block south edge = the gate mouth
        const gateY = yardY1 - 6;
        const colW = x0 + 1;
        const colE = x0 + 2;
        const rowN = y0 + 1;
        const rowS = y0 + 2;
        const midY = Y0 + 2 * TILE; // boundary between the two yard rows
        // west: only the southern half is open pavement (the northern half is the command block wall)
        addBarrier(colW, rowS, yardX + FENCE_I - FENCE_W, midY + 10, yardX + FENCE_I, gateY, 'fence', FENCE_TOP);
        // north: the east half faces the RESPAWN plaza - fence, pedestrian wicket, fence
        const nx0 = X0 + 2 * TILE; // east face of the booking wing
        const wicketX = nx0 + 57; // centred on the respawn / impound column
        addBarrier(colE, rowN, nx0, yardY + 10, wicketX, yardY + FENCE_I, 'fence', FENCE_TOP);
        addBarrier(colE, rowN, wicketX, yardY + 10, wicketX + WICKET_W, yardY + FENCE_I, 'fence', FENCE_TOP, {
            climb: true
        });
        addBarrier(colE, rowN, wicketX + WICKET_W, yardY + 10, yardX1 - FENCE_I, yardY + FENCE_I, 'fence', FENCE_TOP);
        // east: split at the row boundary so each segment is filed under its own tile
        addBarrier(colE, rowN, yardX1 - FENCE_I, yardY + 10, yardX1 - FENCE_I + FENCE_W, midY, 'fence', FENCE_TOP);
        addBarrier(colE, rowS, yardX1 - FENCE_I, midY, yardX1 - FENCE_I + FENCE_W, gateY, 'fence', FENCE_TOP);
        // drive-out mouth: a breakable gate arm across the whole opening, one half per tile
        const gw = addBarrier(colW, rowS, yardX + FENCE_I, gateY, X0 + 2 * TILE, yardY1, 'gate', GATE_TOP, {
            breakable: true
        });
        const ge = addBarrier(colE, rowS, X0 + 2 * TILE, gateY, yardX1 - FENCE_I, yardY1, 'gate', GATE_TOP, {
            breakable: true
        });
        linkBarriers(gw, ge);
    }
}

// Respawn / parking / impound anchors + the render/minimap entries. Runs after every pre-existing anchor so the
// payphones and pickups keep the tiles they already claimed.
function placeCompoundAnchors() {
    const at = (tx, ty) => ({ x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE });
    for (const def of COMPOUNDS) {
        const hospital = def.kind === 'hospital';
        const firehouse = def.kind === 'firehouse';
        const { tx: x0, ty: y0 } = def;
        const X0 = x0 * TILE;
        const Y0 = y0 * TILE;
        // Stall, drive-out mouth and parked-rig heading per kind. The mouth is a point ON the avenue directly outside
        // the bay: hospitals open EAST (ahead of the south bollards), precincts & firehouses open SOUTH to the street.
        let parking,
            mouth,
            respawn,
            lotSpot = null,
            flag = 0,
            angle;
        if (hospital) {
            parking = at(x0 + 2, y0); // ER bay under the intake wing, faces the east avenue
            respawn = at(x0 + 2, y0 + 1); // RESPAWN plaza beside the ER
            lotSpot = at(x0 + 1, y0 + 2); // health pickup round the corner
            flag = BF.RESPAWN_WASTED;
            angle = 0; // East: the ambulance rolls straight out before the south bollards
            mouth = { x: (x0 + 3.5) * TILE, y: (y0 + 0.5) * TILE };
        } else if (firehouse) {
            parking = at(x0 + 1, y0 + 2); // firetruck stall, open south
            respawn = parking; // (a firehouse has no respawn anchor)
            angle = Math.PI * 0.5; // South, straight at the street
            mouth = { x: (x0 + 1.5) * TILE, y: (y0 + 3.5) * TILE };
        } else {
            parking = at(x0 + 1, y0 + 1); // motor-pool cruiser stall
            respawn = at(x0 + 2, y0); // precinct doorstep, OUTSIDE the fenced yard
            lotSpot = at(x0 + 2, y0 + 1); // impound stall
            flag = BF.RESPAWN_BUSTED;
            angle = Math.PI * 0.5; // South, straight at the gate mouth
            mouth = { x: (x0 + 1.5) * TILE, y: (y0 + 3.5) * TILE };
        }

        const first = anchors.count;
        if (firehouse) {
            addAnchor(AK.FIRE_BAY, parking.x, parking.y, 0, def.row);
        } else {
            addAnchor(AK.RESPAWN, respawn.x, respawn.y, flag, def.row);
            // ER bay = the intake wing's street face; motor pool = the middle of the yard's drive-out mouth
            addAnchor(
                hospital ? AK.ER_BAY : AK.MOTOR_POOL,
                hospital ? def.wings[1].rect.x1 : X0 + 2 * TILE,
                hospital ? (def.wings[1].rect.y0 + def.wings[1].rect.y1) / 2 : Y0 + 3 * TILE - 3,
                0,
                def.row
            );
            addAnchor(AK.KEEP_CLEAR, respawn.x, respawn.y, 0, def.row);
        }
        addAnchor(AK.PARKED_CAR, parking.x, parking.y, 0, def.row);
        if (hospital) {
            // a health pickup round the corner of the ER: the "patched up" top-up after the respawn fee.
            // Its bob phase is fixed so populateWorld() does not draw from the gameplay RNG for it.
            LANDMARKS.pickups.push({
                kind: 'health',
                color: '#3fbf5f',
                x: lotSpot.x,
                y: lotSpot.y,
                seed: (def.bx * 1.7 + def.by * 3.1) % 6.283
            });
            addAnchor(AK.PICKUP_SPAWN, lotSpot.x, lotSpot.y, LANDMARKS.pickups.length - 1, def.row);
        } else if (!firehouse) {
            addAnchor(AK.IMPOUND_SLOT, lotSpot.x, lotSpot.y, 0, def.row);
        }
        if (lotSpot) addAnchor(AK.KEEP_CLEAR, lotSpot.x, lotSpot.y, 0, def.row);
        buildings.anchorStart[def.row] = first;
        buildings.anchorCount[def.row] = anchors.count - first;

        const entry = {
            id: def.id,
            name: def.name,
            kind: def.kind,
            tx: x0,
            ty: y0,
            row: def.row,
            rect: def.rect,
            wings: def.wings.map((w) => ({ key: w.key, tx: w.tx, ty: w.ty, tw: w.tw, th: w.th, rect: w.rect })),
            lot: def.lot,
            apron: def.apron,
            open: { tx: x0 + 1, ty: y0 + 1 },
            x: respawn.x,
            y: respawn.y,
            respawn: { ...respawn },
            parking: { ...parking },
            mouth: { ...mouth },
            emblem: def.meta.emblem,
            curb: def.meta.curb
        };
        (firehouse ? LANDMARKS.firehouses : hospital ? LANDMARKS.hospitals : LANDMARKS.precincts).push(entry);
        LANDMARKS.lotCars.push({
            type: firehouse ? 'firetruck' : hospital ? 'ambulance' : 'police',
            stationId: def.id,
            x: parking.x,
            y: parking.y,
            angle
        });
        // keep trunks off the apron, the respawn spot, the parked rig and the whole lot
        if (!firehouse) LANDMARKS.keepClear.push(respawn);
        LANDMARKS.keepClear.push(parking);
        if (lotSpot) LANDMARKS.keepClear.push(lotSpot);
        for (const a of def.apron) LANDMARKS.keepClear.push(at(a.tx, a.ty));
    }
}

// PR 19: stamp the two landmark blocks (skipped by the random template loop) so their tiles are the right types before
// applySetbacks()/stampLandmarkInteriors(). The mall is a full 3x3 of building tiles; the bank is a 3x2 building with a
// 1-row T_ALLEY service lane behind the vault (the armoured van parks there).
function stampLandmarkBlocks() {
    const r = rngFor(0x9a11 + 1997);
    // Galleria Mall: a 2x2 superblock -> a 7x7 building footprint (its interior cross-avenue is swallowed here, exactly
    // like Central Park; the roof footprint is inset 48 px by buildMall's rect).
    const mx0 = blockOrigin(MALL_DEF.bx0);
    const my0 = blockOrigin(MALL_DEF.by0);
    const mw = blockOrigin(MALL_DEF.bx1) + 2 - mx0 + 1; // 7 tiles
    const mh = blockOrigin(MALL_DEF.by1) + 2 - my0 + 1; // 7 tiles
    for (let j = 0; j < mh; j++)
        for (let i = 0; i < mw; i++) setTile(mx0 + i, my0 + j, T_BLDG, buildingMeta(mx0 + i, my0 + j, r));
    // Reserve Bank: south 2 rows are the building; the north row is a 2-tile brick service alley (west entrance +
    // armoured loading bay) closed on the east by one masonry corner wing.
    const btx = blockOrigin(BANK_DEF.bx);
    const bty = blockOrigin(BANK_DEF.by);
    setTile(btx, bty, T_ALLEY); // 288 px alley: entrance + rear service door
    setTile(btx + 1, bty, T_ALLEY); // armoured loading bay against the vault rear wall
    setTile(btx + 2, bty, T_BLDG, buildingMeta(btx + 2, bty, r)); // masonry corner wing (east)
    for (let j = 1; j <= 2; j++)
        for (let i = 0; i < 3; i++) setTile(btx + i, bty + j, T_BLDG, buildingMeta(btx + i, bty + j, r));
}

// --- PR 22: FOUR DISTRICT SURFACE PARKING LOTS ---
// Seed-1997 verified: every tile below is plain pavement with zero shop / payphone / stash / landmark overlap.
// `stampParkingLots()` runs BEFORE applySetbacks(): regular blocks may still hold T_BLDG tiles from their template, so
// each lot tile is forced to T_PAVEMENT with no building meta. walkGraph then sees the whole lot + driveway mouth as
// open asphalt, and isWallPoint never treats a lot tile as a wall.
export const PARKING_LOTS = [
    {
        id: 'downtown-financial',
        district: 0,
        apron: APRON.LOT_DOWNTOWN,
        bx: 3,
        by: 4,
        tiles: [15, 19, 17, 21], // south of the Financial Plaza, west of the Reserve Bank
        drive: [],
        mouth: [16.5, 22],
        cars: ['blitz', 'hellcrab', 'blitz', 'hellcrab', 'cabbie', 'blitz']
    },
    {
        id: 'parkside-park',
        district: 1,
        apron: APRON.LOT_PARKSIDE,
        bx: 17,
        by: 6,
        tiles: [71, 27, 73, 29], // one block east of Central Park
        drive: [],
        mouth: [72.5, 30],
        cars: ['blitz', 'hellcrab', 'bumbler', 'blitz', 'hellcrab', 'cabbie']
    },
    {
        id: 'midtown-galleria',
        district: 2,
        apron: APRON.LOT_MIDTOWN,
        bx: 6,
        by: 17,
        tiles: [27, 71, 29, 73], // directly south of the Galleria Mall, clear of the beltway ring
        drive: [],
        mouth: [28.5, 74],
        cars: ['bumbler', 'cabbie', 'bumbler', 'cabbie', 'bumbler', 'cabbie']
    },
    {
        id: 'harbor-yard',
        district: 3,
        apron: APRON.LOT_HARBOR,
        bx: 13,
        by: 13,
        tiles: [55, 55, 57, 57], // directly north of the container yard
        drive: [],
        mouth: [56.5, 58],
        cars: ['van', 'hauler', 'van', 'hauler', 'van', 'hauler']
    }
];

function stampParkingLots() {
    for (const def of PARKING_LOTS) {
        const [tx0, ty0, tx1, ty1] = def.tiles;
        for (let ty = ty0; ty <= ty1; ty++)
            for (let tx = tx0; tx <= tx1; tx++) {
                setTile(tx, ty, T_PAVEMENT, null);
                const i = ty * MAP_SIZE + tx;
                apron[i] = def.apron;
                apronSide[i] = 1; // drive-in from the south avenue
            }
        for (const [tx, ty] of def.drive) {
            setTile(tx, ty, T_PAVEMENT, null);
            const i = ty * MAP_SIZE + tx;
            apron[i] = def.apron;
            apronSide[i] = 1;
        }
        const x0 = tx0 * TILE;
        const x1 = (tx1 + 1) * TILE;
        const y0 = ty0 * TILE;
        const y1 = (ty1 + 1) * TILE;
        const cy = (y0 + y1) / 2;
        const xs = [x0 + 72, x0 + 216, x0 + 360];
        const stalls = [];
        for (const x of xs) {
            stalls.push({ x, y: y0 + 52, angle: Math.PI * 0.5 }); // north bank, nose toward the aisle
            stalls.push({ x, y: y1 - 52, angle: -Math.PI * 0.5 }); // south bank, nose toward the aisle
        }
        // concrete wheel stops at the far end of every stall (one tiny non-breakable barrier per stall). The bottom
        // centre stall's stop is omitted: that is the lot's drive lane to the avenue mouth, and a stop there would
        // physically wall off every car pulling out.
        const centerX = (x0 + x1) / 2;
        for (let i = 0; i < stalls.length; i++) {
            const s = stalls[i];
            const top = i % 2 === 0;
            if (!top && s.x === centerX) continue;
            const sy = top ? y0 + 8 : y1 - 14;
            addBarrier(Math.floor(s.x / TILE), Math.floor(sy / TILE), s.x - 30, sy, s.x + 30, sy + 8, 'wheelstop', 10);
        }
        // striped attendant booth at the aisle edge, filed under the east lot column
        const bx0 = x1 - 54;
        const by0 = cy - 18;
        addBarrier(Math.floor((bx0 + 22) / TILE), Math.floor(cy / TILE), bx0, by0, bx0 + 44, by0 + 36, 'counter', 22);
        const lot = {
            id: def.id,
            district: def.district,
            apron: def.apron,
            bx: def.bx,
            by: def.by,
            rect: { x0: tx0, y0: ty0, x1: tx1, y1: ty1 },
            world: { x0, y0, x1, y1 },
            mouth: { x: def.mouth[0] * TILE, y: def.mouth[1] * TILE, tx: def.mouth[0], ty: def.mouth[1] },
            stalls,
            cars: def.cars.map((type, i) => ({
                type,
                lot: def.id,
                stall: i,
                x: stalls[i].x,
                y: stalls[i].y,
                angle: stalls[i].angle
            })),
            lights: [
                { x: x0 + 16, y: cy },
                { x: x1 - 16, y: cy }
            ]
        };
        LANDMARKS.parkingLots.push(lot);
        for (const c of lot.cars) LANDMARKS.parkingCars.push(c);
        // no foliage inside a lot or on its driveway mouth
        for (const s of lot.stalls) LANDMARKS.keepClear.push({ x: s.x, y: s.y });
        LANDMARKS.keepClear.push({ x: bx0 + 22, y: cy });
        LANDMARKS.foliageClear.push({ x: (x0 + x1) / 2, y: cy });
        for (const [tx, ty] of def.drive) LANDMARKS.keepClear.push({ x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE });
    }
}

// --- DISTRICT SUPERBLOCKS (world/plan.js) ---
// A superblock owns several blocks plus the interior avenue tiles between them. It is stamped from an explicit local rect
// list, so the author decides exactly which avenue runs it swallows: a swallowed run is always bounded by junctions at
// both ends, which turns those ends into ordinary 3-arm T_ROAD_X junctions (normaliseJunctions types them, ai.js turns at
// them). An optional `mass` paints one shared building over a local rect: render/scene.js draws a single roof plate for
// any meta carrying `rect` + `compound`, so a campus reads as ONE building while collision stays per-tile solid.
function stampSuperblocks() {
    for (const s of SUPERBLOCKS) {
        if (crossesPrimaryArterial(s)) throw new Error(`superblock "${s.id}" would cut a primary arterial`); // hard guard, see plan.js
        const x0 = blockOrigin(s.bx0);
        const y0 = blockOrigin(s.by0);
        const r = rngFor(s.bx0 * 7919 + s.by0 * 104729 + s.bx1 * 31 + s.by1 * 17 + 5);
        for (const rect of s.blocks) {
            const [lx0, ly0, lx1, ly1, ch, side] = rect;
            for (let j = ly0; j <= ly1; j++)
                for (let i = lx0; i <= lx1; i++) {
                    const tx = x0 + i;
                    const ty = y0 + j;
                    stampChar(tx, ty, ch, r);
                    if (ch === 'p') {
                        // plaza apron paint: the same purpose-built lot art the compounds use
                        const k = ty * MAP_SIZE + tx;
                        apron[k] = APRON.PLAZA;
                        apronSide[k] = side ?? 1;
                    }
                }
        }
        if (s.mass) {
            // One shared meta per mass: render/scene.js draws a single roof plate for any meta carrying `rect` +
            // `compound`, so a campus reads as ONE building while collision stays per-tile solid (no `fp`).
            for (const m of Array.isArray(s.mass) ? s.mass : [s.mass]) {
                const [lx0, ly0, lx1, ly1] = m.rect;
                const base = buildingMeta(x0 + lx0, y0 + ly0, r);
                const meta = {
                    ...base,
                    h: m.h ?? Math.max(base.h, 0.42),
                    roof: m.roof ?? base.roof,
                    wall: m.wall ?? base.wall,
                    dark: m.dark ?? base.dark,
                    neon: m.neon ?? base.neon,
                    emblem: m.emblem ?? null,
                    roofDetail: m.roofDetail ?? null,
                    signText: m.sign ?? null,
                    rect: {
                        x0: (x0 + lx0) * TILE,
                        y0: (y0 + ly0) * TILE,
                        x1: (x0 + lx1 + 1) * TILE,
                        y1: (y0 + ly1 + 1) * TILE
                    },
                    compound: { tx: x0 + lx0, ty: y0 + ly0 }
                };
                for (let j = ly0; j <= ly1; j++) for (let i = lx0; i <= lx1; i++) setTile(x0 + i, y0 + j, T_BLDG, meta);
            }
        }
        // created on first use, so a table with no entries leaves the hashed LANDMARKS payload untouched
        (LANDMARKS.superblocks ??= []).push({
            id: s.id,
            district: s.district,
            kind: s.kind ?? 'campus',
            rect: { x0, y0, x1: blockOrigin(s.bx1) + 2, y1: blockOrigin(s.by1) + 2 },
            // the centre of the middle TILE, not the corner between two tiles: a spawn point must not straddle a wall
            x: ((x0 + blockOrigin(s.bx1) + 3 + 1) / 2) * TILE,
            y: ((y0 + blockOrigin(s.by1) + 3) / 2) * TILE
        });
    }
}

const HUB_ACCENT = ['#22e5ff', '#f0c040', '#ff2bd6', '#ffb02e']; // one turf/neon accent per district
// Flavour landmarks look for their host building in their own block first, then the 8 neighbours
const flavorScanOrder = [
    [0, 0],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1]
];

// --- DISTRICT HUBS (world/plan.js) ---
// One Action Hub per borough, hand-authored from the primitives the random blocks already use: 3x3 templates, container
// metas, turf courtyards, bays and low barriers. No new tile type, no new renderer path, and the layout is data.
function stampHubs() {
    const r = rngFor(0xbeef + 1997);
    for (const hub of HUBS) {
        const blocks = hub.origins
            ? hub.origins.map(([tx, ty]) => ({ tx, ty }))
            : hub.blocks.map(([bx, by]) => ({ bx, by, tx: blockOrigin(bx), ty: blockOrigin(by) }));
        const rect = {
            x0: Math.min(...blocks.map((b) => b.tx)),
            y0: Math.min(...blocks.map((b) => b.ty)),
            x1: Math.max(...blocks.map((b) => b.tx)) + 2,
            y1: Math.max(...blocks.map((b) => b.ty)) + 2
        };
        if (hub.kind === 'tower') stampTowerHub(blocks, r);
        else if (hub.kind === 'courts') stampCourtHub(blocks, hub, r);
        else if (hub.kind === 'lounge') stampLoungeHub(blocks, hub, r);
        else if (hub.kind === 'pier') stampPierHub(blocks);
        LANDMARKS.hubs.push({
            id: hub.id,
            name: hub.name,
            district: hub.district,
            kind: hub.kind,
            phone: hub.phone,
            tx: blocks[0].tx,
            ty: blocks[0].ty,
            rect,
            // the centre of the middle TILE (rect.x1 is inclusive, so + 1 keeps the half-tile offset)
            x: ((rect.x0 + rect.x1 + 1) / 2) * TILE,
            y: ((rect.y0 + rect.y1 + 1) / 2) * TILE
        });
        LANDMARKS.foliageClear.push({
            x: ((rect.x0 + rect.x1 + 1) / 2) * TILE,
            y: ((rect.y0 + rect.y1 + 1) / 2) * TILE
        });
    }
}

// Downtown: a 0.55 slab tower with a helipad and comm mast, facing a plaza block with a recessed armoured vault bay.
function stampTowerHub([west, east], r) {
    const meta = {
        ...buildingMeta(west.tx, west.ty, r),
        h: 0.55,
        roof: '#8b96a4',
        wall: '#6f7a88',
        dark: '#55606d',
        emblem: 'helipad',
        roofDetail: 'mast',
        neon: '#22e5ff',
        signText: 'VANGUARD'
    };
    for (let j = 0; j < 3; j++)
        for (let i = 0; i < 3; i++) {
            const apron = i === 0 && j === 2;
            setTile(west.tx + i, west.ty + j, apron ? T_PAVEMENT : T_BLDG, apron ? null : meta);
        }
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) setTile(east.tx + i, east.ty + j, T_PAVEMENT);
    setTile(east.tx + 1, east.ty + 1, T_BAY);
    const vx = (east.tx + 1) * TILE;
    const vy = (east.ty + 1) * TILE;
    for (const dy of [40, 72, 104])
        addBarrier(east.tx + 1, east.ty + 1, vx + 8, vy + dy, vx + TILE - 8, vy + dy + 12, 'bollard', GATE_TOP, {
            breakable: true
        });
    LANDMARKS.pickups.push({ kind: 'armor', color: '#5a8fd6', x: (east.tx + 0.5) * TILE, y: (east.ty + 2.5) * TILE });
}

// Parkside: four U-shaped housing courts whose yards face the cross street between them.
function stampCourtHub(blocks, hub, r) {
    const minBx = Math.min(...blocks.map((b) => b.bx));
    const minBy = Math.min(...blocks.map((b) => b.by));
    for (const b of blocks) {
        const left = b.bx === minBx;
        const top = b.by === minBy;
        const rows = rotateTemplate(TEMPLATES.U, left ? 2 : 0);
        for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) stampChar(b.tx + i, b.ty + j, rows[j][i], r);
        LANDMARKS.gangTurfs.push({
            x0: (b.tx + (left ? 0 : 1)) * TILE,
            y0: (b.ty + (top ? 1 : 2)) * TILE,
            x1: (b.tx + (left ? 2 : 3)) * TILE,
            y1: (b.ty + (top ? 3 : 4)) * TILE,
            jacket: HUB_ACCENT[hub.district]
        });
    }
}

// Midtown: a neon lounge open to the north, with a discreet VIP alley cut through the frontage.
function stampLoungeHub(blocks, hub, r) {
    const b = blocks[0];
    const rows = rotateTemplate(TEMPLATES.U, 2);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) stampChar(b.tx + i, b.ty + j, rows[j][i], r);
    setTile(b.tx, b.ty, T_ALLEY);
    setTile(b.tx + 2, b.ty, T_ALLEY);
    setTile(b.tx + 2, b.ty + 1, T_BLDG, {
        ...buildingMeta(b.tx + 2, b.ty + 1, r),
        neon: '#ff2bd6',
        signText: 'VELVET'
    });
    LANDMARKS.gangTurfs.push({
        x0: (b.tx + 1) * TILE,
        y0: (b.ty + 1) * TILE,
        x1: (b.tx + 3) * TILE,
        y1: (b.ty + 3) * TILE,
        jacket: HUB_ACCENT[hub.district]
    });
}

// Harbor: a container maze with an open drive lane down the middle and a truck bay at the far end.
function stampPierHub(blocks) {
    for (const b of blocks) {
        // Container stacks against the block's north wall with an open yard in front: the yard stays one connected
        // sheet of pavement (a maze of single-tile gaps would strand walkable islands between the steel).
        const mask = ['CCC', '...', '.Y.'];
        for (let j = 0; j < 3; j++)
            for (let i = 0; i < 3; i++) {
                const ch = mask[j][i];
                if (ch === 'C') setTile(b.tx + i, b.ty + j, T_BLDG, containerMeta(b.tx + i, b.ty + j));
                else if (ch === 'Y') setTile(b.tx + i, b.ty + j, T_BAY);
                else setTile(b.tx + i, b.ty + j, T_PAVEMENT);
            }
    }
    const last = blocks[blocks.length - 1];
    registerBay('export', last.tx + 1, last.ty + 1);
}

// Named flavour landmarks: the block keeps its random layout, but its most prominent building is re-signed with its own
// neon name, so each borough has recognisable frontage without a single extra tile of geometry.
function stampFlavor() {
    for (const f of FLAVOR) {
        const [bx, by] = f.block;
        // The named building can be in a neighbouring block when this one seeded no buildings at all (a wharf or a
        // vacant lot); the sign simply moves to the nearest frontage that exists.
        let best = null;
        for (const [dbx, dby] of flavorScanOrder) {
            const x0 = blockOrigin(bx + dbx);
            const y0 = blockOrigin(by + dby);
            if (x0 < 2 || y0 < 2 || x0 > MAP_SIZE - 5 || y0 > MAP_SIZE - 5) continue;
            for (let j = 0; j < 3; j++)
                for (let i = 0; i < 3; i++) {
                    const m = bldgMeta[y0 + j]?.[x0 + i];
                    if (!m || m.kind !== 'building') continue;
                    if (!best || m.h > best.m.h) best = { m, tx: x0 + i, ty: y0 + j };
                }
            if (best) break;
        }
        if (!best) continue;
        setTile(best.tx, best.ty, T_BLDG, { ...best.m, neon: f.neon, signText: f.name });
        LANDMARKS.flavor.push({
            id: f.id,
            name: f.name,
            district: f.district,
            tx: best.tx,
            ty: best.ty,
            x: (best.tx + 0.5) * TILE,
            y: (best.ty + 0.5) * TILE
        });
    }
}

// 1b. Authored water. Stamped BEFORE any block template so a flooded block is simply never stamped, and before
// carveRiver() so the seawall / ladder pass walls every new water edge for free.
//
// Three rules keep this engine-safe with no new physics or AI:
//   * a rect without `roads` only floods block tiles (avenue tiles stay asphalt, so they read as causeways);
//   * a rect WITH `roads` also floods the avenue tiles inside it, which is what fuses two water blocks into one body.
//     That is only legal when the melted run is exactly one block face long, so `validateCity()` will catch a mistake
//     as a 1-arm road tile or as a stranded walk island;
//   * a rect that cuts a channel-bank or district arterial must declare that coordinate in `cutArterials`.
const PRIMARY_AXES = new Set([2, 22, 46, 50, 74, 94]); // perimeter avenues, channel banks, district arterials
// Which axes of this water rect sit on a primary arterial it has not declared
const waterArterialCuts = (r) => {
    const declared = r.cutArterials ?? [];
    return [r.x0, r.x1, r.y0, r.y1].filter((axis) => PRIMARY_AXES.has(axis) && !declared.includes(axis));
};
function stampWater() {
    for (const r of WATER_RECTS) {
        const bad = waterArterialCuts(r);
        if (bad.length) throw new Error(`water rect "${r.id}" cuts primary arterial ${bad.join(',')} undeclared`);
    }
    for (const r of WATER_RECTS) {
        const keep = r.keep ?? [];
        for (let ty = Math.max(1, r.y0); ty <= Math.min(MAP_SIZE - 2, r.y1); ty++)
            for (let tx = Math.max(1, r.x0); tx <= Math.min(MAP_SIZE - 2, r.x1); tx++) {
                if (!r.roads && (tx % 4 === 2 || ty % 4 === 2)) continue; // never an avenue (those become causeways)
                if (keep.some((k) => tx >= k[0] && tx <= k[2] && ty >= k[1] && ty <= k[3])) {
                    // a pier pad: solid steel on the base pavement, so it is scenery, never a walkable island
                    setTile(tx, ty, T_BLDG, containerMeta(tx, ty));
                    continue;
                }
                setTile(tx, ty, T_WATER, null);
            }
    }
    // A flood can strand a one-tile pavement sliver in open water. Flood any ground tile that is next to water and has no
    // walk neighbour left (a building counts as one: its setback strip is walkable once applySetbacks runs). Repeat to
    // settle, so the walk graph never grows an island component. This walks the whole map, not just the rects: water
    // merged across a road now touches ground the author never named.
    const walkish = (t) => t === T_PAVEMENT || t === T_GRASS || t === T_ALLEY || t === T_ROAD_X || t === T_BLDG;
    for (let pass = 0; pass < 6; pass++) {
        const strip = [];
        for (let ty = 1; ty < MAP_SIZE - 1; ty++)
            for (let tx = 1; tx < MAP_SIZE - 1; tx++) {
                const t = mapGrid[ty][tx];
                if (t === T_WATER || !(t === T_PAVEMENT || t === T_GRASS || t === T_ALLEY)) continue;
                let water = false;
                let walk = false;
                for (const dv of DIR_VECS) {
                    const n = mapGrid[ty + dv.dy]?.[tx + dv.dx];
                    if (n === T_WATER) water = true;
                    else if (walkish(n)) walk = true;
                }
                if (water && !walk) strip.push([tx, ty]);
            }
        if (!strip.length) break;
        for (const [tx, ty] of strip) setTile(tx, ty, T_WATER, null);
    }
    // Piers and quays: open pavement re-stamped over the flood (and over the avenue stubs it left behind)
    for (const p of PIERS)
        for (let ty = p.y0; ty <= p.y1; ty++) for (let tx = p.x0; tx <= p.x1; tx++) setTile(tx, ty, T_PAVEMENT, null);
}

// 3f2. The Crosstown Greenway: the three rows of block row 11 become lawn coast to coast, except the open sea and the
// four arterial crossings. Every other N-S avenue is severed here (the street T's into the surface avenue at y=46 / y=50,
// which normaliseJunctions types as an ordinary 3-arm junction). No RNG. Must run before carveRiver(), which stamps
// the channel columns afterwards.
function stampGreenway() {
    if (!PARKWAY) return;
    for (let y = PARKWAY.promenade; y <= PARKWAY.park; y++)
        for (let x = 2; x <= MAP_SIZE - 3; x++) {
            if (mapGrid[y][x] === T_WATER) continue;
            if (x % 4 === 2 && GREENWAY_CROSSINGS.includes(x)) continue; // the crossing stays the base-grid avenue
            setTile(x, y, T_GRASS);
        }
    Object.assign(LANDMARKS.parkwayRect, {
        x0: 2,
        y0: PARKWAY.y0,
        x1: MAP_SIZE - 3,
        y1: PARKWAY.y1
    });
}

// 3f3. The Beltway (world/plan.js): a 7-wide ring of nested rectangles, layer by layer (terrace, verge, track, pass lane,
// track, verge, terrace). Overwrites the ring blocks and their avenues, so every cross street ends at the framing avenue.
// The channel columns only get their highway mask and apron here; carveRiver() builds the three-lane deck on top.
// Deterministic: the per-tile RNG is seeded from the tile, so it never touches the shared stream.
function stampBeltway() {
    const key = ([x, y]) => y * MAP_SIZE + x;
    const ramp = new Set();
    const refuge = new Set();
    const cross = new Set();
    for (const ic of BELTWAY_INTERCHANGES) {
        for (const layer of [0, 1, 5, 6]) ramp.add(key(beltwayTile(ic.leg, layer, ic.at)));
        refuge.add(key(beltwayTile(ic.leg, 3, ic.at)));
    }
    for (const c of BELTWAY_CROSSOVERS) cross.add(key(beltwayTile(c.leg, 3, c.at)));
    for (let ty = BELTWAY.y0; ty <= BELTWAY.y1; ty++)
        for (let tx = BELTWAY.x0; tx <= BELTWAY.x1; tx++) {
            const layer = beltwayLayer(tx, ty);
            if (layer < 0) continue;
            const i = ty * MAP_SIZE + tx;
            if (layer >= 2 && layer <= 4) highway[i] = 1;
            if (tx >= CHANNEL_X0 && tx <= CHANNEL_X1) {
                if (layer === 3) apron[i] = APRON.HWY_PASS; // the pass-lane deck: carveRiver() sets the tile itself
                continue;
            }
            apron[i] = APRON.NONE;
            apronSide[i] = 0;
            curb[i] = CURB.NONE;
            if (ramp.has(i))
                setTile(tx, ty, T_ROAD_H); // retyped by normaliseJunctions()
            else if (refuge.has(i)) {
                setTile(tx, ty, T_ALLEY);
                apron[i] = APRON.HWY_REFUGE;
            } else if (cross.has(i)) setTile(tx, ty, T_ROAD_V);
            else if (layer === 0 || layer === 6)
                stampChar(tx, ty, (tx + ty * 3) % 5 === 0 ? '.' : 'B', rngFor(tx * 7919 + ty * 104729 + 331));
            else if (layer === 1 || layer === 5) setTile(tx, ty, T_GRASS);
            else if (layer === 3) {
                setTile(tx, ty, T_ALLEY);
                apron[i] = APRON.HWY_PASS;
            } else setTile(tx, ty, T_ROAD_H); // a track: retyped by normaliseJunctions()
        }
    Object.assign(LANDMARKS.beltwayRect, { x0: BELTWAY.x0, y0: BELTWAY.y0, x1: BELTWAY.x1, y1: BELTWAY.y1 });
}

export function buildCity() {
    resetLamps();
    bays.length = 0;
    bayByTile.clear();
    payphones.length = 0;
    resetAnchors();
    LANDMARKS.gangTurfs.length = 0;
    if (LANDMARKS.superblocks) LANDMARKS.superblocks.length = 0;
    LANDMARKS.hubs.length = 0;
    LANDMARKS.flavor.length = 0;
    LANDMARKS.parkedCars.length = 0;
    LANDMARKS.pickups.length = 0;
    LANDMARKS.foliageClear.length = 0;
    LANDMARKS.keepClear.length = 0;
    LANDMARKS.hospitals.length = 0;
    LANDMARKS.precincts.length = 0;
    LANDMARKS.firehouses.length = 0;
    LANDMARKS.shops.length = 0;
    LANDMARKS.malls.length = 0;
    LANDMARKS.banks.length = 0;
    LANDMARKS.lotCars.length = 0;
    LANDMARKS.compoundLots.length = 0;
    LANDMARKS.firehouseLots.length = 0;
    LANDMARKS.parkingLots.length = 0;
    LANDMARKS.parkingCars.length = 0;
    resetInteriorsData();

    // 1. Base grid: sea, promenade strip, avenues, bare block interiors
    resetGrid();
    resetPatches(); // a rebuilt city has no scars
    for (let y = 0; y < MAP_SIZE; y++) {
        for (let x = 0; x < MAP_SIZE; x++) {
            if (x === 0 || y === 0 || x === MAP_SIZE - 1 || y === MAP_SIZE - 1) mapGrid[y][x] = T_WATER;
            else if (x === 1 || y === 1) mapGrid[y][x] = T_PAVEMENT;
            else {
                const isRoadX = x % 4 === 2;
                const isRoadY = y % 4 === 2;
                if (isRoadX && isRoadY) mapGrid[y][x] = T_ROAD_X;
                else if (isRoadY) mapGrid[y][x] = T_ROAD_H;
                else if (isRoadX) mapGrid[y][x] = T_ROAD_V;
                else mapGrid[y][x] = T_PAVEMENT;
            }
        }
    }

    // 1b. Stepped coastline: bay inlets bite into whole blocks (never an avenue), before any template can stamp there.
    stampWater();

    const inSuper = (bx, by, S) => bx >= S.bx0 && bx <= S.bx1 && by >= S.by0 && by <= S.by1;

    // 2. Regular blocks
    for (let by = 0; by < BLOCKS; by++) {
        for (let bx = 0; bx < BLOCKS; bx++) {
            if (inSuper(bx, by, PARK) || inSuper(bx, by, PLAZA) || inSuper(bx, by, YARD)) continue;
            if (inSuper(bx, by, MALL_DEF)) continue; // PR 19 Galleria: a 2x2 superblock swallowed below
            if (COMPOUND_BLOCKS.has(`${bx},${by}`)) continue; // hospitals / police precincts (stamped below)
            if (bx === BANK_DEF.bx && by === BANK_DEF.by) continue; // PR 19 Bank (stamped explicitly)
            if (inParkwayBlock(by)) continue; // the Crosstown Greenway owns this whole block row
            if (inBeltwayBlock(bx, by)) continue; // the Beltway ring owns these blocks (stamped below)
            if (inletCoversBlock(bx, by)) continue; // flooded by authored water
            if (inCentralPark(bx, by)) continue; // the park band / limb (stamped below)
            if (hubBlockKeys.has(`${bx},${by}`)) continue; // an Action Hub (stamped below)
            if (inSuperblock(bx, by)) continue; // a merged superblock (stamped below)
            const x0 = blockOrigin(bx);
            const y0 = blockOrigin(by);
            const d = districtAtTile(x0 + 1, y0 + 1);
            const r = rngFor(bx * 7919 + by * 104729 + 17);
            const fixed = FIXED[`${bx},${by}`];
            const tplName = fixed ? fixed.tpl : pickWeighted(DISTRICTS[d].blocks, r);
            const rot = fixed ? fixed.rot : Math.floor(r() * 4);
            const rows = rotateTemplate(TEMPLATES[tplName], rot);

            let turfMin = null;
            let turfMax = null;
            const pendingBays = [];
            for (let j = 0; j < 3; j++) {
                for (let i = 0; i < 3; i++) {
                    const x = x0 + i;
                    const y = y0 + j;
                    let ch = rows[j][i];
                    // Standard blocks get the old irregular pavement gaps
                    if (tplName === 'standard' && ch === 'B' && !(i === 1 && j === 1) && (x + y * 3) % 5 === 0)
                        ch = '.';
                    stampChar(x, y, ch, r);
                    if (ch === 'A' && (tplName === 'U' || tplName === 'L')) {
                        turfMin = turfMin ? { x: Math.min(turfMin.x, x), y: Math.min(turfMin.y, y) } : { x, y };
                        turfMax = turfMax ? { x: Math.max(turfMax.x, x), y: Math.max(turfMax.y, y) } : { x, y };
                    }
                    if (ch === 'Y') pendingBays.push([x, y]);
                }
            }
            for (const [bxx, byy] of pendingBays) registerBay(fixed.bay, bxx, byy);
            if (turfMin && d === D_MIDTOWN && tplName === 'U') {
                LANDMARKS.gangTurfs.push({
                    x0: turfMin.x * TILE,
                    y0: turfMin.y * TILE,
                    x1: (turfMax.x + 1) * TILE,
                    y1: (turfMax.y + 1) * TILE,
                    jacket: fixed?.turf || (LANDMARKS.gangTurfs.length % 2 ? '#be123c' : '#7c2d92')
                });
            }
        }
    }

    // 3a. Central Park: one continuous L (band + pond-block limb) with the lake across the seam. The park swallows
    // the interior avenues of both parts and the district row between them, so it declares that one arterial cut.
    const px0 = blockOrigin(PARK.bx0);
    const py0 = blockOrigin(PARK.by0);
    const px1 = blockOrigin(PARK.bx1) + 2;
    const py1 = blockOrigin(PARK.by1) + 2;
    const lx0 = blockOrigin(CENTRAL_PARK.limb.bx0);
    const ly0 = blockOrigin(CENTRAL_PARK.limb.by0);
    const lx1 = blockOrigin(CENTRAL_PARK.limb.bx1) + 2;
    const ly1 = blockOrigin(CENTRAL_PARK.limb.by1) + 2;
    // band: pavement ring, grass heart
    for (let y = py0; y <= py1; y++)
        for (let x = px0; x <= px1; x++) {
            const ring = x === px0 || x === px1 || y === py0 || y === py1;
            setTile(x, y, ring ? T_PAVEMENT : T_GRASS);
        }
    // limb: grass with a pavement edge on the avenue side only, so the L reads as one park
    for (let y = ly0; y <= ly1; y++)
        for (let x = lx0; x <= lx1; x++) {
            const ring = x === lx1 || y === ly0 || y === ly1;
            setTile(x, y, ring ? T_PAVEMENT : T_GRASS);
        }
    // the seam: the melted rows become lawn, always across the whole inter-avenue run so no road stub is left behind
    for (const y of [py1 + 1, ly0 - 1]) for (let x = lx0; x <= lx1; x++) setTile(x, y, T_GRASS);
    for (const pond of PONDS)
        for (let y = pond.y0; y <= pond.y1; y++) for (let x = pond.x0; x <= pond.x1; x++) setTile(x, y, T_WATER);
    Object.assign(LANDMARKS.parkRect, { x0: px0, y0: py0, x1: px1, y1: py1 });
    LANDMARKS.parkLimb = { x0: lx0, y0: ly0, x1: lx1, y1: ly1 };
    const pcx = (px0 + px1 + 1) / 2;
    const pcy = (py0 + py1 + 1) / 2;
    LANDMARKS.parkCenter = { x: pcx * TILE, y: pcy * TILE };
    LANDMARKS.parkLoop = [
        { x: (px1 - 0.5) * TILE, y: (py0 + 1.4) * TILE },
        { x: (px1 - 0.5) * TILE, y: (py1 - 0.5) * TILE },
        { x: (lx0 + 1.4) * TILE, y: (ly1 - 0.5) * TILE },
        { x: (lx0 + 1.4) * TILE, y: (ly0 + 1.4) * TILE }
    ];

    // 3b. Downtown Financial Plaza: tiled pavement, avenue between the blocks removed
    const qx0 = blockOrigin(PLAZA.bx0);
    const qy0 = blockOrigin(PLAZA.by0);
    const qx1 = blockOrigin(PLAZA.bx1) + 2;
    const qy1 = blockOrigin(PLAZA.by1) + 2;
    for (let y = qy0; y <= qy1; y++) for (let x = qx0; x <= qx1; x++) setTile(x, y, T_PAVEMENT);
    Object.assign(LANDMARKS.plazaRect, { x0: qx0, y0: qy0, x1: qx1, y1: qy1 });

    // 3c. Harbor container yard with the export shed, bay and the hidden tank
    const yx0 = blockOrigin(YARD.bx0);
    const yy0 = blockOrigin(YARD.by0);
    const yr = rngFor(4242);
    for (let j = 0; j < 3; j++)
        for (let i = 0; i < 7; i++) {
            const ch = YARD_MASK[j][i];
            const x = yx0 + i;
            const y = yy0 + j;
            if (ch === 'B')
                setTile(x, y, T_BLDG, { ...buildingMeta(x, y, yr), roof: '#7b7c76', wall: '#6a6b66', dark: '#52524e' });
            else if (ch === 'Y') setTile(x, y, T_BAY);
            else if (ch === 'T') {
                setTile(x, y, T_PAVEMENT);
                LANDMARKS.tank = { x: (x + 0.5) * TILE, y: (y + 0.5) * TILE, angle: -Math.PI * 0.5 };
            } else stampChar(x, y, ch, yr);
        }
    Object.assign(LANDMARKS.yardRect, { x0: yx0, y0: yy0, x1: yx0 + 6, y1: yy0 + 2 });
    registerBay('export', yx0 + 3, yy0 + 1);

    // 3d. Merged superblocks, district hubs, flavour landmarks, then the greenway band, then the river and its bridges.
    stampSuperblocks();
    stampHubs();
    stampFlavor();
    stampGreenway();
    stampBeltway();
    carveRiver();

    // 3e. Hospitals and police precincts: one of each on every river bank (L-shaped building + apron / impound yard)
    stampCompounds();
    // 3e2. PR 19 landmark blocks: the Galleria (full 3x3 concourse) and the Reserve Bank (3x2 hall + north rear alley).
    stampLandmarkBlocks();
    // 3e3. PR 22 district surface lots: force their tiles back to open pavement BEFORE applySetbacks() so no building
    // footprint, wall point or walk-node hole survives inside a lot.
    stampParkingLots();
    // 3f. Their fences, pedestrian wickets, breakable gate arms and bollards. Barrier indexing is finalised after
    // this, because carveRiver() alone cannot know about barriers that only exist once the compounds are stamped.
    stampCompoundBarriers();
    // PR 18 (cutaway interiors): applySetbacks() runs FIRST so every shop reuses the real, already-computed fp of its
    // building tile. stampInteriors() then carves the shell / doorway / glass / counter barriers before sealBarriers()
    // finalises the per-tile CSR + the breakable heal list (so glass heals by the 1800 px rule for free).
    applySetbacks();
    stampInteriors();
    // PR 19: turn the landmark blocks into walkable interiors (shell portals, atrium glass, vault room, kiosk bases).
    stampLandmarkInteriors();
    // PR 23: one ownable safehouse per district (stored apart from the eight shops; no barriers, no simRand).
    stampSafehouses();
    // Multi-story garages over the downtown and harbor lots + the Plaza Skydeck: stacked decks and level barriers
    // (world/garages.js). Nothing here touches mapGrid / LANDMARKS / simRand; it must precede sealBarriers().
    stampGarages(LANDMARKS.parkingLots);
    // 3g. Re-type every junction tile. Organic layouts (a superblock that swallows one arm, a cross-town arterial
    // crossing an avenue) produce a 3-arm or corner crossing from ordinary H/V stamps, but every consumer keys off the
    // TILE TYPE: the traffic AI only rolls turns on T_ROAD_X, render.js paints zebra crossings / kerbs per arriving arm,
    // and buildSignals only signals T_ROAD_X. Doing it once here means every stamp site stays type-agnostic.
    normaliseJunctions();
    // PR 22: signal poles stand on the 32-48 px sidewalk setback of an avenue-adjacent corner tile, never in the road.
    // The predicate is evaluated AFTER setbacks/interiors, so a building footprint or shop shell is known exactly.
    buildSignals((x, y, ntx, nty) => {
        const t = mapGrid[nty][ntx];
        if (t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X || t === T_WATER) return false;
        const i = nty * MAP_SIZE + ntx;
        if (apron[i] || curb[i]) return false;
        for (const dx of [-4, 4]) for (const dy of [-4, 4]) if (isWallPoint(x + dx, y + dy)) return false;
        return true;
    });
    sealBarriers();

    buildRoadGraph();
    buildWalkGraph();

    // 4. Anchors resolved against the finished map
    const taken = new Set();
    const spawnTx = Math.floor(pcx);
    LANDMARKS.playerSpawn = { x: (spawnTx + 0.5) * TILE, y: (py0 + 0.7) * TILE };
    taken.add(py0 * MAP_SIZE + spawnTx);
    LANDMARKS.parkedCars.push(
        { type: 'hellcrab', x: (spawnTx + 1.35) * TILE, y: (py0 + 0.32) * TILE, angle: 0 },
        { type: 'blitz', x: (px0 + 0.35) * TILE, y: (py0 + 0.35) * TILE, angle: Math.PI * 0.5 }
    );

    const phones = [
        { at: [spawnTx, py0], label: 'CENTRAL PARK NORTH PHONE' },
        { at: [px0, Math.floor(pcy)], label: 'PARKSIDE WEST PAYPHONE' },
        { at: [Math.floor((qx0 + qx1) / 2), qy1], label: 'FINANCIAL PLAZA PAYPHONE' },
        { at: [yx0 + 1, yy0 + 2], label: 'HARBOR YARD PAYPHONE' },
        { at: [22, 36], label: 'MIDTOWN PAYPHONE' }
    ];
    // One ringing phone per Action Hub: the four gang contacts each hold court at their district's hub.
    for (const hub of LANDMARKS.hubs)
        phones.push({ at: [Math.floor(hub.x / TILE), Math.floor(hub.y / TILE)], label: hub.phone });
    for (const ph of phones) {
        const pt = pavementNear(ph.at[0], ph.at[1], taken);
        payphones.push({
            x: (pt.tx + 0.5) * TILE,
            y: (pt.ty + 0.5) * TILE,
            ringPhase: simRand() * PHONE_RING_PERIOD, // seconds into the ring cycle
            label: ph.label
        });
    }

    const pk = (kind, color, tx, ty) => {
        const pt = pavementNear(tx, ty, taken);
        LANDMARKS.pickups.push({ kind, color, x: (pt.tx + 0.5) * TILE, y: (pt.ty + 0.5) * TILE });
    };
    // PR 21: free curbside Uzis / Rockets are gone. What is left are HIDDEN STASHES: one tucked-away cache per weapon,
    // each with its own respawn timer (the rocket is the high-risk one). `pavementNear` keeps every stash on walkable
    // ground and off any tile already claimed by a payphone, bay or shop.
    // PR 21 removed the three free street caches (park-centre Uzi + two open Rockets). Their spots stay in the foliage
    // keep-out ring so the seeded city's trees stay byte-identical (see LANDMARKS.foliageClear).
    LANDMARKS.foliageClear.push({ x: LANDMARKS.parkCenter.x, y: LANDMARKS.parkCenter.y });
    for (const [ftx, fty] of [
        [yx0 + 3, yy0 + 2],
        [50, 18]
    ]) {
        const pt = pavementNear(ftx, fty, taken);
        LANDMARKS.foliageClear.push({ x: (pt.tx + 0.5) * TILE, y: (pt.ty + 0.5) * TILE });
    }

    const STASH = {
        pistol: '#9aa4ae',
        shotgun: '#8fa3b8',
        molotov: '#ff8a2a',
        grenade: '#7ea24f',
        uzi: '#f59e0b',
        rocket: '#ff6a1f'
    };
    const stash = (key, amount, tx, ty, respawn) => {
        const pt = pavementNear(tx, ty, taken);
        LANDMARKS.pickups.push({
            kind: 'weapon',
            slot: WIDX[key],
            amount,
            color: STASH[key],
            x: (pt.tx + 0.5) * TILE,
            y: (pt.ty + 0.5) * TILE,
            respawn,
            stash: true
        });
    };
    const parkT = { x: Math.floor(LANDMARKS.parkRect.x0), y: Math.floor(LANDMARKS.parkRect.y1) };
    const yardT = { x: Math.floor(LANDMARKS.yardRect.x0), y: Math.floor(LANDMARKS.yardRect.y0) };
    const tankT = { x: Math.floor(LANDMARKS.tank.x / TILE), y: Math.floor(LANDMARKS.tank.y / TILE) };
    const turfHead = LANDMARKS.gangTurfs[0];
    const turfT = turfHead
        ? {
              x: Math.floor((turfHead.x0 + turfHead.x1) / 2 / TILE),
              y: Math.floor((turfHead.y0 + turfHead.y1) / 2 / TILE)
          }
        : { x: 8, y: 46 };
    stash('pistol', 12, parkT.x, parkT.y, 60); // park service edge
    stash('shotgun', 8, turfT.x, turfT.y + 1, 120); // Midtown turf courtyard
    stash('molotov', 3, 26, 33, 90); // behind the liquor row
    stash('grenade', 2, yardT.x + 1, yardT.y + 1, 120); // harbor container yard
    stash('uzi', 40, 16, 42, 90); // Midtown back street, clear of the Galleria superblock (x 19..25, y 35..41)
    stash('rocket', 2, tankT.x - 1, tankT.y + 1, 180); // high-risk: beside the hidden tank
    pk('armor', '#5a8fd6', qx0 + 3, qy0 + 1);
    pk('health', '#3fbf5f', 10, 44);
    pk('bribe', '#ffd400', 20, 10);
    pk('health', '#3fbf5f', 40, 40);

    const turf0 = LANDMARKS.gangTurfs[0];
    LANDMARKS.missions.hotCar = turf0
        ? { x: (turf0.x0 + turf0.x1) / 2, y: (turf0.y0 + turf0.y1) / 2 }
        : { x: 8.5 * TILE, y: 44.5 * TILE };
    LANDMARKS.missions.boss = { x: ((qx0 + qx1 + 1) / 2) * TILE, y: ((qy0 + qy1 + 1) / 2) * TILE };
    LANDMARKS.missions.vanSpawn = { x: 21.5 * TILE, y: getLaneCoord(30, 0) };
    LANDMARKS.missions.drop = { x: (yx0 + 3.5) * TILE, y: (yy0 + 2.5) * TILE };

    LANDMARKS.exportBoard = { x: (yx0 + 1.5) * TILE, y: (yy0 + 1.5) * TILE };
    LANDMARKS.keepClear.push(
        LANDMARKS.exportBoard,
        LANDMARKS.playerSpawn,
        LANDMARKS.tank,
        LANDMARKS.missions.hotCar,
        LANDMARKS.missions.boss,
        LANDMARKS.missions.drop,
        ...LANDMARKS.parkedCars,
        ...bays.map((b) => ({ x: b.ex, y: b.ey })),
        ...bays
    );

    // 5. Compound anchors last: every payphone and pickup above already claimed its tile
    placeCompoundAnchors();

    for (const s of INTERIORS) {
        const c = shopCenter(s);
        LANDMARKS.shops.push({
            id: s.id,
            kind: s.kind,
            name: s.name,
            jeweler: s.jeweler,
            x: c.x,
            y: c.y,
            rect: s.rect,
            shop: s
        });
    }
    // PR 19: the two set-pieces are surfaced for the minimap (mall always bright, bank dims while locked down).
    LANDMARKS.malls.length = 0;
    LANDMARKS.banks.length = 0;
    for (const i of LANDMARK_INTERIORS) {
        const c = shopCenter(i);
        const entry = { id: i.id, kind: i.kind, name: i.name, x: c.x, y: c.y, rect: i.rect };
        (i.kind === 'mall' ? LANDMARKS.malls : LANDMARKS.banks).push(entry);
    }

    if (import.meta.env?.DEV) {
        const v = validateCity();
        if (!v.ok) console.error('City invalid', v.errors);
    }
}

// Re-types a road tile from its arms, so every stamp site can stay type-agnostic: a straight E-W run is T_ROAD_H, a
// straight N-S run is T_ROAD_V, and everything else (a T, a cross, a 90-degree corner) is T_ROAD_X. Bridge decks and
// stunt ramps are skipped: they keep their own surface semantics and the bascule queue.
function normaliseJunctions() {
    for (let ty = 1; ty < MAP_SIZE - 1; ty++)
        for (let tx = 1; tx < MAP_SIZE - 1; tx++) {
            if (!isRoadTileType(mapGrid[ty][tx]) || mapGrid[ty][tx] === T_ROAD_X || bldgMeta[ty][tx]) continue;
            const n = isRoadCell(tx, ty - 1);
            const s = isRoadCell(tx, ty + 1);
            const e = isRoadCell(tx + 1, ty);
            const w = isRoadCell(tx - 1, ty);
            const arms = (n ? 1 : 0) + (s ? 1 : 0) + (e ? 1 : 0) + (w ? 1 : 0);
            if (arms >= 3) mapGrid[ty][tx] = T_ROAD_X;
            else if (n && s) mapGrid[ty][tx] = T_ROAD_V;
            else if (e && w) mapGrid[ty][tx] = T_ROAD_H;
            else mapGrid[ty][tx] = T_ROAD_X; // corner or stub end
        }
}

// Flood-fills the walk graph and returns the component sizes. Used by validateCity to hold the "two banks" property at
// build time instead of relying on a test being run.
function walkComponentSizes() {
    const N = walkNodes;
    const E = walkEdges;
    const comp = new Int32Array(N.count).fill(-1);
    const sizes = [];
    for (let s = 0; s < N.count; s++) {
        if (comp[s] >= 0) continue;
        const id = sizes.length;
        let size = 0;
        const stack = [s];
        comp[s] = id;
        while (stack.length) {
            const n = stack.pop();
            size++;
            for (let e = N.start[n]; e < N.start[n + 1]; e++)
                if (comp[E.to[e]] < 0) {
                    comp[E.to[e]] = id;
                    stack.push(E.to[e]);
                }
        }
        sizes.push(size);
    }
    return sizes;
}

// Structural invariants the simulation and the AI rely on. Dev-only: a broken layout should fail loudly at build time
// rather than surface later as a mystery traffic jam or an unreachable payphone.
export function validateCity() {
    const errors = [];
    const net = validateRoadNetwork();
    if (!net.ok)
        errors.push(
            `road network: ${net.deadEnds.length} dead end(s), ${net.connected}/${net.total} tiles connected` +
                (net.deadEnds.length ? ` (first at ${net.deadEnds[0].join(',')})` : '')
        );
    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            if (!isRoadTileType(mapGrid[ty][tx])) continue;
            let n = 0;
            for (const dv of DIR_VECS) if (isRoadCell(tx + dv.dx, ty + dv.dy)) n++;
            if (n < 2) errors.push(`road tile ${tx},${ty} has ${n} road neighbour(s)`);
            if (n >= 3 && mapGrid[ty][tx] !== T_ROAD_X) errors.push(`junction ${tx},${ty} is not T_ROAD_X`);
        }
    // The city is two banks either side of the channel, and merging may never strand a walkable island.
    const sizes = walkComponentSizes();
    if (sizes.length !== 2) errors.push(`walk graph has ${sizes.length} components (expected 2): ${sizes.join(',')}`);
    else if (Math.min(...sizes) < 500) errors.push(`a walk bank is too small: ${sizes.join(',')}`);
    // A superblock may never pave over the primary arterials, and its single roof plate must be fully solid.
    for (const s of SUPERBLOCKS) {
        if (!crossesPrimaryArterial(s)) continue;
        const declared = s.cutArterials ?? [];
        const bad = crossedArterials(s).filter((v) => !declared.includes(v));
        errors.push(`superblock "${s.id}" cuts primary arterial ${bad.join(',')}`);
    }
    for (const r of WATER_RECTS) {
        const bad = waterArterialCuts(r);
        if (bad.length) errors.push(`water rect "${r.id}" cuts primary arterial ${bad.join(',')}`);
    }
    // The Beltway owns its blocks outright: no authored footprint, lot or bay may sit inside the ring band, and every
    // median refuge must be a clean pedestrian crossing between two junction tiles of the two tracks.
    for (const s of SUPERBLOCKS)
        for (let bx = s.bx0; bx <= s.bx1; bx++)
            for (let by = s.by0; by <= s.by1; by++)
                if (BELTWAY_BLOCKS.has(`${bx},${by}`))
                    errors.push(`superblock "${s.id}" overlaps the beltway at ${bx},${by}`);
    for (const h of LANDMARKS.hubs)
        for (const [hx, hy] of [
            [h.rect.x0, h.rect.y0],
            [h.rect.x1, h.rect.y1]
        ])
            if (beltwayLayer(hx, hy) >= 0) errors.push(`hub "${h.id}" overlaps the beltway`);
    for (const lot of LANDMARKS.parkingLots)
        if (beltwayLayer(lot.rect.x0, lot.rect.y0) >= 0 || beltwayLayer(lot.rect.x1, lot.rect.y1) >= 0)
            errors.push(`parking lot "${lot.id}" overlaps the beltway`);
    for (const ic of BELTWAY_INTERCHANGES) {
        const [rx, ry] = beltwayTile(ic.leg, 3, ic.at);
        const [ox, oy] = beltwayTile(ic.leg, 2, ic.at);
        const [ix, iy] = beltwayTile(ic.leg, 4, ic.at);
        if (mapGrid[ry][rx] !== T_ALLEY || apron[ry * MAP_SIZE + rx] !== APRON.HWY_REFUGE)
            errors.push(`beltway refuge ${ic.id} at ${rx},${ry} is not a refuge tile`);
        if (mapGrid[oy][ox] !== T_ROAD_X || mapGrid[iy][ix] !== T_ROAD_X)
            errors.push(`beltway refuge ${ic.id} does not sit between two track junctions`);
    }
    const spot = LANDMARKS.playerSpawn;
    if (walkNodeAt[Math.floor(spot.y / TILE) * MAP_SIZE + Math.floor(spot.x / TILE)] < 0)
        errors.push('playerSpawn is not on a walk node');
    for (const ph of payphones)
        if (walkNodeAt[Math.floor(ph.y / TILE) * MAP_SIZE + Math.floor(ph.x / TILE)] < 0)
            errors.push(`payphone "${ph.label}" is not on a walk node`);
    if (barrierTable.count >= BARRIER_MAX) errors.push('barrier table is full');
    return { ok: errors.length === 0, errors };
}

// Pull each building's footprint back from any avenue it touches, so the pavement under the tile becomes a walkable
// sidewalk. The width is rolled per block face so every building along one face lines up.
function applySetbacks() {
    const dirs = [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1]
    ]; // E, S, W, N (matches DIR_VECS)
    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            const m = bldgMeta[ty][tx];
            if (mapGrid[ty][tx] !== T_BLDG || !m || m.kind !== 'building') continue; // compounds set their own fp
            if (m.compound) continue; // a shared mass: one fp object cannot describe its hundreds of tiles
            const wide = DISTRICTS[districtAtTile(tx, ty)].bldg.wideWalk ?? 0.3;
            const bx = Math.floor((tx - 3) / 4);
            const by = Math.floor((ty - 3) / 4);
            const inset = dirs.map(([dx, dy], d) => {
                if (!isRoadCell(tx + dx, ty + dy)) return 0;
                return rngFor(bx * 131 + by * 977 + d * 7 + 5)() < wide ? SIDEWALK_WIDE : SIDEWALK;
            });
            if (!inset.some((v) => v > 0)) continue;
            m.fp = {
                x0: tx * TILE + inset[2],
                y0: ty * TILE + inset[3],
                x1: (tx + 1) * TILE - inset[0],
                y1: (ty + 1) * TILE - inset[1]
            };
        }
}

// Dev check: every road tile needs 2+ road neighbours and all roads form one connected network
export function validateRoadNetwork() {
    const deadEnds = [];
    let first = null;
    let total = 0;
    for (let y = 0; y < MAP_SIZE; y++)
        for (let x = 0; x < MAP_SIZE; x++) {
            if (!isRoadTileType(mapGrid[y][x])) continue;
            total++;
            first = first || [x, y];
            let n = 0;
            for (const dv of DIR_VECS) if (isRoadCell(x + dv.dx, y + dv.dy)) n++;
            if (n < 2) deadEnds.push([x, y]);
        }
    const seen = new Set([first[1] * MAP_SIZE + first[0]]);
    const stack = [first];
    while (stack.length) {
        const [x, y] = stack.pop();
        for (const dv of DIR_VECS) {
            const nx = x + dv.dx;
            const ny = y + dv.dy;
            if (!isRoadCell(nx, ny) || seen.has(ny * MAP_SIZE + nx)) continue;
            seen.add(ny * MAP_SIZE + nx);
            stack.push([nx, ny]);
        }
    }
    return { ok: deadEnds.length === 0 && seen.size === total, deadEnds, connected: seen.size, total };
}

// --- HELPER UTILITIES ---
export function tileAtWorld(wx, wy) {
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return T_WATER;
    return mapGrid[ty][tx];
}

function isBayShutAt(wx, wy) {
    if (tileAtWorld(wx, wy) !== T_BAY) return false;
    return isBayShut(Math.floor(wx / TILE), Math.floor(wy / TILE));
}

// Hard walls at a world point: building tiles are only solid inside their setback footprint, shut bays are solid.
// An ENTERABLE shop (BF.ENTERABLE) is solid only on its ~12 px shell band, so the floor, doorway and glass openings
// pass here; a robbed shop's steel shutter closes the front band again.
export function isWallPoint(wx, wy) {
    const t = tileAtWorld(wx, wy);
    if (t === T_BLDG) {
        const meta = bldgMeta[Math.floor(wy / TILE)][Math.floor(wx / TILE)];
        if (meta?.interior) return interiorWallAt(meta.interior, wx, wy);
        const fp = meta?.fp;
        if (fp) return wx >= fp.x0 && wx < fp.x1 && wy >= fp.y0 && wy < fp.y1;
        return true;
    }
    return isBayShutAt(wx, wy);
}

// Solid for pedestrians, spawns and shops: walls plus open water
export function isSolidPoint(wx, wy) {
    const t = tileAtWorld(wx, wy);
    if (t === T_BLDG) return isWallPoint(wx, wy);
    return isSolidTile(t) || isBayShutAt(wx, wy);
}

// Pedestrian-walkable ground: pavement/grass tiles plus the sidewalk strip in front of a building.
// Inside an ENTERABLE shop's mass it is never "sidewalk" (the floor is interior, not a commuter path), which keeps the
// ambient spawner's accept/reject decision for a shop tile bit-identical to the plain building it replaced.
export function isSidewalkAt(wx, wy) {
    const t = tileAtWorld(wx, wy);
    if (t === T_BLDG) {
        const meta = bldgMeta[Math.floor(wy / TILE)][Math.floor(wx / TILE)];
        if (meta?.interior) return !inInteriorRectAt(wx, wy);
        return !isSolidPoint(wx, wy);
    }
    return isSidewalkTile(t);
}

// level / z: the stacked floor and feet height of the body (see upperBlocked). Level 0 is the legacy ground-plane test.
export function isSolidAt(wx, wy, radius = 12, level = 0, z = 0) {
    if (level > 0 && hasDecks())
        return cornersHit(wx, wy, radius, (px, py) => upperBlocked(px, py, level, z, isSolidPoint));
    if (interiorBlocksCircle(wx, wy, radius, true)) return true; // exact circle-vs-AABB for enterable shell/counter/glass
    const pts = [
        [wx - radius, wy - radius],
        [wx + radius, wy - radius],
        [wx - radius, wy + radius],
        [wx + radius, wy + radius]
    ];
    for (const [px, py] of pts) {
        if (isSolidPoint(px, py)) return true;
    }
    return false;
}

const cornersHit = (wx, wy, radius, fn) =>
    fn(wx - radius, wy - radius) ||
    fn(wx + radius, wy - radius) ||
    fn(wx - radius, wy + radius) ||
    fn(wx + radius, wy + radius);
const offWorld = (px, py) => px < 0 || py < 0 || px >= WORLD_SIZE || py >= WORLD_SIZE;

// A point for a walker on stacked `level` (> 0) with its feet at z: open floor wherever that level's deck or ramp
// covers it. Off the deck it is only a step down when the surface below is within STEP_UP of the feet (the foot of a
// ramp), and then that lower floor's own rules apply; anything deeper is the deck edge, which blocks (no walking off).
function upperBlocked(px, py, level, z, groundFn) {
    if (offWorld(px, py)) return true;
    for (let L = level; L > 0; L--) {
        // on a deck: open floor, except for that level's own parapets / ramp rails (a walker never steps through them)
        const dz = deckZAt(px, py, L);
        if (dz >= 0) return !!lowBarrierAt(px, py, dz, true, L);
        const below = surfaceAt(px, py, L - 1).z;
        if (below < z - STEP_UP) return true;
        z = below;
    }
    return groundFn(px, py);
}

// Hard walls only (bullets pass over rails and water, and shatter glass rather than stopping dead on it)
export function isWallAt(wx, wy, radius = 3) {
    if (interiorBlocksCircle(wx, wy, radius, false)) return true; // exact shell/shutter test for thin interior walls
    return cornersHit(wx, wy, radius, isWallPoint);
}

// What stops a car of radius `radius` at height z: true (hard wall / world edge), a low barrier object, or null.
// Open water does not stop a car: it falls in. On stacked `level` > 0 a corner over that level's deck only meets the
// deck's own barriers; a corner past the deck edge meets the ground walls (a car may drive off the edge and fall).
// PR 19: the mall's concourse is drive-through-able. Its doorway rules are applied per corner BEFORE the generic wall
// test: E/W foot portals stop every vehicle, N/S atrium portals stop heavy rigs (radius >= 17) but let a compact car
// reach the breakable atrium glass, and once inside the concourse the fountain / columns / kiosks / shell all collide.
export function blockerAt(wx, wy, radius, z, level = 0) {
    let low = null;
    if (level === 0 && typeof radius === 'number' && radius > 0) {
        const lm = landmarkAt(wx, wy, radius + 12);
        if (lm && lm.kind === 'mall') {
            const mb = mallCarRuleBox(lm, wx, wy, radius);
            if (mb === true) return true;
            if (mb) low ||= mb;
            if (
                wx >= lm.rect.x0 &&
                wx <= lm.rect.x1 &&
                wy >= lm.rect.y0 &&
                wy <= lm.rect.y1 &&
                mallBlocksCircle(lm, wx, wy, radius)
            )
                return true;
        }
    }
    for (const [px, py] of [
        [wx - radius, wy - radius],
        [wx + radius, wy - radius],
        [wx - radius, wy + radius],
        [wx + radius, wy + radius]
    ]) {
        if (offWorld(px, py)) return true;
        if (level > 0 && deckZAt(px, py, level) >= 0) {
            const d = lowBarrierAt(px, py, z, false, level);
            if (d && !low) low = d;
            continue;
        }
        if (isWallPoint(px, py) || inShopRectAt(px, py)) return true;
        const b = lowBarrierAt(px, py, z, false);
        if (b && !low) low = b;
    }
    return low;
}

// On foot (or swimming): walls, the world edge and non-climbable barriers stop you; water does not.
// level / z: as isSolidAt (a walker on a deck stays on it, and steps down only at the foot of a ramp).
export function walkBlockedAt(wx, wy, radius, level = 0, z = 0) {
    if (level > 0 && hasDecks())
        return cornersHit(wx, wy, radius, (px, py) => upperBlocked(px, py, level, z, walkPoint));
    if (interiorBlocksCircle(wx, wy, radius, true)) return true; // exact circle-vs-AABB: thin shell / jamb can never wedge
    return cornersHit(wx, wy, radius, walkPoint);
}
const walkPoint = (px, py) => offWorld(px, py) || isWallPoint(px, py) || !!lowBarrierAt(px, py, 0, true);

// --- ROAD LANE & AI NAVIGATION HELPERS ---
export { DIR_VECS, LANE_OFFSET, getLaneCoord, isRoadCell, isRoadTileType, junctionKey, speedMulAt };

export function normalizeAngle(a) {
    return Math.atan2(Math.sin(a), Math.cos(a));
}

export function angleToRoadDir(angle) {
    const norm = ((Math.round(angle / (Math.PI * 0.5)) % 4) + 4) % 4;
    return norm; // 0: East, 1: South, 2: West, 3: North
}

// Line-of-sight raycast so cops/enemies don't shoot into brick walls (or through a barge's steel containers):
// water and rails don't block the view.
export function hasLineOfSight(x1, y1, x2, y2) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(2, Math.ceil(dist / 36));
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const sx = x1 + (x2 - x1) * t;
        const sy = y1 + (y2 - y1) * t;
        if (isWallPoint(sx, sy) || bargeContainerSolid(sx, sy)) return false;
    }
    return true;
}

// Same, but for cars: open river blocks the line, except the drawbridge gap (cops will chase over the jump)
export function hasDriveLine(x1, y1, x2, y2) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(2, Math.ceil(dist / 36));
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const sx = x1 + (x2 - x1) * t;
        const sy = y1 + (y2 - y1) * t;
        if (isWallPoint(sx, sy)) return false;
        const s = surfaceAt(sx, sy);
        if (s.water && !s.gap) return false;
    }
    return true;
}

// Weighted Grid Flow-Field for Police Pursuit (strongly prefers roads over sidewalks, alleys sit in between!)
export { policeFlowDist };
const flowHeap = new MinHeap();

// Fills `dist` with road-weighted path cost to the tile under (wx, wy); police and rescue vehicles share it
export function buildFlowField(dist, wx, wy) {
    for (let y = 0; y < MAP_SIZE; y++) {
        dist[y].fill(9999);
    }
    const ptx = Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(wx / TILE)));
    const pty = Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(wy / TILE)));
    if (isSolidTile(mapGrid[pty][ptx]) && isSolidPoint(wx, wy)) return;

    flowHeap.clear();
    dist[pty][ptx] = 0;
    flowHeap.push(0, pty * MAP_SIZE + ptx);

    while (flowHeap.size > 0) {
        const idx = flowHeap.pop();
        const cost = flowHeap.popCost;
        const cx = idx % MAP_SIZE;
        const cy = (idx / MAP_SIZE) | 0;
        if (cost > dist[cy][cx]) continue;

        for (const dv of DIR_VECS) {
            const ntx = cx + dv.dx;
            const nty = cy + dv.dy;
            if (ntx < 1 || nty < 1 || ntx >= MAP_SIZE - 1 || nty >= MAP_SIZE - 1) continue;
            // Roads cost 1, alleys/bays 2.5-3, pavement/grass 4.5 so cruisers stick to avenues until the final approach
            let stepCost = TILE_PROPS[mapGrid[nty][ntx]].flowCost;
            if (stepCost === Infinity || (mapGrid[nty][ntx] === T_BAY && isBayShut(ntx, nty))) continue;
            stepCost += bridgeTileCost(ntx, nty); // an opening bascule: distant units prefer the other two bridges
            const nextCost = cost + stepCost;
            if (nextCost < dist[nty][ntx]) {
                dist[nty][ntx] = nextCost;
                flowHeap.push(nextCost, nty * MAP_SIZE + ntx);
            }
        }
    }
}

export function updatePoliceFlowField() {
    buildFlowField(policeFlowDist, player.x, player.y);
}

// Is a world point inside (or within `margin` px of) the camera view? Nothing may pop in or out of existence there.
export function isOnScreen(x, y, margin = 120) {
    const hw = view.w / 2 / camera.zoom + margin;
    const hh = view.h / 2 / camera.zoom + margin;
    return Math.abs(x - camera.x) < hw && Math.abs(y - camera.y) < hh;
}

// Right-hand lane spawn on a given road tile, or null if blocked by another car
function laneSpawnAt(tx, ty) {
    if (!isRoadCell(tx, ty)) return null;
    const t = mapGrid[ty][tx];
    let dir;
    if (t === T_ROAD_H) {
        dir = simRand() < 0.5 ? 0 : 2;
    } else if (t === T_ROAD_V) {
        dir = simRand() < 0.5 ? 1 : 3;
    } else {
        const validDirs = [0, 1, 2, 3].filter((d) => isRoadCell(tx + DIR_VECS[d].dx, ty + DIR_VECS[d].dy));
        if (validDirs.length === 0) return null;
        dir = validDirs[Math.floor(simRand() * validDirs.length)];
    }

    const sx = dir === 1 || dir === 3 ? getLaneCoord(tx, dir) : (tx + 0.5) * TILE;
    const sy = dir === 0 || dir === 2 ? getLaneCoord(ty, dir) : (ty + 0.5) * TILE;

    if (isOnScreen(sx, sy)) return null;
    // Ensure no immediate overlap with existing cars
    for (const other of cars) {
        if (Math.hypot(other.x - sx, other.y - sy) < 85) return null;
    }
    return { x: sx, y: sy, dir, angle: DIR_VECS[dir].ang };
}

// Picks a clean right-hand lane spawn point at a desired distance band from (cx, cy)
export function pickRoadSpawnNear(cx, cy, minDist, maxDist) {
    for (let tries = 0; tries < 28; tries++) {
        const ang = simRand() * Math.PI * 2;
        const dist = minDist + simRand() * (maxDist - minDist);
        const spot = laneSpawnAt(
            Math.floor((cx + Math.cos(ang) * dist) / TILE),
            Math.floor((cy + Math.sin(ang) * dist) / TILE)
        );
        if (spot) return spot;
    }
    return null;
}

// Any lane on the map (initial population)
export function pickRoadSpawnAnywhere() {
    for (let tries = 0; tries < 60; tries++) {
        const spot = laneSpawnAt(
            2 + Math.floor(simRand() * (MAP_SIZE - 4)),
            2 + Math.floor(simRand() * (MAP_SIZE - 4))
        );
        if (spot) return spot;
    }
    return null;
}

// Adjusts a steering angle using left/right feeler whiskers to avoid walls & water.
// asCar: water is not an obstacle (cops must be able to line up the drawbridge jump), breakable barriers neither
export function applyWallFeelers(x, y, desiredAngle, lookDist = 64, asCar = false) {
    const blocked = asCar
        ? (px, py) =>
              cornersHit(px, py, 14, (cx, cy) => {
                  if (offWorld(cx, cy) || isWallPoint(cx, cy)) return true;
                  const b = lowBarrierAt(cx, cy, 0, false);
                  return !!b && !b.breakable;
              })
        : (px, py) => isSolidAt(px, py, 14);
    if (!blocked(x + Math.cos(desiredAngle) * lookDist, y + Math.sin(desiredAngle) * lookDist)) {
        return desiredAngle;
    }
    const offsets = [0.42, -0.42, 0.85, -0.85, 1.3, -1.3];
    for (const off of offsets) {
        const testAng = desiredAngle + off;
        if (!blocked(x + Math.cos(testAng) * lookDist, y + Math.sin(testAng) * lookDist)) {
            return testAng;
        }
    }
    return desiredAngle + Math.PI * 0.5;
}
