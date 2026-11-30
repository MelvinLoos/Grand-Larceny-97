import { player } from './state.js';

// --- PERSISTED RECORDS (HIGH SCORE / BEST WALLET) — shell-only, PR 20A ---
// Wrapped in try/catch so headless / private-browsing / storage-blocked contexts never throw. Peaks are tracked LIVE:
// observing a score or cash value above the stored peak persists it immediately (a bank heist you paused right after,
// or a big Ammo-Rama splurge before dying, is still recorded even if the tab is closed).
export const RECORDS_KEY = 'gl97_records_v1';
export const records = { highScore: 0, bestCash: 0 };
let baselineScore = 0; // the high score when this run began: beating it is what earns the NEW HIGH SCORE! stamp
records.newHighScore = false; // session flag, reset by beginRun()

const fmt = (n) => Math.max(0, Math.round(n)).toLocaleString('en-US');

export function loadRecords() {
    try {
        const v = JSON.parse(localStorage.getItem(RECORDS_KEY) || 'null');
        if (v) {
            records.highScore = Math.max(0, v.highScore | 0);
            records.bestCash = Math.max(0, v.bestCash | 0);
        }
    } catch {
        // storage blocked: keep zeros for this session
    }
    baselineScore = records.highScore;
    records.newHighScore = false;
}

export function persist() {
    try {
        localStorage.setItem(
            RECORDS_KEY,
            JSON.stringify({ highScore: Math.round(records.highScore), bestCash: Math.round(records.bestCash) })
        );
    } catch {
        // ignore quota / blocked storage
    }
}

// Called every time the HUD refreshes: records a peak the instant it is beaten and persists it (a milestone).
export function observe(score, cash) {
    let changed = false;
    if (score > records.highScore) {
        records.highScore = score;
        if (score > baselineScore) records.newHighScore = true; // beat the pre-run record
        changed = true;
    }
    if (cash > records.bestCash) {
        records.bestCash = cash;
        changed = true;
    }
    if (changed) persist();
}

// Called on WASTED!/BUSTED!: folds the final numbers in and reports whether this run beat the pre-run high score.
export function recordRun(score, cash) {
    observe(score, cash);
    return { beatScore: records.newHighScore, beatCash: cash >= records.bestCash && cash > 0 };
}

// A fresh run measures against whatever the stored high score was at start.
export function beginRun() {
    baselineScore = records.highScore;
    records.newHighScore = false;
}

// Writes the current records into the (optional) title / manual / map headers.
export function refreshSurfaces() {
    const score = fmt(records.highScore);
    const cash = '$' + fmt(records.bestCash);
    const title = document.getElementById('records-title');
    if (title) title.innerHTML = `HIGH SCORE <b>${score}</b> · BEST WALLET <b>${cash}</b>`;
    const manual = document.getElementById('records-manual');
    if (manual)
        manual.innerHTML =
            `SCORE <b>${fmt(player.score)}</b> · CASH <b>$${fmt(player.cash)}</b>` +
            ` · HIGH SCORE <b>${score}</b> · BEST WALLET <b>${cash}</b>`;
    const map = document.getElementById('records-map');
    if (map) map.innerHTML = `NEON BAY · HIGH SCORE <b>${score}</b> · BEST WALLET <b>${cash}</b>`;
    const setText = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.textContent = v;
    };
    setText('manual-score', fmt(player.score));
    setText('manual-cash', '$' + fmt(player.cash));
    setText('manual-high', score);
    setText('manual-best', cash);
}
