import { CAR_TYPES } from '../config.js';
import { addScore, showBigBanner, updateHUD } from '../feedback.js';
import { cars, game, player } from '../state.js';
import { audio } from './audio.js';
import { records } from './tiers.js';

// --- TROPHY RIDE ---
// Exactly one `trophy` archetype (the Unicorn) exists per run: the Financial Garage roof's car (world/garages.js).
// Getting behind its wheel for the first time is the FIND (banner + a minimap pip that tracks it from then on);
// stashing it in a safehouse garage pays the one-time bonus. Deterministic: no simRand draws.
export const TROPHY_BONUS = 10000;
const UNICORN = Object.keys(CAR_TYPES).indexOf('unicorn');

export function resetTrophy() {
    game.trophy.found = false;
    game.trophy.stashed = false;
}

// Called from boardCar: the first time anyone sits in the trophy car
export function noteTrophyBoarded(car) {
    if (!car.spec.trophy || game.trophy.found) return;
    game.trophy.found = true;
    audio.chime();
    showBigBanner('TROPHY RIDE', `THE ${car.spec.name}: STASH IT IN A SAFEHOUSE GARAGE`, '#ffd400');
}

// Called from the garage stash with the stored record's typeKey (the car object is already freed by then)
export function noteTrophyStashed(typeKey) {
    if (!CAR_TYPES[typeKey]?.trophy || game.trophy.stashed) return;
    game.trophy.stashed = true;
    player.cash += TROPHY_BONUS; // flat spendable cash
    addScore(TROPHY_BONUS); // AND arcade PTS
    audio.cash();
    showBigBanner('TROPHY STASHED', `+$${TROPHY_BONUS.toLocaleString('en-US')} CASH`, '#ffd400');
    updateHUD();
}

// Where the trophy car is right now (live, or shelved as a tier record), or null: stored in a garage, or wrecked away
export function trophyPos() {
    for (const c of cars) if (c.spec.trophy && c.hp > 0) return { x: c.x, y: c.y };
    for (let r = 0; r < records.used.length; r++)
        if (records.used[r] && records.archetype[r] === UNICORN) return { x: records.x[r], y: records.y[r] };
    return null;
}
