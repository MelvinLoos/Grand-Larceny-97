import { audio } from '../audio.js';
import {
    CONTACTS,
    dialogueAdvance,
    dialogueById,
    dialogueChoose,
    dialogueClose,
    dialogueNode,
    dlg
} from '../sim/missions/index.js';
import { persistIfDirty } from './persist.js';
import { completeLine, createLine, tickLine, visibleText } from './typewriter.js';
import { drawSpeaker, hideChoices, pushBark, setChoices, setHint, setLine, setVisible } from './view.js';

// --- DIALOGUE CONTROLLER ---
// One live session at a time. The sim owns the graph position (`dlg`), this file owns the line index and the
// typewriter, so a choice is applied exactly once and the "press completes, press advances" rule is testable.
let session = null;
let playedChars = 0;
let choicesShown = false;
let raf = 0;
let lastT = 0;
let padPrev = false;

const isLastLine = () => session && session.lineIndex >= (session.node.lines.length || 1) - 1;

export function isDialogueOpen() {
    return !!session && session.mode === 'modal';
}

export function currentGraph() {
    return session ? session.graphId : null;
}

function startLine() {
    const text = session.node.lines[session.lineIndex] || '';
    session.tw = createLine(text);
    playedChars = 0;
    choicesShown = false;
    hideChoices();
    setLine('', false);
}

function renderChoices() {
    if (!session || !session.node.choices.length || choicesShown) return;
    choicesShown = true;
    session.sel = Math.min(session.sel, session.node.choices.length - 1);
    setChoices(session.node.choices, session.sel);
    setHint('1–4 · W/S · ENTER');
}

function renderNode() {
    const node = dialogueNode();
    if (!node) return finish();
    session.node = node;
    session.lineIndex = 0;
    session.sel = 0;
    const contact = CONTACTS[node.speaker] || null;
    drawSpeaker(contact, node.mood || 'neutral');
    setHint(node.choices.length ? 'ENTER TO TALK' : 'ENTER');
    startLine();
    return undefined;
}

function finish() {
    session = null;
    choicesShown = false;
    setVisible(false);
    hideChoices();
    audio.duck(false);
    persistIfDirty();
}

export function openGraph(graphId) {
    const graph = dialogueById(graphId);
    if (!graph || !dialogueNode()) return false;
    session = { graphId, mode: graph.mode, node: dialogueNode(), lineIndex: 0, sel: 0, tw: createLine('') };
    if (session.mode !== 'modal') {
        // A comms graph is a bark: render, then let it fade. No pause, no input capture.
        const node = session.node;
        const contact = CONTACTS[node.speaker] || null;
        pushBark(contact, node.mood, (node.lines || []).join(' '));
        audio.voiceBlip(contact, 1, node.mood);
        const id = session.graphId;
        session = null;
        setTimeout(() => {
            dialogueClose();
            void id;
        }, 4200);
        return true;
    }
    setVisible(true, 'modal');
    audio.duck(true);
    setHint('ENTER');
    renderNode();
    lastT = performance.now();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(frame);
    return true;
}

// A new node starts with a fresh typewriter and a fresh line index.
function advance() {
    const node = dialogueNode();
    if (!node || !session) return;
    if (!session.tw.done) {
        completeLine(session.tw);
        setLine(session.tw.text, true);
        playedChars = session.tw.text.length;
        return;
    }
    if (session.lineIndex < node.lines.length - 1) {
        session.lineIndex++;
        startLine();
        return;
    }
    if (node.choices.length) {
        renderChoices();
        audio.choiceTick();
        return;
    }
    dialogueAdvance();
    if (!dlg.active) finish();
    else renderNode();
}

function choose(index) {
    const node = dialogueNode();
    if (!node || !session || !node.choices.length) return false;
    if (!node.choices[index]) return false;
    dialogueChoose(index);
    if (!dlg.active) finish();
    else renderNode();
    return true;
}

function move(delta) {
    const node = dialogueNode();
    if (!node || !node.choices.length) return;
    const n = node.choices.length;
    session.sel = (session.sel + delta + n) % n;
    setChoices(node.choices, session.sel);
    audio.choiceTick();
}

function frame(now) {
    if (!session) return;
    const dt = Math.min(0.1, Math.max(0, (now - lastT) / 1000));
    lastT = now;
    tickLine(session.tw, dt);
    const upto = Math.floor(session.tw.shown);
    const contact = CONTACTS[session.node.speaker] || null;
    const every = Math.max(1, contact?.voice?.every ?? 2);
    for (let i = playedChars; i < upto; i++) {
        const ch = session.tw.text[i];
        if (!ch || ch === ' ' || ch === '.' || ch === ',' || i % every) continue;
        audio.voiceBlip(contact, i, session.node.mood);
    }
    playedChars = upto;
    setLine(visibleText(session.tw), session.tw.done && isLastLine() && !session.node.choices.length);
    if (session.tw.done && isLastLine() && session.node.choices.length) renderChoices();
    pollGamepad();
    raf = requestAnimationFrame(frame);
}

function pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && pads[0];
    if (!pad) return;
    const pressed = !!(pad.buttons[0] && pad.buttons[0].pressed);
    if (pressed && !padPrev) {
        const node = dialogueNode();
        if (node && node.choices.length && choicesShown) choose(session.sel);
        else advance();
    }
    padPrev = pressed;
    const ax = pad.axes[1] ?? 0;
    if (choicesShown && Math.abs(ax) > 0.6) move(ax > 0 ? 1 : -1);
}

// Keyboard entry point used by ui.js. Returns true when the key was consumed by the dialogue.
export function dialogueKey(e) {
    if (!isDialogueOpen()) return false;
    const node = dialogueNode();
    const picking = !!node && node.choices.length > 0 && choicesShown;
    if (e.code === 'Enter' || e.code === 'Space' || e.code === 'KeyF' || e.code === 'KeyE') {
        e.preventDefault();
        if (picking) choose(session.sel);
        else advance();
        return true;
    }
    if (/^Digit[1-4]$/.test(e.code)) {
        e.preventDefault();
        const i = Number(e.code.slice(5)) - 1;
        if (node && node.choices[i]) choose(i);
        return true;
    }
    if (e.code === 'ArrowUp' || e.code === 'KeyW') {
        e.preventDefault();
        move(-1);
        return true;
    }
    if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        e.preventDefault();
        move(1);
        return true;
    }
    if (e.code === 'Escape') {
        e.preventDefault(); // a briefing is mandatory: the only way out is finishing it
        return true;
    }
    e.preventDefault();
    return true;
}

/** Wire the frame's pointer handlers once (mouse / touch tap = advance or pick). */
export function initDialogue() {
    const root = document.getElementById('dialogue');
    if (!root) return;
    root.addEventListener('pointerdown', (ev) => {
        if (!isDialogueOpen()) return;
        const btn = ev.target.closest?.('.dlg-choice');
        if (btn) choose(Number(btn.dataset.index));
        else advance();
    });
}

/** Shell end of the `bark` sim op: a compact mid-mission radio line. */
export function bark(speaker, mood, text) {
    const contact = CONTACTS[speaker] || null;
    pushBark(contact, mood, text);
    audio.voiceBlip(contact, 2, mood);
}

/** Shell end of the `dialogue` sim op. */
export function openDialogueFromSim(graphId) {
    return openGraph(graphId);
}

export function closeDialogue() {
    if (!session) return;
    dialogueClose();
    finish();
}
