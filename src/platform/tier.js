// --- LAYOUT TIER ---
// The one place the shell's breakpoints live. CSS reads <html data-tier>: phone-p (portrait phones), phone-l (short
// landscape), desk, tv (a TV browser at 10-foot). Cast keeps the tier of the phone's own viewport and zooms the HUD.

/** @returns {'phone-p' | 'phone-l' | 'desk' | 'tv'} */
export function tierFor(w, h, tv = false) {
    if (tv) return 'tv';
    if (h <= 500 && w > h) return 'phone-l';
    if (w <= 520) return 'phone-p';
    return 'desk';
}

export function applyTier() {
    const root = document.documentElement;
    const tier = tierFor(window.innerWidth, window.innerHeight, document.body?.classList.contains('tv10ft') ?? false);
    if (root.dataset.tier !== tier) root.dataset.tier = tier;
    return tier;
}

/** Sets the tier now and keeps it current; safe to call more than once. */
export function watchTier() {
    applyTier();
    if (watching) return;
    watching = true;
    window.addEventListener('resize', applyTier);
}
let watching = false;
