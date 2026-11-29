import { tileAtWorld } from '../city.js';
import { isRoadTileType } from '../world/lanes.js';
import { weather } from './weather.js';

// Wet asphalt (PR 13): at full wet a road gives 45% less grip, so braking takes about 1.8x as far and cars slide
// more. Only road tiles count; pavement, grass and bridges are unaffected. 1 = dry.
export const WET_GRIP_LOSS = 0.45;

export function tractionAt(x, y) {
    const wet = weather.wet01;
    return wet > 0 && isRoadTileType(tileAtWorld(x, y)) ? 1 - WET_GRIP_LOSS * wet : 1;
}

// Sideways grip factor per tick for a base value (0.91 dry -> about 0.84 fully wet). Dry returns `grip` untouched.
export const slideGrip = (grip, traction) => (traction === 1 ? grip : Math.max(0.5, 1 - (1 - grip) / traction));
