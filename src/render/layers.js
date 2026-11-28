// Layer hierarchy of the Pixi renderer, bottom to top (docs/ENGINE-SPEC.md §6.2). Order here IS the draw order.
export const LAYERS = [
    'water',
    'ground',
    'decals',
    'groundProps',
    'street', // peds, player, ground vehicles
    'deck',
    'projectiles',
    'particles',
    'air', // airborne vehicles
    'screen', // building shadows, extrusions, canopies (screen space)
    'light',
    'paper',
    'uiWorld'
];

// Builds one container per layer on `parent` (a Pixi Container class is injected so this stays testable headless)
export function createLayers(Container, parent) {
    const out = {};
    for (const name of LAYERS) {
        const c = new Container();
        c.label = name;
        parent.addChild(c);
        out[name] = c;
    }
    return out;
}
