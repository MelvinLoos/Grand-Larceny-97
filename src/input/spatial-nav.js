// D-pad focus navigation for menus (title, pause manual, later the TV pairing dialog). One implementation serves the TV
// remote, the keyboard, a gamepad D-pad and the phone pad: they all arrive as ArrowKey keydowns.

const DIRS = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0]
};

/**
 * Picks the next focus target. `rects`: [{ id, x, y, w, h }] (viewport px); `from`: the id focused now or null.
 * A candidate must lie in the pressed direction; the score is distance along the axis plus a double-weighted
 * sideways offset, so a button straight ahead beats a nearer one far off to the side.
 * Returns the chosen id, or `from` when nothing lies that way. With no `from` it picks the first rect.
 */
export function pickNext(rects, from, dir) {
    if (!rects.length) return null;
    const cur = rects.find((r) => r.id === from);
    if (!cur) return rects[0].id;
    const [dx, dy] = DIRS[dir] ?? [0, 0];
    const cx = cur.x + cur.w / 2;
    const cy = cur.y + cur.h / 2;
    let best = null;
    let bestScore = Infinity;
    for (const r of rects) {
        if (r.id === from) continue;
        const ox = r.x + r.w / 2 - cx;
        const oy = r.y + r.h / 2 - cy;
        const along = ox * dx + oy * dy;
        if (along <= 1) continue;
        const across = Math.abs(dx ? oy : ox);
        const score = along + across * 2;
        if (score < bestScore) {
            bestScore = score;
            best = r.id;
        }
    }
    return best ?? from;
}

/**
 * Grid navigation: the controls are grouped into visual rows (same vertical band), each row ordered left to right.
 * Left / Right step along the row and stop at its ends; Up / Down jump to the adjacent row and land on the control
 * whose centre is nearest horizontally. Predictable on any button grid, unlike the free geometric pickNext.
 * Same input / output shape as pickNext.
 */
export function pickGrid(rects, from, dir) {
    if (!rects.length) return null;
    const cur = rects.find((r) => r.id === from);
    if (!cur) return rects[0].id;
    const cx = (r) => r.x + r.w / 2;
    const cy = (r) => r.y + r.h / 2;
    const rows = [];
    for (const r of [...rects].sort((a, b) => cy(a) - cy(b))) {
        const row = rows.find((g) => Math.abs(cy(r) - g.cy) <= Math.min(r.h, g.h) / 2);
        if (row) {
            row.items.push(r);
            row.cy = row.items.reduce((s, i) => s + cy(i), 0) / row.items.length;
            row.h = Math.min(row.h, r.h);
        } else rows.push({ cy: cy(r), h: r.h, items: [r] });
    }
    for (const g of rows) g.items.sort((a, b) => cx(a) - cx(b));
    rows.sort((a, b) => a.cy - b.cy);
    const ri = rows.findIndex((g) => g.items.includes(cur));
    if (dir === 'ArrowLeft' || dir === 'ArrowRight') {
        const items = rows[ri].items;
        const next = items[items.indexOf(cur) + (dir === 'ArrowRight' ? 1 : -1)];
        return next ? next.id : from;
    }
    const target = rows[ri + (dir === 'ArrowDown' ? 1 : dir === 'ArrowUp' ? -1 : 0)];
    if (!target || target === rows[ri]) return from;
    return target.items.reduce((best, r) => (Math.abs(cx(r) - cx(cur)) < Math.abs(cx(best) - cx(cur)) ? r : best)).id;
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

// The container menu navigation applies to right now, or null (live game, map and briefings handle their own keys)
function activeRoot(getGame, isDialogueOpen) {
    if (isDialogueOpen()) return null;
    const manual = document.getElementById('manual');
    if (manual && !manual.hidden) return manual;
    const tv = document.getElementById('tv-menu');
    if (tv && !tv.hidden) return tv;
    return getGame().state === 'title' ? document.getElementById('box') : null;
}

function candidates(root) {
    return [...root.querySelectorAll(FOCUSABLE)].filter(
        (el) =>
            el instanceof HTMLElement && // the inline SVG icons inside buttons also carry a tabindex: not targets
            !el.disabled &&
            !el.closest('[hidden]') &&
            el.getClientRects().length > 0
    );
}

/** Scrolls the first visible scrollable pane inside `root` (the GUIDE text) by ~60% of its height. */
export function scrollPane(root, sign) {
    for (const el of root.querySelectorAll('*')) {
        if (el.scrollHeight <= el.clientHeight + 1 || !el.getClientRects().length || el.closest('[hidden]')) continue;
        if (!/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) continue;
        el.scrollBy({ top: sign * el.clientHeight * 0.6, behavior: 'smooth' });
        return true;
    }
    return false;
}

/** Moves focus one step. Returns true when a menu consumed the key. */
export function moveFocus(root, dir) {
    const els = candidates(root);
    const rects = els.map((el, i) => {
        const r = el.getBoundingClientRect();
        return { id: i, x: r.left, y: r.top, w: r.width, h: r.height };
    });
    const from = els.indexOf(document.activeElement);
    const id = pickGrid(rects, from < 0 ? null : from, dir);
    if (id !== null && els[id] && id !== from) els[id].focus({ preventScroll: false });
    else if (dir === 'ArrowUp' || dir === 'ArrowDown') scrollPane(root, dir === 'ArrowDown' ? 1 : -1); // nothing further: read on
    return true;
}

/** Clicks the focused control when it lives in the active menu. Used for the gamepad A button and the phone pad. */
export function activateFocused(getGame, isDialogueOpen) {
    const root = activeRoot(getGame, isDialogueOpen);
    const el = document.activeElement;
    if (!root || !el || el === document.body || !root.contains(el)) return false;
    el.click();
    return true;
}

export function installSpatialNav(getGame, isDialogueOpen) {
    window.addEventListener(
        'keydown',
        (e) => {
            if (!(e.code in DIRS)) return;
            const root = activeRoot(getGame, isDialogueOpen);
            if (!root) return;
            // Text fields keep their cursor keys
            const t = e.target;
            if (t instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(t.tagName)) {
                if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') return;
            }
            document.documentElement.dataset.nav = 'keys';
            e.preventDefault();
            e.stopPropagation(); // the title / manual routers in ui.js must not also see the arrow
            moveFocus(root, e.code);
        },
        true
    );
}

// A pointer takes over again: back to the browser's own focus-ring rules
if (typeof window !== 'undefined')
    window.addEventListener('pointerdown', () => delete document.documentElement.dataset.nav, true);
