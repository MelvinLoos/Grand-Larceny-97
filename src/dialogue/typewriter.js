// --- TYPEWRITER STATE MACHINE (pure) ---
// Kept free of the DOM so tests/dialogue.test.js can lock the "1st press completes the line, 2nd advances" rule.
export const CPS = 42; // characters per second while revealing

export function createLine(text, cps = CPS) {
    return { text: text || '', cps, shown: 0, done: !text };
}

export function tickLine(line, dt) {
    if (line.done) return line;
    line.shown = Math.min(line.text.length, line.shown + Math.max(0, dt) * line.cps);
    if (line.shown >= line.text.length) line.done = true;
    return line;
}

export function completeLine(line) {
    line.shown = line.text.length;
    line.done = true;
    return line;
}

export function visibleText(line) {
    return line.text.slice(0, Math.floor(line.shown));
}
