import { simClock } from './clock.js';

// Deterministic replacement for setTimeout: callbacks fire from update() once simClock reaches their due time.
let queue = []; // kept sorted by due time (stable for ties)

export function after(sec, fn) {
    const due = simClock.now + sec;
    let i = queue.length;
    while (i > 0 && queue[i - 1].due > due) i--;
    queue.splice(i, 0, { due, fn });
}

export function runDue() {
    while (queue.length && queue[0].due <= simClock.now) queue.shift().fn();
}

export function clearTimers() {
    queue = [];
}

export function pendingTimers() {
    return queue.length;
}
