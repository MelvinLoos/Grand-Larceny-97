import { audio } from './audio.js';
import { STATIONS, WEAPONS, WIDX, flatCount } from './config.js';
import { DISTRICTS } from './districts.js';
import { weather } from './sim/weather.js';
import { worldClock } from './sim/worldclock.js';
import { game, mission, player } from './state.js';
import { observe, recordRun } from './records.js';

// Banner callers still pass the old yellow for good news; it prints in the laminate's hot ink instead.
const BANNER_INKS = { '#ffd400': '#ff6b2c' };
const PAGER_MS = 5200;
function hidePager() {
    const box = document.getElementById('pager-box');
    box.classList.remove('show', 'open');
    document.getElementById('hud').classList.remove('paging');
}

// Phones fold the pager to two lines and the job strip to one (layout.css); a tap opens either in full, and an opened
// page stays up for another full read.
let foldBound = false;
function bindFolds() {
    if (foldBound) return;
    foldBound = true;
    document.getElementById('pager-box').addEventListener('click', (e) => {
        const box = /** @type {HTMLElement} */ (e.currentTarget);
        if (!box.classList.contains('show')) return;
        box.classList.toggle('open');
        if (game.pagerTimeout) clearTimeout(game.pagerTimeout);
        game.pagerTimeout = setTimeout(hidePager, PAGER_MS);
    });
    document.getElementById('hud-mission-timer').addEventListener('click', (e) => {
        /** @type {HTMLElement} */ (e.currentTarget).classList.toggle('open');
    });
}

export function showPager(msg) {
    bindFolds();
    const box = document.getElementById('pager-box');
    document.getElementById('pager-message').textContent = msg;
    box.classList.remove('show', 'open');
    void box.offsetWidth;
    box.classList.add('show');
    document.getElementById('hud').classList.add('paging');
    audio.pager();
    if (game.pagerTimeout) clearTimeout(game.pagerTimeout);
    game.pagerTimeout = setTimeout(hidePager, PAGER_MS);
}

export function showBigBanner(title, sub = '', color = '#ffd400', variant = '') {
    const wrap = document.getElementById('big-banner');
    wrap.classList.toggle('job', variant === 'job');
    const titleEl = document.getElementById('big-banner-title');
    const subEl = document.getElementById('big-banner-sub');
    titleEl.textContent = title;
    titleEl.style.color = BANNER_INKS[color.toLowerCase()] ?? color;
    // WASTED! / BUSTED! fold the run into the persisted records and stamp a NEW HIGH SCORE! when beaten.
    let line = sub;
    let beat = false;
    if (title === 'WASTED!' || title === 'BUSTED!') {
        const res = recordRun(player.score, player.cash);
        beat = res.beatScore;
        const rec = `SCORE ${player.score.toLocaleString('en-US')} · CASH $${player.cash.toLocaleString('en-US')}${beat ? ' · NEW HIGH SCORE!' : ''}`;
        line = line ? `${line} — ${rec}` : rec;
    }
    subEl.textContent = line;
    subEl.hidden = !line;
    subEl.classList.toggle('newhigh', beat);
    wrap.classList.remove('show');
    void wrap.offsetWidth;
    wrap.classList.add('show');
}

export function showRadio(stationId) {
    const el = document.getElementById('radio');
    const r = STATIONS[stationId] || STATIONS.off;
    document.getElementById('radio-freq').innerHTML = r.band ? `${r.freq}<small>${r.band}</small>` : r.freq;
    document.getElementById('radio-name').textContent = r.name;
    document.getElementById('radio-tag').textContent = r.tag;
    el.classList.remove('mini');
    el.classList.add('show');
    document.getElementById('hud').classList.add('radio-on');
    if (game.radioTimer) clearTimeout(game.radioTimer);
    game.radioTimer = setTimeout(() => {
        el.classList.add('mini');
        document.getElementById('hud').classList.remove('radio-on');
    }, 2500);
}
export function hideRadio() {
    if (game.radioTimer) clearTimeout(game.radioTimer);
    document.getElementById('radio').classList.remove('show');
    document.getElementById('hud').classList.remove('radio-on');
}

// Shell side of feedback.updateDistrictName: slides the banner in bottom-right for 2.5s
export function onDistrict(idx) {
    const el = document.getElementById('district-label');
    el.textContent = DISTRICTS[idx].name;
    el.classList.add('show');
    document.getElementById('hud').classList.add('district-on');
    if (game.districtTimer) clearTimeout(game.districtTimer);
    game.districtTimer = setTimeout(() => {
        el.classList.remove('show');
        document.getElementById('hud').classList.remove('district-on');
    }, 2500);
}

// Restarts a one-shot CSS animation class
function retrigger(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
}

// --- CLOCK & WEATHER READOUT (PR 14) ---
// A tiny retro LCD in the status strip: 24h time, the incoming front, and a LIGHTS OFF badge while driving dark.
// Called once per frame from the shell; the DOM is only touched when the minute, the sky or the badge changes.
const WX_LABEL = ['CLEAR', 'OVERCAST', 'RAIN', 'STORM', 'CLEARING'];
const WX_GLYPH = ['*', '~', '/', '!', '~'];
let clockEls = null;
let lastClock = '';
let lastWx = '';
let lastLights = null;
export function updateClock() {
    clockEls ||= {
        root: document.getElementById('hud-clock'),
        time: document.getElementById('hud-clock-time'),
        wx: document.getElementById('hud-clock-wx'),
        glyph: document.getElementById('hud-clock-glyph'),
        lights: document.getElementById('hud-lights')
    };
    const { root, time, wx, glyph, lights } = clockEls;
    if (!root || !time) return;
    const h = worldClock.tod();
    const hh = Math.floor(h);
    const mm = Math.floor((h - hh) * 60);
    const label = `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`;
    const k = weather.kind >= 0 && weather.kind <= 4 ? weather.kind : 0;
    const dark = !!(player.inCar && player.inCar.headlightsOff && worldClock.glow01 > 0.1);
    if (label !== lastClock) {
        lastClock = label;
        time.textContent = label;
    }
    if (k !== lastWx) {
        lastWx = k;
        if (wx) wx.textContent = WX_LABEL[k];
        if (glyph) glyph.textContent = WX_GLYPH[k];
        root.title = `${label} - ${WX_LABEL[k]}`;
        root.dataset.wx = WX_LABEL[k].toLowerCase();
    }
    if (dark !== lastLights) {
        lastLights = dark;
        if (lights) lights.hidden = !dark;
        root.classList.toggle('lights-off', dark);
    }
}

// Shell side of feedback.trackHpLoss: flash the screen edge, bump the health meter and play the hurt sound
export function onHpLoss(lost) {
    const flash = document.getElementById('damage-flash');
    flash.style.setProperty('--a', Math.min(0.55, Math.max(0.18, lost / 40)).toFixed(2));
    retrigger(flash, 'hit');
    retrigger(document.getElementById('hud-health-bar').closest('.meter-row'), 'hit');
    if (player.hp > 0) audio.playerHurt(lost);
}

// frac 0..1 fills the swim / sinking breath bar; null hides it
let breathEl = null;
export function showBreath(frac) {
    breathEl ||= document.getElementById('hud-breath');
    if (!breathEl) return;
    const row = breathEl.closest('.breath-row');
    row.hidden = frac === null;
    if (frac !== null) breathEl.style.width = `${Math.max(0, frac) * 100}%`;
}

// Contextual indoor prompt ([F] UZI SMG $1,200 / [TAP] STICK UP ...) + a matching badge on the touch CAR button.
let shopPromptEl = null;
export function showShopPrompt(text) {
    shopPromptEl ||= document.getElementById('shop-prompt');
    if (shopPromptEl) {
        if (text) {
            shopPromptEl.textContent = text;
            shopPromptEl.hidden = false;
        } else shopPromptEl.hidden = true;
    }
    const lbl = document.getElementById('touch-car-lbl');
    if (lbl && document.body.classList.contains('touch-ui')) {
        if (text && text.startsWith('[TAP]')) {
            lbl.textContent = /STICK UP|REGISTER/.test(text) ? 'ROB' : /LOOT/.test(text) ? 'LOOT' : 'BUY';
        } else if (!text) lbl.textContent = player.inCar ? 'EXIT' : 'CAR';
    }
}

let lastCash = undefined;

// The contextual PTS drawer tucks itself once comboTimer hits 0 and the multiplier is back to 1 (called every frame
// from the shell, so the 3.5 s tuck needs no coalesced hudDirty event).
export function updatePtsDrawer() {
    const drawer = document.getElementById('pts-drawer');
    if (drawer) drawer.classList.toggle('open', player.comboTimer > 0 || player.multiplier > 1);
}

export function updateHUD() {
    const $ = (id) => document.getElementById(id);
    const cash = player.cash;
    const scoreEl = $('hud-score');
    if (scoreEl) scoreEl.textContent = '$' + cash.toLocaleString('en-US');
    // Green cash flash + a floating delta chip whenever the wallet grows (pickup / payout / heist).
    if (lastCash !== undefined && cash > lastCash) {
        const sticker = scoreEl?.closest('.st-score');
        if (sticker) {
            sticker.classList.remove('cash-pop');
            void sticker.offsetWidth;
            sticker.classList.add('cash-pop');
        }
        const delta = $('hud-cash-delta');
        if (delta) {
            delta.textContent = '+$' + (cash - lastCash).toLocaleString('en-US');
            delta.classList.remove('show');
            void delta.offsetWidth;
            delta.classList.add('show');
        }
    }
    lastCash = cash;
    observe(player.score, cash); // live HIGH SCORE / BEST WALLET peaks, persisted on milestones
    const multEl = $('hud-multiplier');
    if (multEl) multEl.textContent = '×' + player.multiplier;
    const ptsEl = $('hud-pts');
    if (ptsEl) ptsEl.textContent = player.score.toLocaleString('en-US') + ' PTS';
    updatePtsDrawer();
    const hp = Math.max(0, Math.round(player.hp));
    $('hud-health-bar').style.width = `${hp}%`;
    $('hud-health-bar').parentElement.setAttribute('aria-valuenow', hp);
    $('hud-armor-bar').style.width = `${Math.max(0, player.armor)}%`;

    const w = WEAPONS[player.weaponIdx];
    $('hud-weapon-icon').setAttribute('href', '#' + w.icon);
    $('hud-weapon-name').textContent = w.name;
    $('hud-weapon-ammo').textContent = player.ammo[player.weaponIdx] === Infinity ? '∞' : player.ammo[player.weaponIdx];

    const level = Math.floor(player.wanted);
    if (level !== game.lastWantedLevel) {
        game.lastWantedLevel = level;
        audio.dispatch();
        const el = $('hud-wanted');
        let html = '';
        for (let i = 0; i < 4; i++) {
            html += `<svg class="icon solid${i < level ? ' lit' : ''}" aria-hidden="true"><use href="#i-badge"/></svg>`;
        }
        el.innerHTML = html;
        el.classList.toggle('hot', level >= 3);
        el.setAttribute('aria-label', `Wanted level ${level} of 4`);
    }

    $('hud-wanted').classList.toggle('probation', player.probation > 0);
    const car = player.inCar;
    const flats = car ? flatCount(car) : 0;
    $('hud-tires').hidden = flats === 0;
    if (flats) $('hud-tires-lbl').textContent = flats > 1 ? `FLAT TIRES ×${flats}` : 'FLAT TIRE';
    $('hud-bomb').hidden = !(car && car.hasBomb);
    $('hud-bomb').classList.toggle('armed', !!(car && car.bombArmed));
    $('touch-bomb').hidden = !(car && car.hasBomb && !car.bombArmed);
    $('touch-hook').hidden = !car?.spec.towHook;
    bindFolds();
    $('hud-mission-timer').hidden = !mission.active;
    if (mission.active) $('mission-text').textContent = mission.objective || mission.title;
    $('hud-mission-timer').classList.toggle('kill', mission.kind === 'kill');
    updateMissionClock();

    updateTouchButtons(car, w);
}

// Per-frame countdown on the Job sticker. Kept out of updateHUD (which only runs on hudDirty) so a running timer ticks
// without repainting the whole HUD, and the DOM is only touched when the whole second changes.
let lastMissionClock = '';
export function updateMissionClock() {
    const el = document.getElementById('mission-time');
    if (!el) return;
    const show = mission.active && mission.timer > 0;
    if (!show) {
        if (lastMissionClock !== '') {
            lastMissionClock = '';
            el.hidden = true;
            el.textContent = '';
        }
        return;
    }
    const total = Math.ceil(mission.timer);
    const label = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    if (label !== lastMissionClock) {
        lastMissionClock = label;
        el.hidden = false;
        el.textContent = label;
        el.classList.toggle('low', total <= 15);
    }
}

// Touch buttons that do something right now: nothing else is drawn
//   on foot:     CAR · WEAPON (only with something besides fists) · FIRE
//   any car:     EXIT · HORN (hold = siren in cop / emergency cars) · BRAKE · RADIO · [BOMB]
//   tank / fire engine / armed drive-by (pistol or uzi loaded): + FIRE
function updateTouchButtons(car, w) {
    const $ = (id) => document.getElementById(id);
    const armed = WEAPONS.filter((_, i) => player.ammo[i] > 0).length > 1;
    const turret = !!(car && (car.spec.isTank || car.spec.turret));
    const driveBy = !!(
        car &&
        !car.spec.isTank &&
        !car.spec.turret &&
        (player.ammo[WIDX.pistol] > 0 || player.ammo[WIDX.uzi] > 0)
    );
    $('touch-controls').classList.toggle('on-foot', !car);
    $('touch-car-lbl').textContent = car ? 'EXIT' : 'CAR';
    $('touch-horn-lbl').textContent = car ? 'HORN' : 'WEAPON';
    $('touch-horn-icon').setAttribute('href', car ? '#i-horn' : '#' + w.icon);
    $('touch-horn').hidden = !car && !armed;
    $('touch-horn').classList.toggle('siren-on', !!(car && car.sirenOn && (car.spec.isPolice || car.spec.isEmergency)));
    $('touch-brake').hidden = !car;
    $('touch-radio').hidden = !car;
    $('touch-fire').hidden = !!car && !turret && !driveBy;
}
