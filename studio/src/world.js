export * from '../shared/world-refs.js';

// --- THE GAME WORLD, BUILT IN THE BROWSER ---
// Same seed and builder as the game, so the Studio paints the very map the player sees and resolves landmarks to the
// very tiles the runtime does. Loaded lazily (dynamic imports): the graph views never pay for it.
let pending = null;

export function loadWorld() {
    pending ||= (async () => {
        const { seed } = await import('@game/sim/rng.js');
        const { buildCity } = await import('@game/city.js');
        const { TILE, MAP_SIZE } = await import('@game/config.js');
        const { PX, bakeCityCanvas } = await import('@game/citybake.js');
        const { SPOT_IDS, resolveSpot, spotLabel } = await import('@game/sim/missions/spots.js');
        const { tileFacts, setBaselineReader, consequenceWorld } = await import('@game/world/services.js');
        const { baselineOf, syncPatches } = await import('@game/sim/consequences/patches.js');
        const { evaluateWorld } = await import('@game/sim/consequences/evaluate.js');
        seed(1997);
        buildCity();
        // Simulate Flags patches the very grid this map is baked from. Every legality check must keep judging the CITY, so the
        // facts read each tile's saved baseline (patches.js) while a patch is applied.
        setBaselineReader(baselineOf);
        const base = bakeCityCanvas(document.createElement('canvas'));
        const spots = {};
        for (const id of SPOT_IDS) {
            const p = resolveSpot(id);
            if (p) spots[id] = { id, label: spotLabel(id), tx: p.x / TILE, ty: p.y / TILE };
        }
        return {
            base,
            spots,
            PX,
            TILE,
            MAP_SIZE,
            facts: tileFacts,
            catalogue: consequenceWorld(),
            syncPatches,
            evaluateWorld,
            rebake: () => bakeCityCanvas(base)
        };
    })();
    return pending;
}

// ---- SIMULATE FLAGS ------------------------------------------------------------------------------------------------
/** The condition context a simulated story state stands for. */
export const simCtx = (sim, hour) => ({
    done: (id) => sim.completed.includes(id),
    flags: sim.flags,
    rep: {},
    cash: 0,
    hour
});

/** What the world rules say for the simulated state (the same evaluator the game and the MCP server run). */
export const simulateWorld = (world, draft, sim, hour) =>
    world.evaluateWorld({ world: draft.world, favors: draft.favors }, simCtx(sim, hour), world.catalogue.services);

/**
 * Make the Studio's grid show the active patches and gates of `ev`, and re-bake the map once if tiles changed. `ev = null`
 * (Simulate Flags off) syncs with no patches: every tile goes back to the baseline and the map is re-baked clean.
 * Returns true when the picture changed.
 */
export function applySimulation(world, draft, ev) {
    const gates = ev
        ? Object.entries(ev.gates)
              .filter(([id, g]) => g.open && draft.world.gates?.[id])
              .map(([id]) => ({ id: `gate:${id}`, mode: 'gate_open', rect: draft.world.gates[id].at }))
        : [];
    const active = ev ? [...ev.patches, ...gates] : [];
    const sig = active.map((p) => `${p.id}:${p.mode}:${JSON.stringify(p.rect)}`).join('|');
    const changed = world.syncPatches(active, sig);
    if (changed) world.rebake();
    return changed;
}
export * from '../shared/cutscene-preview.js';
