import { OP, OP_NAMES, OPS, emit } from './events.js';

// Drop-in stand-in for the audio manager inside simulation code: same method names, but each call is queued on the
// event bus and played by the shell at the end of the frame.
export const audio = {};
for (const name of OP_NAMES) {
    if (OPS[name].startsWith('audio.')) audio[name] = (a, b, c, d) => emit(OP[name], a, b, c, d);
}
