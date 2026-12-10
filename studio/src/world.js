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
        seed(1997);
        buildCity();
        const base = bakeCityCanvas(document.createElement('canvas'));
        const spots = {};
        for (const id of SPOT_IDS) {
            const p = resolveSpot(id);
            if (p) spots[id] = { id, label: spotLabel(id), tx: p.x / TILE, ty: p.y / TILE };
        }
        return { base, spots, PX, TILE, MAP_SIZE };
    })();
    return pending;
}
