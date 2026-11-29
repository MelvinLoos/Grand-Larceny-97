import { TILE } from '../config.js';
import { isBridgeTile } from '../river.js';
import { tileAtWorld } from '../city.js';
import { isRoadTileType } from '../world/lanes.js';
import { weather } from './weather.js';

// Wet roads (PR 13/14): at full wet asphalt gives 45% less grip, so braking takes about 1.8x as far and cars slide
// more. Steel bridge decks are slicker still: 58% less grip, which makes a stormy river crossing properly tail-happy.
// Pavement, grass and ramps are unaffected. 1 = dry.
export const WET_GRIP_LOSS = 0.45;
export const WET_BRIDGE_GRIP_LOSS = 0.58;

export function tractionAt(x, y) {
    const wet = weather.wet01;
    if (!(wet > 0)) return 1;
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    if (isBridgeTile(tx, ty)) return 1 - WET_BRIDGE_GRIP_LOSS * wet; // 1 -> 0.42 on a soaked deck
    return isRoadTileType(tileAtWorld(x, y)) ? 1 - WET_GRIP_LOSS * wet : 1; // 1 -> 0.55 on soaked asphalt
}

// Sideways grip factor per tick for a base value (0.91 dry -> about 0.84 fully wet). Dry returns `grip` untouched.
export const slideGrip = (grip, traction) => (traction === 1 ? grip : Math.max(0.5, 1 - (1 - grip) / traction));
