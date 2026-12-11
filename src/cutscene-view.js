import { drawPortrait } from './dialogue/portraits.js';
import { contactById } from './sim/missions/registry.js';
import { cutscene } from './state.js';
import { cutsceneKey, skip, skipArmed } from './cutscene-skip.js';

// --- CUTSCENE VIEW (shell, DOM only) ---
// The letterbox bars, the caption panel inside the bottom bar, the skip prompt and the black card that hides a fast-forward.
// The sim owns all timing (OP.caption / OP.captionHide); this module only mirrors `state.cutscene` into the DOM once per frame.
let els = null;

function build() {
    const host = document.getElementById('canvas-wrapper') ?? document.body;
    const root = document.createElement('div');
    root.id = 'letterbox';
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML =
        '<div class="lb-bar lb-top"></div>' +
        '<div class="lb-bar lb-bottom"><div id="cut-caption"><canvas width="96" height="96"></canvas><span><b></b><i></i></span></div></div>' +
        '<div id="cut-skip"></div>';
    const fade = document.createElement('div');
    fade.id = 'cut-fade';
    host.append(root, fade);
    els = {
        root,
        fade,
        cap: root.querySelector('#cut-caption'),
        face: root.querySelector('#cut-caption canvas'),
        who: root.querySelector('#cut-caption b'),
        text: root.querySelector('#cut-caption i'),
        skip: root.querySelector('#cut-skip')
    };
    root.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        cutsceneKey();
    });
}

export function initCutsceneView() {
    if (!els) build();
}

export function showCaption(speaker, mood, text) {
    if (!els) return;
    const contact = contactById(speaker);
    els.who.textContent = contact?.name ?? 'RADIO';
    els.text.textContent = text;
    els.cap.style.setProperty('--cap-accent', contact?.color ?? '#ff6b2c');
    if (contact) drawPortrait(els.face, contact, mood || 'neutral');
    els.face.hidden = !contact;
    els.cap.classList.add('on');
}

export function hideCaption() {
    els?.cap.classList.remove('on');
}

/** Once per frame, from the game loop. `nowMs`: wall clock for the skip prompt. */
export function syncCutsceneView(nowMs) {
    if (!els) return;
    const body = document.body.classList;
    const on = cutscene.active;
    if (body.contains('cutscene') !== on) {
        body.toggle('cutscene', on);
        if (!on) hideCaption();
    }
    body.toggle('cut-out', on && cutscene.barsOut);
    if (!on) return;
    els.skip.classList.toggle('on', cutscene.skippable && cutscene.t > 0.5 && !cutscene.barsOut);
    const armed = skipArmed(nowMs);
    els.skip.classList.toggle('armed', armed);
    els.skip.textContent = armed ? 'PRESS AGAIN TO SKIP' : 'SPACE / ESC · A · TAP  TO SKIP';
    els.fade.classList.toggle('on', !!skip.running);
}
