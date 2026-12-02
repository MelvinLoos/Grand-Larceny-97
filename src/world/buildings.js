// BuildingRegistry: one row per generic building / container tile (id 0 = none). Typed columns hold the hot,
// numeric facts; `meta` keeps the legacy look object (roof / wall / window colours, footprint) that render and
// collision still read. Compound kinds (hospital, precinct, ...) are one shared meta across their tiles and carry
// flags + the range of AnchorTable rows that belong to the compound.
export const BK = {
    NONE: 0,
    GENERIC: 1,
    CONTAINER: 2,
    HOSPITAL: 3,
    PRECINCT: 4,
    FIREHOUSE: 5,
    GUN_SHOP: 6,
    STORE: 7,
    MALL: 8,
    BANK: 9,
    SAFEHOUSE: 10
};

// Compound capability bits (ENGINE-SPEC §2.6 `flags`)
export const BF = {
    ENTERABLE: 1,
    ROOF_ACCESS: 2,
    HAS_ALARM: 4,
    EXPLOSIVE_PUMPS: 8,
    IMPOUND: 16,
    RESPAWN_WASTED: 32,
    RESPAWN_BUSTED: 64
};

const MAX = 65535;

export const buildings = {
    kind: new Uint8Array(MAX + 1),
    tx: new Uint16Array(MAX + 1),
    ty: new Uint16Array(MAX + 1),
    heightPx: new Float32Array(MAX + 1), // meta.h: extrusion height
    flags: new Uint16Array(MAX + 1), // BF bits
    anchorStart: new Uint16Array(MAX + 1), // first AnchorTable row of this compound
    anchorCount: new Uint8Array(MAX + 1), // how many rows it owns
    meta: new Array(MAX + 1).fill(null),
    count: 0, // live rows
    top: 1 // next never-used id
};
const freeIds = [];

const KIND_BY_META = {
    container: BK.CONTAINER,
    hospital: BK.HOSPITAL,
    precinct: BK.PRECINCT,
    firehouse: BK.FIREHOUSE,
    gun_shop: BK.GUN_SHOP,
    store: BK.STORE,
    mall: BK.MALL,
    bank: BK.BANK,
    safehouse: BK.SAFEHOUSE
};
const kindOf = (meta) => KIND_BY_META[meta.kind] ?? BK.GENERIC;

export function addBuilding(meta, tx, ty) {
    const id = freeIds.length ? freeIds.pop() : buildings.top++;
    if (id > MAX) throw new Error('BuildingRegistry full');
    buildings.kind[id] = kindOf(meta);
    buildings.tx[id] = tx;
    buildings.ty[id] = ty;
    buildings.heightPx[id] = meta.h;
    buildings.flags[id] = meta.flags ?? 0;
    buildings.anchorStart[id] = 0;
    buildings.anchorCount[id] = 0;
    buildings.meta[id] = meta;
    buildings.count++;
    return id;
}

export function removeBuilding(id) {
    if (!id || buildings.kind[id] === BK.NONE) return;
    buildings.kind[id] = BK.NONE;
    buildings.flags[id] = 0;
    buildings.anchorStart[id] = 0;
    buildings.anchorCount[id] = 0;
    buildings.meta[id] = null;
    buildings.count--;
    freeIds.push(id);
}

export function resetBuildings() {
    buildings.kind.fill(0);
    buildings.flags.fill(0);
    buildings.anchorStart.fill(0);
    buildings.anchorCount.fill(0);
    buildings.meta.fill(null);
    buildings.count = 0;
    buildings.top = 1;
    freeIds.length = 0;
}
