import { AudioCore } from './core.js';
import { radio } from './radio.js';
import { sfx } from './sfx.js';
import { loops } from './vehicles.js';
import { rainSound } from './weather.js';

class AudioManager extends AudioCore {
    onBuild(ctx) {
        this.buildLoops(ctx);
        this.buildRadio(ctx);
        this.buildRain(ctx);
    }
}
Object.assign(AudioManager.prototype, sfx, loops, radio, rainSound);

export const audio = new AudioManager();
audio.attach(); // unlocks on the first keydown / pointerdown
