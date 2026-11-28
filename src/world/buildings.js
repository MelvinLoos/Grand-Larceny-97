// BuildingRegistry: one row per generic building / container tile (id 0 = none). Typed columns hold the hot,
// numeric facts; `meta` keeps the legacy look object (roof / wall / window colours, footprint) that render and
// collision still read. Compound kinds (hospital, precinct, ...) get their own BK values in later PRs.
export const BK = { NONE: 0, GENERIC: 1, CONTAINER: 2 };
const MAX = 65535;

export const buildings = {
    kind: new Uint8Array(MAX + 1),
    tx: new Uint16Array(MAX + 1),
    ty: new Uint16Array(MAX + 1),
    heightPx: new Float32Array(MAX + 1), // meta.h: extrusion height
    meta: new Array(MAX + 1).fill(null),
    count: 0, // live rows
    top: 1 // next never-used id
};
const freeIds = [];

const kindOf = (meta) => (meta.kind === 'container' ? BK.CONTAINER : BK.GENERIC);

export function addBuilding(meta, tx, ty) {
    const id = freeIds.length ? freeIds.pop() : buildings.top++;
    if (id > MAX) throw new Error('BuildingRegistry full');
    buildings.kind[id] = kindOf(meta);
    buildings.tx[id] = tx;
    buildings.ty[id] = ty;
    buildings.heightPx[id] = meta.h;
    buildings.meta[id] = meta;
    buildings.count++;
    return id;
}

export function removeBuilding(id) {
    if (!id || buildings.kind[id] === BK.NONE) return;
    buildings.kind[id] = BK.NONE;
    buildings.meta[id] = null;
    buildings.count--;
    freeIds.push(id);
}

export function resetBuildings() {
    buildings.kind.fill(0);
    buildings.meta.fill(null);
    buildings.count = 0;
    buildings.top = 1;
    freeIds.length = 0;
}
