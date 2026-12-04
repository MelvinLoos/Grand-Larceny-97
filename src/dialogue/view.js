import { drawPortrait } from './portraits.js';

// --- DIALOGUE DOM ---
// All DOM writes for both presentation modes live here. `modal` is the bottom briefing frame (dimmed city, big bust,
// stacked choice bars); `comms` is a compact bark banner that never blocks the controls.
const cache = {};
const $ = (id) => (cache[id] ??= document.getElementById(id));

export function dialogueEls() {
    return {
        root: $('dialogue'),
        frame: $('dialogue')?.querySelector('.dlg-frame') ?? null,
        portrait: $('dlg-portrait'),
        name: $('dlg-name'),
        role: $('dlg-role'),
        text: $('dlg-text'),
        choices: $('dlg-choices'),
        hint: $('dlg-hint'),
        next: $('dlg-next'),
        barks: $('barks')
    };
}

export function setVisible(on, mode = 'modal') {
    const e = dialogueEls();
    if (!e.root) return;
    e.root.hidden = !on;
    if (on) e.root.dataset.mode = mode;
    document.body.classList.toggle('dialogue-modal', on && mode === 'modal');
    if (on && e.frame) e.frame.focus({ preventScroll: true });
}

export function drawSpeaker(contact, mood) {
    const e = dialogueEls();
    if (!e.root || !contact) return;
    if (e.name) e.name.textContent = contact.name;
    if (e.role) e.role.textContent = contact.role || 'CONTACT';
    e.root.style.setProperty('--dlg-accent', contact.color || '#ffd400');
    const card = e.portrait?.closest('.dlg-portrait');
    if (card) card.dataset.mood = mood || 'neutral';
    drawPortrait(e.portrait, contact, mood || 'neutral');
}

export function setLine(text, complete = false) {
    const e = dialogueEls();
    if (!e.text) return;
    e.text.textContent = text;
    if (e.next) e.next.hidden = !complete;
}

export function setChoices(choices, selected) {
    const box = dialogueEls().choices;
    if (!box) return;
    box.replaceChildren();
    choices.forEach((c, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'dlg-choice';
        b.dataset.index = String(i);
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', i === selected ? 'true' : 'false');
        b.classList.toggle('on', i === selected);
        b.innerHTML = `<span class="dlg-num">${i + 1}</span><span class="dlg-label"></span><span class="dlg-hint"></span>`;
        b.querySelector('.dlg-label').textContent = c.label || `REPLY ${i + 1}`;
        b.querySelector('.dlg-hint').textContent = c.hint || '';
        box.appendChild(b);
    });
    box.hidden = choices.length === 0;
}

export function setHint(text) {
    const e = dialogueEls();
    if (e.hint) e.hint.textContent = text;
}

export function hideChoices() {
    const e = dialogueEls();
    if (e.choices) {
        e.choices.replaceChildren();
        e.choices.hidden = true;
    }
}

// --- COMMS BARKS -------------------------------------------------------------------------
// Short radio/pager lines that ride on top of the HUD without stealing a key or pausing anything.
export function pushBark(contact, mood, text) {
    const box = dialogueEls().barks;
    if (!box) return;
    while (box.children.length >= 2) box.firstElementChild.remove();
    const row = document.createElement('div');
    row.className = 'bark';
    row.dataset.mood = mood || 'neutral';
    row.style.setProperty('--bark-accent', (contact && contact.color) || '#35c8e0');
    const who = document.createElement('span');
    who.className = 'bark-who';
    who.textContent = (contact && contact.name) || 'RADIO';
    const msg = document.createElement('span');
    msg.className = 'bark-text';
    msg.textContent = text;
    row.append(who, msg);
    box.appendChild(row);
    setTimeout(() => row.remove(), 5200);
}
