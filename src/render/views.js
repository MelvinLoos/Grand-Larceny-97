import { isOnScreen } from '../city.js';

// Everything the renderer builds each frame (ground pages, decals, cars, peds, particles) is culled to what a camera
// can see. With the CCTV picture-in-picture there are two cameras, so a thing is built when either can see it.
export const cctvView = { on: false, x: 0, y: 0, zoom: 0.8, w: 192, h: 144 };

// Is world point (x, y) inside the CCTV camera's view, with `margin` world px of slack?
export function inCctv(x, y, margin = 0) {
    if (!cctvView.on) return false;
    const hw = cctvView.w / 2 / cctvView.zoom + margin;
    const hh = cctvView.h / 2 / cctvView.zoom + margin;
    return Math.abs(x - cctvView.x) < hw && Math.abs(y - cctvView.y) < hh;
}

// Visible to the main camera or the CCTV camera
export const seen = (x, y, margin = 120) => isOnScreen(x, y, margin) || inCctv(x, y, margin);
