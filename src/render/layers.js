// Layer hierarchy of the Pixi renderer, bottom to top (docs/ENGINE-SPEC.md §6.2). Order here IS the draw order.
export const LAYERS = [
    'water',
    'ground',
    'decals',
    'wet', // light reflections on wet asphalt and rain splashes
    'groundProps',
    'street', // peds, player, ground vehicles
    'deck',
    'upper', // cars and walkers on a stacked floor (level 1+, world/levels.js), drawn over the ground plane
    'projectiles',
    'particles',
    'air', // airborne vehicles
    'screen', // building shadows, extrusions, canopies (screen space)
    'light',
    'weather', // rain streaks (screen space)
    'paper',
    'uiWorld'
];

// Layers whose children are shown/hidden or re-sorted every frame. Pixi rebuilds a render group's instruction list
// when a child's visibility or order changes, so each gets its own group and the static layers stay cached.
export const VOLATILE = new Set(['street', 'deck', 'upper', 'projectiles', 'particles', 'air', 'screen', 'uiWorld']);

// Builds one container per layer on `parent` (a Pixi Container class is injected so this stays testable headless)
export function createLayers(Container, parent) {
    const out = {};
    for (const name of LAYERS) {
        const c = new Container(VOLATILE.has(name) ? { isRenderGroup: true } : undefined);
        c.label = name;
        parent.addChild(c);
        out[name] = c;
    }
    return out;
}
