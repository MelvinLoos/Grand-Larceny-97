import { getDistrictAt } from './districts.js';
import { HAZARD } from './palette.js';
import { OP, emit } from './sim/events.js';
import { floatingTexts, game, player } from './state.js';

// Sim-side counterpart of hud.js: updates game state and queues DOM work on the event bus (drained by shell.js).

export function spawnFloatingText(text, x, y, color = '#ffd400', scale = 1) {
    floatingTexts.spawn(text, x, y, -42, 1.35, 1.35, color, scale);
}

export const updateHUD = () => emit(OP.hudDirty);
export const showPager = (msg) => emit(OP.pager, msg);
export const showBigBanner = (title, sub = '', color = '#ffd400', variant = '') =>
    emit(OP.banner, title, sub, color, variant);
export const showRadio = (stationId) => emit(OP.radioShow, stationId);
export const hideRadio = () => emit(OP.radioHide);
export const buzz = (pattern) => emit(OP.buzz, pattern);
// frac 0..1 fills the breath bar; null hides it
export const showBreath = (frac) => emit(OP.breath, frac === null ? -1 : frac);
export const setWantedCooling = (on) => emit(OP.wantedCooling, on);

export function addScore(pts, x, y, customLabel = null) {
    // Arcade Mayhem SCORE (PTS): never decreases. Cash is awarded separately, flat, by physical pickups & payouts.
    const total = Math.round(pts * player.multiplier);
    player.score += total;
    player.comboTimer = 3.5; // arm the contextual pop-under PTS drawer (tucks after 3.5 s of calm)
    if (x !== undefined && y !== undefined) {
        spawnFloatingText(
            customLabel
                ? `${customLabel} +${total.toLocaleString('en-US')} PTS`
                : `+${total.toLocaleString('en-US')} PTS`,
            x,
            y,
            HAZARD
        );
    }
    updateHUD();
}

// Single detector for every HP source: the DOM flash / meter bump / hurt sound happen in the shell (hud.onHpLoss)
export function trackHpLoss() {
    const lost = player.hpSeen - player.hp;
    if (lost < 0) player.hpSeen = player.hp; // healed or respawned
    if (lost < 2) return;
    player.hpSeen = player.hp;
    spawnFloatingText('-' + Math.round(lost), player.x, player.y - 34, '#ff3b30', 0.9);
    emit(OP.hpLoss, lost);
}

// 1997-style "you are now in" banner: at most one per 3s
export function updateDistrictName(dt) {
    game.districtCooldown = Math.max(0, game.districtCooldown - dt);
    const idx = getDistrictAt(player.x, player.y);
    if (idx === player.currentDistrict || game.districtCooldown > 0) return;
    player.currentDistrict = idx;
    game.districtCooldown = 3;
    emit(OP.district, idx);
}
